// Pure helpers used by bot.js, kept separate so they can be tested without starting the bot

// JSON-RPC errors returned by getBlock for a slot whose leader produced no block
const SLOT_SKIPPED_CODES = new Set([-32007, -32009]);

// ALLOWED_CHAT_IDS="id1,id2" -> Set of ids; "*" -> null (every chat allowed); unset -> empty Set
// (no chat allowed, so a forgotten setting never exposes the RPC)
function parseAllowedChatIds(value) {
  const ids = (value || '')
    .split(',')
    .map((id) => id.trim())
    .filter(Boolean);
  return ids.includes('*') ? null : new Set(ids);
}

function isAllowedChat(allowed, chatId) {
  return allowed === null || allowed.has(String(chatId));
}

// Like Promise.all(items.map(fn)) but with at most `limit` calls in flight
async function mapWithConcurrency(items, limit, fn) {
  const results = new Array(items.length);
  let next = 0;
  const workers = Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (next < items.length) {
      const index = next++;
      results[index] = await fn(items[index], index);
    }
  });
  await Promise.all(workers);
  return results;
}

// status: 'produced' (with its Fee reward in SOL), 'skipped' (no block), or 'unknown' (RPC error)
async function fetchSlotRewards(connection, slot) {
  try {
    const block = await connection.getBlock(slot, {
      rewards: true,
      maxSupportedTransactionVersion: 0,
      transactionDetails: 'none',
    });
    if (!block) {
      // null means the block isn't confirmed yet, not that the slot was skipped
      return { slot, status: 'unknown' };
    }
    const fee = (block.rewards || []).find((reward) => reward.rewardType === 'Fee');
    return { slot, status: 'produced', rewards: (fee?.lamports || 0) / 10 ** 9 };
  } catch (e) {
    if (SLOT_SKIPPED_CODES.has(e?.code)) {
      return { slot, status: 'skipped' };
    }
    console.log(`getBlock ${slot} failed: ${e?.message}`);
    return { slot, status: 'unknown' };
  }
}

// Skipped-slot errors can also mean "missing from this RPC's storage", so skipped results are
// only cached when nothing is unknown and they match getBlockProduction's count exactly
function skippedResultsCacheable(results, production) {
  if (production === null || results.some((item) => item.status === 'unknown')) {
    return false;
  }
  const skipped = results.filter((item) => item.status === 'skipped').length;
  return skipped === production.leaderSlots - production.blocksProduced;
}

// Per-epoch cache of leader slot results, shared by every press. One getBlock batch runs at a
// time: a press joins the running batch, then fetches only what is still missing.
function createRewardsTracker({ concurrency = 5 } = {}) {
  let epoch = null;
  const cache = new Map();
  let inFlight = null;

  // Leader schedule and epoch info read from the same epoch
  async function readEpoch(connection, identity) {
    for (let attempt = 0; attempt < 3; attempt++) {
      const epochInfo = await connection.getEpochInfo();
      const schedule = await connection.getLeaderSchedule();
      const check = await connection.getEpochInfo();
      if (check.epoch === epochInfo.epoch) {
        return { epochInfo, leaderSlots: schedule?.[identity] || [] };
      }
    }
    throw new Error('The epoch kept changing while reading the leader schedule');
  }

  // Leader slots and produced blocks this epoch so far, and the last slot that count covers
  // (production null if unavailable). Asked without a range: some RPCs refuse ranges over ~5,000
  // slots, and the epoch-to-date answer names the slots it counted in value.range.
  async function readProduction(connection, identity, firstSlot) {
    try {
      const res = await connection.getBlockProduction({ identity });
      const range = res.value.range;
      if (range && range.firstSlot !== firstSlot) {
        // The epoch changed between the two calls: this count is for another epoch
        return { production: null, lastSlot: undefined };
      }
      const [leaderSlots, blocksProduced] = res.value.byIdentity[identity] || [0, 0];
      return { production: { leaderSlots, blocksProduced }, lastSlot: range?.lastSlot };
    } catch (e) {
      console.log(`getBlockProduction failed: ${e?.message}`);
      return { production: null, lastSlot: undefined };
    }
  }

  async function collect(connection, identity) {
    const { epochInfo, leaderSlots } = await readEpoch(connection, identity);
    const baseSlot = epochInfo.absoluteSlot - epochInfo.slotIndex;
    const { production, lastSlot } = await readProduction(connection, identity, baseSlot);
    // Our past slots, up to the last one the production count covers so the two match
    const lastPastSlot = Number.isInteger(lastSlot) ? lastSlot : epochInfo.absoluteSlot - 1;
    const pastSlots = leaderSlots
      .map((slotIndex) => slotIndex + baseSlot)
      .filter((slot) => slot <= lastPastSlot);

    while (inFlight) {
      await inFlight;
    }
    // No await from here until inFlight is set, so two presses can't both start a batch
    if (epoch === null || epochInfo.epoch > epoch) {
      epoch = epochInfo.epoch;
      cache.clear();
    }
    const useCache = epochInfo.epoch === epoch; // false for a press still on an older epoch
    const cached = (slot) => (useCache ? cache.get(slot) : undefined);
    const missing = pastSlots.filter((slot) => !cached(slot));

    let fetched = [];
    if (missing.length > 0) {
      const run = (async () => {
        const results = await mapWithConcurrency(missing, concurrency, async (slot) => {
          const result = await fetchSlotRewards(connection, slot);
          if (useCache && result.status === 'produced') {
            cache.set(slot, result);
          }
          return result;
        });
        const bySlot = new Map(results.map((item) => [item.slot, item]));
        const all = pastSlots.map((slot) => bySlot.get(slot) || cached(slot));
        if (useCache && skippedResultsCacheable(all, production)) {
          results
            .filter((item) => item.status === 'skipped')
            .forEach((item) => cache.set(item.slot, item));
        }
        return results;
      })();
      const done = run
        .catch(() => {})
        .then(() => {
          if (inFlight === done) {
            inFlight = null;
          }
        });
      inFlight = done;
      fetched = await run;
    }

    const fetchedBySlot = new Map(fetched.map((item) => [item.slot, item]));
    const results = pastSlots.map(
      (slot) => fetchedBySlot.get(slot) || cached(slot) || { slot, status: 'unknown' }
    );
    const skippedCount = results.filter((item) => item.status === 'skipped').length;
    return {
      epochInfo,
      leaderSlots,
      results,
      production,
      skippedConsistent:
        production === null || skippedCount <= production.leaderSlots - production.blocksProduced,
    };
  }

  return { collect };
}

