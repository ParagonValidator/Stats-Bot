const test = require('node:test');
const assert = require('node:assert');
const {
  parseAllowedChatIds,
  isAllowedChat,
  mapWithConcurrency,
  fetchSlotRewards,
  skippedCountIsConsistent,
  summarizeRewards,
  nextSlotText,
  formatSeconds,
} = require('../lib');

const skippedError = (code) =>
  Object.assign(new Error('Slot 123 was skipped, or missing'), {
    name: 'SolanaJSONRPCError',
    code,
  });

test('allowed chats: unset denies all, "*" allows all, a list allows only those ids', () => {
  assert.strictEqual(isAllowedChat(parseAllowedChatIds(undefined), 42), false);
  assert.strictEqual(isAllowedChat(parseAllowedChatIds('  '), 42), false);
  assert.strictEqual(isAllowedChat(parseAllowedChatIds('*'), 42), true);

  const allowed = parseAllowedChatIds(' -1001234567890, 42 ,');
  assert.strictEqual(isAllowedChat(allowed, -1001234567890), true);
  assert.strictEqual(isAllowedChat(allowed, 42), true);
  assert.strictEqual(isAllowedChat(allowed, 43), false);
  assert.strictEqual(isAllowedChat(allowed, '42'), true);
});

test('mapWithConcurrency keeps order and never runs more than the limit at once', async () => {
  let running = 0;
  let peak = 0;
  const out = await mapWithConcurrency([...Array(50).keys()], 10, async (n) => {
    running++;
    peak = Math.max(peak, running);
    await new Promise((r) => setTimeout(r, 1));
    running--;
    return n * 2;
  });
  assert.deepStrictEqual(
    out,
    [...Array(50).keys()].map((n) => n * 2)
  );
  assert.ok(peak <= 10, `peak concurrency was ${peak}`);
  assert.ok(peak > 1, 'should run in parallel');
});

test('fetchSlotRewards: produced block returns its Fee reward in SOL', async () => {
  const connection = {
    getBlock: async () => ({
      rewards: [
        { rewardType: 'Rent', lamports: 5 },
        { rewardType: 'Fee', lamports: 7_500_000 },
      ],
    }),
  };
  assert.deepStrictEqual(await fetchSlotRewards(connection, 10), {
    slot: 10,
    status: 'produced',
    rewards: 0.0075,
  });
});

test('fetchSlotRewards: produced block with no Fee entry is produced with 0, not failed', async () => {
  const connection = { getBlock: async () => ({ rewards: [] }) };
  assert.deepStrictEqual(await fetchSlotRewards(connection, 10), {
    slot: 10,
    status: 'produced',
    rewards: 0,
  });
});

test('fetchSlotRewards: skipped-slot RPC errors (-32007, -32009) are skipped', async () => {
  for (const code of [-32007, -32009]) {
    const connection = {
      getBlock: async () => {
        throw skippedError(code);
      },
    };
    assert.deepStrictEqual(await fetchSlotRewards(connection, 10), {
      slot: 10,
      status: 'skipped',
    });
  }
});

test('fetchSlotRewards: a null (not yet confirmed) block is unknown, not skipped', async () => {
  assert.deepStrictEqual(await fetchSlotRewards({ getBlock: async () => null }, 10), {
    slot: 10,
    status: 'unknown',
  });
});

test('fetchSlotRewards: rate limits and network errors are unknown, never skipped', async () => {
  for (const err of [
    // what web3.js throws once its own 429 retries are exhausted: a plain Error with no code
    new Error('429 Too Many Requests: Too Many Requests'),
    new Error('fetch failed'),
  ]) {
    const connection = {
      getBlock: async () => {
        throw err;
      },
    };
    assert.deepStrictEqual(await fetchSlotRewards(connection, 10), {
      slot: 10,
      status: 'unknown',
    });
  }
});

test('summarizeRewards: averages use produced slots only and unknown slots are not failures', () => {
  const s = summarizeRewards(
    [
      { slot: 1, status: 'produced', rewards: 0.01 },
      { slot: 2, status: 'produced', rewards: 0.03 },
      { slot: 3, status: 'produced', rewards: 0 },
      { slot: 4, status: 'skipped' },
      { slot: 5, status: 'unknown' },
    ],
    { totalLeaderSlots: 10, mevBalance: 0.06 }
  );
  assert.deepStrictEqual(
    s.skipped.map((x) => x.slot),
    [4]
  );
  assert.deepStrictEqual(
    s.unknown.map((x) => x.slot),
    [5]
  );
  assert.strictEqual(s.producedCount, 3);
  assert.ok(Math.abs(s.totalRewards - 0.04) < 1e-12);
  assert.ok(Math.abs(s.averageRewards - 0.04 / 3) < 1e-12);
  assert.ok(Math.abs(s.averageMEV - 0.02) < 1e-12);
  // 10 leader slots, 5 already passed (whatever their status): 5 left
  assert.strictEqual(s.remainingSlots, 5);
  assert.ok(Math.abs(s.estimatedTotalRewards - (0.04 + (5 * 0.04) / 3)) < 1e-12);
  assert.ok(Math.abs(s.estimatedTotalMEV - (0.06 + 5 * 0.02)) < 1e-12);
  assert.deepStrictEqual(
    s.bestSlots.map((x) => x.slot),
    [2, 1, 3]
  );
});

test('summarizeRewards: no produced slot yet gives zeros, not NaN', () => {
  const s = summarizeRewards([{ slot: 4, status: 'skipped' }], {
    totalLeaderSlots: 3,
    mevBalance: 0,
  });
  assert.strictEqual(s.averageRewards, 0);
  assert.strictEqual(s.averageMEV, 0);
  assert.strictEqual(s.estimatedTotalRewards, 0);
});

test('skippedCountIsConsistent: skipped results must not exceed the RPC block production count', () => {
  const results = [
    { slot: 1, status: 'skipped' },
    { slot: 2, status: 'skipped' },
    { slot: 3, status: 'produced', rewards: 0.01 },
  ];
  assert.strictEqual(skippedCountIsConsistent(results, 2), true);
  assert.strictEqual(skippedCountIsConsistent(results, 1), false);
  assert.strictEqual(skippedCountIsConsistent(results, null), true);
});

test('nextSlotText: time to the next leader slot', () => {
  assert.strictEqual(nextSlotText([100, 500, 900], 400, 0.2), '~20s');
  assert.strictEqual(nextSlotText([100, 500, 900], 0, 0.2), '~20s');
});

test('nextSlotText: no leader slot left this epoch', () => {
  assert.strictEqual(nextSlotText([100, 200], 431000, 0.2), 'no more slots this epoch');
  assert.strictEqual(nextSlotText([], 10, 0.2), 'no more slots this epoch');
});

test('formatSeconds', () => {
  assert.strictEqual(formatSeconds(90061), '1d 1h 1m 1s');
  assert.strictEqual(formatSeconds(0), '0s');
});
