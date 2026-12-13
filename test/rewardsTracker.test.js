const test = require('node:test');
const assert = require('node:assert');
const { createRewardsTracker } = require('../lib');

const ID = 'Identity1111';

// Fake RPC: epoch 5 starts at slot 1000; leader slots at indexes 10, 20, 30 and 200
// production: [leaderSlots, blocksProduced]; productionLastSlot: the last slot it counts (the
// epoch-to-date answer reports it in value.range); refuseRanges: like an RPC that caps ranges.
function fakeConnection({
  absoluteSlot = 1100,
  epoch = 5,
  blocks = {},
  production,
  productionLastSlot,
  refuseRanges = false,
} = {}) {
  const state = {
    absoluteSlot,
    epoch,
    blocks,
    production,
    productionLastSlot,
    refuseRanges,
    getBlockCalls: [],
    epochInfoCalls: 0,
  };
  state.connection = {
    getEpochInfo: async () => {
      state.epochInfoCalls++;
      const e = typeof state.epoch === 'function' ? state.epoch(state.epochInfoCalls) : state.epoch;
      const base = e === 5 ? 1000 : 2000;
      const slot = e === 5 ? state.absoluteSlot : 2050;
      state.chain = { base, slot };
      return { epoch: e, absoluteSlot: slot, slotIndex: slot - base };
    },
    getLeaderSchedule: async () => ({ [ID]: [10, 20, 30, 200] }),
    getBlockProduction: async (config = {}) => {
      if (state.production instanceof Error) throw state.production;
      if (config.range && state.refuseRanges) {
        throw new Error('403 Forbidden: Your IP or provider is blocked from this endpoint');
      }
      // The epoch the chain is in when asked, like getEpochInfo
      const { base, slot } = state.chain;
      const lastSlot = config.range?.lastSlot ?? state.productionLastSlot ?? slot - 1;
      return {
        value: {
          byIdentity: state.production ? { [ID]: state.production } : {},
          range: { firstSlot: config.range?.firstSlot ?? base, lastSlot },
        },
      };
    },
    getBlock: async (slot) => {
      state.getBlockCalls.push(slot);
      await new Promise((r) => setTimeout(r, 5));
      const b = state.blocks[slot] ?? 'produced';
      if (b === 'skipped') throw Object.assign(new Error('skipped'), { code: -32007 });
      if (b === '429') throw new Error('429 Too Many Requests');
      return { rewards: [{ rewardType: 'Fee', lamports: 1_000_000 }] };
    },
  };
  return state;
}

const statuses = (r) => r.results.map((x) => `${x.slot}:${x.status}`);

test('concurrent presses share a single getBlock batch', async () => {
  const rpc = fakeConnection({ production: [3, 3] });
  const tracker = createRewardsTracker({ concurrency: 2 });
  const [a, b] = await Promise.all([
    tracker.collect(rpc.connection, ID),
    tracker.collect(rpc.connection, ID),
  ]);
  assert.deepStrictEqual(rpc.getBlockCalls.sort(), [1010, 1020, 1030]);
  assert.deepStrictEqual(statuses(a), ['1010:produced', '1020:produced', '1030:produced']);
  assert.deepStrictEqual(statuses(b), statuses(a));
});

test('a press right after a batch reuses the cache instead of refetching', async () => {
  const rpc = fakeConnection({ production: [3, 3] });
  const tracker = createRewardsTracker();
  await tracker.collect(rpc.connection, ID);
  rpc.getBlockCalls.length = 0;
  await tracker.collect(rpc.connection, ID);
  assert.deepStrictEqual(rpc.getBlockCalls, []);
});

test('a second press needing more slots than the shared batch fetches them, not "unknown"', async () => {
  const rpc = fakeConnection({ absoluteSlot: 1015, production: [1, 1] });
  const tracker = createRewardsTracker();
  const first = tracker.collect(rpc.connection, ID);
  await new Promise((r) => setTimeout(r, 1)); // first batch (slot 1010 only) is in flight
  rpc.absoluteSlot = 1100;
  rpc.production = [3, 3];
  const second = await tracker.collect(rpc.connection, ID);
  await first;
  assert.deepStrictEqual(statuses(second), ['1010:produced', '1020:produced', '1030:produced']);
  assert.deepStrictEqual(rpc.getBlockCalls.sort(), [1010, 1020, 1030]);
});