function summarizeRewards(results, { totalLeaderSlots, mevBalance, blocksProduced = null }) {
  const produced = results.filter((item) => item.status === 'produced');
  const skipped = results.filter((item) => item.status === 'skipped');
  const unknown = results.filter((item) => item.status === 'unknown');

  const totalRewards = produced.reduce((acc, item) => acc + item.rewards, 0);
  const producedCount = produced.length;
  const averageRewards = producedCount > 0 ? totalRewards / producedCount : 0;
  // The tip balance covers every produced block, including the ones we couldn't fetch
  const mevBlocks = blocksProduced ?? producedCount + unknown.length;
  const averageMEV = mevBlocks > 0 ? mevBalance / mevBlocks : 0;
  const remainingSlots = Math.max(totalLeaderSlots - results.length, 0);

  return {
    bestSlots: [...produced].sort((a, b) => b.rewards - a.rewards).slice(0, 50),
    skipped,
    unknown,
    producedCount,
    totalRewards,
    averageRewards,
    averageMEV,
    remainingSlots,
    // Unknown slots are estimated like future ones instead of counting as 0
    estimatedTotalRewards: totalRewards + (remainingSlots + unknown.length) * averageRewards,
    estimatedTotalMEV: mevBalance + remainingSlots * averageMEV,
  };
}

function findSmallestGreaterThanX(array, x) {
  const filteredArray = array.filter((num) => num > x);
  return filteredArray.length === 0 ? null : Math.min(...filteredArray);
}

// leaderSlots and slotIndex are both relative to the start of the epoch
function nextSlotText(leaderSlots, slotIndex, slotTimeSeconds) {
  const nextSlot = findSmallestGreaterThanX(leaderSlots, slotIndex);
  if (nextSlot === null) {
    return 'no more slots this epoch';
  }
  return `~${formatSeconds(Math.floor((nextSlot - slotIndex) * slotTimeSeconds))}`;
}

function formatSeconds(seconds) {
  const days = Math.floor(seconds / (3600 * 24));
  const hours = Math.floor((seconds % (3600 * 24)) / 3600);
  const minutes = Math.floor((seconds % 3600) / 60);
  const secondsLeft = seconds % 60;

  let result = '';
  if (days > 0) {
    result += days + 'd ';
  }
  if (hours > 0) {
    result += hours + 'h ';
  }
  if (minutes > 0) {
    result += minutes + 'm ';
  }
  if (secondsLeft > 0 || result === '') {
    result += secondsLeft + 's';
  }

  return result.trim();
}

module.exports = {
  parseAllowedChatIds,
  isAllowedChat,
  mapWithConcurrency,
  fetchSlotRewards,
  createRewardsTracker,
  summarizeRewards,
  nextSlotText,
  formatSeconds,
};
