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

// Skipped-slot errors can also mean "missing from this RPC's storage": only trust them when they
// don't exceed the skipped count reported by getBlockProduction
function skippedCountIsConsistent(results, rpcSkippedCount) {
  const skipped = results.filter((item) => item.status === 'skipped').length;
  return rpcSkippedCount === null || skipped <= rpcSkippedCount;
}

function summarizeRewards(results, { totalLeaderSlots, mevBalance }) {
  const produced = results.filter((item) => item.status === 'produced');
  const skipped = results.filter((item) => item.status === 'skipped');
  const unknown = results.filter((item) => item.status === 'unknown');

  const totalRewards = produced.reduce((acc, item) => acc + item.rewards, 0);
  const producedCount = produced.length;
  const averageRewards = producedCount > 0 ? totalRewards / producedCount : 0;
  const averageMEV = producedCount > 0 ? mevBalance / producedCount : 0;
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
    estimatedTotalRewards: totalRewards + remainingSlots * averageRewards,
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
  skippedCountIsConsistent,
  summarizeRewards,
  nextSlotText,
  formatSeconds,
};