test('skipped slots are cached only when getBlockProduction confirms the count', async () => {
  const blocks = { 1020: 'skipped' };

  const confirmed = fakeConnection({ blocks, production: [3, 2] });
  const t1 = createRewardsTracker();
  await t1.collect(confirmed.connection, ID);
  await t1.collect(confirmed.connection, ID);
  assert.deepStrictEqual(confirmed.getBlockCalls.filter((s) => s === 1020).length, 1);

  const rpcDown = fakeConnection({ blocks, production: new Error('429 Too Many Requests') });
  const t2 = createRewardsTracker();
  const r = await t2.collect(rpcDown.connection, ID);
  await t2.collect(rpcDown.connection, ID);
  assert.strictEqual(r.production, null);
  assert.deepStrictEqual(rpcDown.getBlockCalls.filter((s) => s === 1020).length, 2);

  const disagrees = fakeConnection({ blocks, production: [3, 3] });
  const t3 = createRewardsTracker();
  const d = await t3.collect(disagrees.connection, ID);
  await t3.collect(disagrees.connection, ID);
  assert.strictEqual(d.skippedConsistent, false);
  assert.deepStrictEqual(disagrees.getBlockCalls.filter((s) => s === 1020).length, 2);
});

test('rate-limited slots are unknown and retried on the next press', async () => {
  const rpc = fakeConnection({ blocks: { 1030: '429' }, production: [3, 3] });
  const tracker = createRewardsTracker();
  const r = await tracker.collect(rpc.connection, ID);
  assert.deepStrictEqual(statuses(r), ['1010:produced', '1020:produced', '1030:unknown']);
  rpc.getBlockCalls.length = 0;
  rpc.blocks = {};
  const r2 = await tracker.collect(rpc.connection, ID);
  assert.deepStrictEqual(rpc.getBlockCalls, [1030]);
  assert.deepStrictEqual(statuses(r2), ['1010:produced', '1020:produced', '1030:produced']);
});

test('a new epoch clears the cache', async () => {
  const rpc = fakeConnection({ production: [3, 3] });
  const tracker = createRewardsTracker();
  await tracker.collect(rpc.connection, ID);
  rpc.epoch = 6;
  rpc.getBlockCalls.length = 0;
  const r = await tracker.collect(rpc.connection, ID);
  assert.strictEqual(r.epochInfo.epoch, 6);
  assert.deepStrictEqual(rpc.getBlockCalls.sort(), [2010, 2020, 2030]);
});

test('an epoch change while reading the leader schedule is retried, not mixed', async () => {
  // 1st read: epoch 5, check read: epoch 6 -> retry; then 6 and 6
  const rpc = fakeConnection({ epoch: (n) => (n === 1 ? 5 : 6), production: [3, 3] });
  const tracker = createRewardsTracker();
  const r = await tracker.collect(rpc.connection, ID);
  assert.strictEqual(r.epochInfo.epoch, 6);
  assert.deepStrictEqual(
    r.results.map((x) => x.slot),
    [2010, 2020, 2030]
  );
});

test('an RPC that refuses block production ranges still gets the epoch-to-date count', async () => {
  // Seen on a provider capping ranges near 5,000 slots: the epoch-to-date range is refused
  const rpc = fakeConnection({
    production: [3, 2],
    blocks: { 1020: 'skipped' },
    refuseRanges: true,
  });
  const tracker = createRewardsTracker();
  const result = await tracker.collect(rpc.connection, ID);
  assert.deepStrictEqual(result.production, { leaderSlots: 3, blocksProduced: 2 });
  assert.strictEqual(result.skippedConsistent, true);
  // The skipped slot was confirmed, so it is cached too
  rpc.getBlockCalls.length = 0;
  await tracker.collect(rpc.connection, ID);
  assert.deepStrictEqual(rpc.getBlockCalls, []);
});

test('blocks are fetched up to the last slot the production count covers', async () => {
  // The count covers slots up to 1025 while the epoch info is already at 1100
  const rpc = fakeConnection({ production: [2, 2], productionLastSlot: 1025 });
  const tracker = createRewardsTracker();
  const result = await tracker.collect(rpc.connection, ID);
  assert.deepStrictEqual(statuses(result), ['1010:produced', '1020:produced']);
  assert.strictEqual(result.skippedConsistent, true);
});

test('a production count from another epoch (boundary between calls) is not used', async () => {
  const rpc = fakeConnection({ production: [3, 3] });
  const tracker = createRewardsTracker();
  const getBlockProduction = rpc.connection.getBlockProduction;
  rpc.connection.getBlockProduction = async (config) => {
    const res = await getBlockProduction(config);
    return { value: { ...res.value, range: { firstSlot: 2000, lastSlot: 2010 } } };
  };
  const result = await tracker.collect(rpc.connection, ID);
  assert.strictEqual(result.production, null);
  assert.deepStrictEqual(statuses(result), ['1010:produced', '1020:produced', '1030:produced']);
});
