const test = require('node:test');
const assert = require('node:assert');
const { PublicKey } = require('@solana/web3.js');
const {
  KNOWN_STAKE_AUTHORITIES,
  parseStakeLabels,
  resolveStakeSource,
  groupStakeChanges,
  inflationGrossSol,
  votingEfficiency,
  vatSol,
  vatEpochsCovered,
  computeLag,
  createDataSource,
  parseTipCommissionBps,
  nextLeaderSlotSeconds,
  cached,
} = require('../data');

const MAX = '18446744073709551615';
const LABELED = 'mpa4abUkjQoAvPzREkh5Mo75hZhPFQ2FSH6w7dWKuQ5';
// Any address that isn't a known authority
const WALLET = 'Wa11et1111111111111111111111111111111111111';

// Pool accounts whose mint was matched on chain to the token (2026-12-13): a typo in the map's
// withdraw authorities would label someone else's stake
const POOLS = [
  [
    'JitoSOL',
    'SPoo1Ku8WFXoNDMHPsrGSTSG1Y47rzgn41SLUNakuHy',
    'Jito4APyf642JPZPx3hGc6WWJ8zPKtRbRs4P815Awbb',
  ],
  [
    'DoubleZero dzSOL',
    'SPoo1Ku8WFXoNDMHPsrGSTSG1Y47rzgn41SLUNakuHy',
    '3fV1sdGeXaNEZj6EPDTpub82pYxcRXwt2oie6jkSzeWi',
  ],
  [
    'JagPool jagSOL',
    'SPoo1Ku8WFXoNDMHPsrGSTSG1Y47rzgn41SLUNakuHy',
    'jagEdDepWUgexiu4jxojcRWcVKKwFqgZBBuAoGu2BxM',
  ],
  [
    'dynoSOL',
    'SPoo1Ku8WFXoNDMHPsrGSTSG1Y47rzgn41SLUNakuHy',
    'DpooSqZRL3qCmiq82YyB4zWmLfH3iEqx2gy8f2B6zjru',
  ],
  [
    'Shinobi xSHIN',
    'SPoo1Ku8WFXoNDMHPsrGSTSG1Y47rzgn41SLUNakuHy',
    'spp1mo6shdcrRyqDK2zdurJ8H5uttZE6H6oVjHxN1QN',
  ],
  [
    'Paragon prgnSOL',
    'SP12tWFxD9oJsVWNavTTBZvMbA6gkAmxtVgxdqvyvhY',
    '2RMsk6vxX1t1ZKpNBXoXtYEkMBdcZEtEUMEXTR5dwQjn',
  ],
  [
    'Vault vSOL',
    'SPoo1Ku8WFXoNDMHPsrGSTSG1Y47rzgn41SLUNakuHy',
    'Fu9BYC6tWBo1KMKaP3CFoKfRhqv9akmy3DuYwnCyWiyC',
  ],
  [
    'Aero pdSOL',
    'SPoo1Ku8WFXoNDMHPsrGSTSG1Y47rzgn41SLUNakuHy',
    'aero2ePURjuEgLKTzcUmF6RypBncBGd7pMUYCoSsVJ6',
  ],
  [
    'definSOL',
    'SPMBzsVUuoHA4Jm6KunbsotaahvVikZs1JyTW6iJvbn',
    'Bvbu55B991evqqhLtKcyTZjzQ4EQzRUwtf9T4CcpMmPL',
  ],
  [
    'STKESOL',
    'SPoo1Ku8WFXoNDMHPsrGSTSG1Y47rzgn41SLUNakuHy',
    'StKeDUdSu7jMSnPJ1MPqDnk3RdEwD2QbJaisHMebGhw',
  ],
  [
    'JPool JSOL',
    'SPoo1Ku8WFXoNDMHPsrGSTSG1Y47rzgn41SLUNakuHy',
    'CtMyWsrUtAwXWiGr9WjHT5fC3p3fgV8cyGpLTo2LJzG1',
  ],
  [
    'BlazeStake bSOL',
    'SPoo1Ku8WFXoNDMHPsrGSTSG1Y47rzgn41SLUNakuHy',
    'stk9ApL5HeVAwPLr3TLhDXdZS8ptVu7zp6ov8HFDuMi',
  ],
  [
    'Binance BNSOL',
    'SPoo1Ku8WFXoNDMHPsrGSTSG1Y47rzgn41SLUNakuHy',
    'Hr9pzexrBge3vgmBNRR8u42CNQgBXdHm4UkUN2DH4a7r',
  ],
  [
    'Jupiter JupSOL',
    'SPMBzsVUuoHA4Jm6KunbsotaahvVikZs1JyTW6iJvbn',
    '8VpRhuxa7sUUepdY3kQiTmX9rS5vx4WgaXiAnXq4KCtr',
  ],
  [
    'bbSOL',
    'SP12tWFxD9oJsVWNavTTBZvMbA6gkAmxtVgxdqvyvhY',
    '2aMLkB5p5gVvCwKkdSo5eZAL1WwhZbxezQr1wxiynRhq',
  ],
  [
    'hSOL',
    'SP12tWFxD9oJsVWNavTTBZvMbA6gkAmxtVgxdqvyvhY',
    '3wK2g8ZdzAH8FJ7PKr2RcvGh7V9VYson5hrVsJM5Lmws',
  ],
  [
    'dSOL',
    'SP12tWFxD9oJsVWNavTTBZvMbA6gkAmxtVgxdqvyvhY',
    '9mhGNSPArRMHpLDMSmxAvuoizBqtBGqYdT8WGuqgxNdn',
  ],
  [
    'pathSOL',
    'SPMBzsVUuoHA4Jm6KunbsotaahvVikZs1JyTW6iJvbn',
    'GM7TwD34n8HmDP9XcT6bD3JJuNniKJkrKQinHqmqHarz',
  ],
];
test('every pool authority in the map is its [pool, "withdraw"] PDA', () => {
  const pda = (seeds, program) =>
    PublicKey.findProgramAddressSync(seeds, new PublicKey(program))[0].toBase58();
  for (const [name, program, pool] of POOLS) {
    const authority = pda([new PublicKey(pool).toBuffer(), Buffer.from('withdraw')], program);
    assert.deepStrictEqual(KNOWN_STAKE_AUTHORITIES.get(authority), { name, proof: 'pool' }, name);
  }
  const marinade = pda(
    [
      new PublicKey('8szGkuLTAux9XMgZ2vtY39jVSowEcpBfFfD8hXSEqdGC').toBuffer(),
      Buffer.from('deposit'),
    ],
    'MarBmsSgKXdrN1egZf5sqe1TMai9K1rChYNDJgjq7aD'
  );
  assert.deepStrictEqual(KNOWN_STAKE_AUTHORITIES.get(marinade), {
    name: 'Marinade',
    proof: 'program',
  });
  const pools = [...KNOWN_STAKE_AUTHORITIES.values()].filter((e) => e.proof === 'pool');
  assert.strictEqual(pools.length, POOLS.length, 'every pool entry is derived above');
});

test('STAKE_LABELS: valid entries kept, bad ones reported', () => {
  const { labels, invalid } = parseStakeLabels(
    ` ${LABELED}=Foundation , notAnAddress=X, ${WALLET}=, ${WALLET}=A=B,`
  );
  assert.strictEqual(labels.get(LABELED), 'Foundation');
  assert.strictEqual(labels.get(WALLET), 'A=B');
  assert.deepStrictEqual(invalid, ['notAnAddress=X', `${WALLET}=`]);
  assert.strictEqual(parseStakeLabels(undefined).labels.size, 0);
});

test('stake source: user label first, then a known authority, else the staker address', () => {
  const labels = new Map([[LABELED, 'Foundation']]);
  // A user label wins over the built-in name of the same address
  assert.deepStrictEqual(resolveStakeSource(LABELED, 'Other1111', labels), {
    key: 'label:Foundation',
    label: 'Foundation',
    source: 'label',
  });
  assert.deepStrictEqual(resolveStakeSource(LABELED, 'Other1111', new Map()), {
    key: 'known:Solana Foundation',
    label: 'Solana Foundation',
    source: 'known',
  });
  const jito = '6iQKfEyhr3bZMotVkW6beNZz5CPAkiwvgV2CTje9pVSS';
  assert.deepStrictEqual(resolveStakeSource(jito, jito, labels), {
    key: 'known:JitoSOL',
    label: 'JitoSOL',
    source: 'pool',
  });
  assert.deepStrictEqual(resolveStakeSource(WALLET, 'W2', labels), {
    key: `addr:${WALLET}`,
    label: null,
    source: 'address',
    authority: WALLET,
  });
});

function stakeAccount({
  stake,
  activation,
  deactivation = MAX,
  staker = WALLET,
  withdrawer = staker,
}) {
  return {
    account: {
      data: {
        parsed: {
          info: {
            meta: { authorized: { staker, withdrawer } },
            stake: {
              delegation: {
                stake: String(stake * 1e9),
                activationEpoch: String(activation),
                deactivationEpoch: String(deactivation),
              },
            },
          },
        },
      },
    },
  };
}

test('stake changes: activating vs deactivating, grouped and sorted, dust ignored', () => {
  const labels = new Map([[LABELED, 'Foundation']]);
  const accounts = [
    stakeAccount({ stake: 100, activation: 10, staker: LABELED, withdrawer: 'W1' }),
    stakeAccount({ stake: 50, activation: 10, staker: LABELED, withdrawer: 'W2' }),
    stakeAccount({ stake: 30, activation: 10 }),
    stakeAccount({ stake: 0.005, activation: 10 }), // dust
    stakeAccount({ stake: 20, activation: 3, deactivation: 10 }), // deactivating
    stakeAccount({ stake: 7, activation: 3, deactivation: 9 }), // already inactive
    stakeAccount({ stake: 1000, activation: 3 }), // active, unchanged
    { account: { data: { parsed: { info: { meta: {} } } } } }, // initialized, not delegated
  ];
  const result = groupStakeChanges(accounts, 10, (s, w) => resolveStakeSource(s, w, labels));
  assert.deepStrictEqual(
    result.activating.groups.map((g) => [g.label ?? g.authority, Math.round(g.amount)]),
    [
      ['Foundation', 150],
      [WALLET, 30],
    ]
  );
  assert.strictEqual(Math.round(result.activating.total), 180);
  assert.strictEqual(result.deactivating.total, 20);
  assert.strictEqual(result.epoch, 10);
  // Active or activating, not deactivating: W1, W2 and WALLET
  assert.strictEqual(result.delegators, 3);
  assert.strictEqual(result.accounts, 5);
});

const voteAccount = (votePubkey, stakeSol, epochCredits, extra = {}) => ({
  votePubkey,
  activatedStake: stakeSol * 1e9,
  epochCredits,
  lastVote: 1000,
  rootSlot: 990,
  commission: 5,
  ...extra,
});

test('inflation: the epochCredits delta is the epoch reward in lamports', () => {
  // Paragon, epoch 1112: vx.tools totalLamports 43069758020, on chain 43069758260
  const account = voteAccount('me', 1, [
    [1111, 100_000_000_000, 57_494_881_846],
    [1112, 143_069_758_260, 100_000_000_000],
  ]);
  assert.strictEqual(inflationGrossSol(account, 1112), 43.06975826);
  assert.strictEqual(inflationGrossSol(account, 1113), null);
  assert.strictEqual(inflationGrossSol(null, 1112), null);
});
test('voting efficiency: earned over what was at stake, so far in the epoch', () => {
  // Paragon, epoch 1112 (complete): 99.92%, equal to votingLamports / maxVotingLamports
  const done = {
    votingLamports: 20294887914,
    missedLamports: 7193601,
    unpayableLamports: 9262349,
    maxVotingLamports: 20311344000,
  };
  assert.ok(Math.abs(votingEfficiency(done) - done.votingLamports / done.maxVotingLamports) < 1e-8);
  // Epoch 1113 half way: the whole epoch's max would read 53.9%
  const inFlight = {
    votingLamports: 10866251016,
    missedLamports: 2708484,
    unpayableLamports: 7565076,
    maxVotingLamports: 20173536000,
  };
  assert.strictEqual(votingEfficiency(inFlight).toFixed(4), '0.9991');
  assert.strictEqual(votingEfficiency(null), null);
  assert.strictEqual(
    votingEfficiency({ votingLamports: 0, missedLamports: 0, unpayableLamports: 0 }),
    null
  );
});
test('VAT: the slowest slot-time target at or below the measured slot time', () => {
  assert.strictEqual(vatSol(0.213), 0.8);
  // A slow patch on the 200 ms target must not jump to the 250 ms tier
  assert.strictEqual(vatSol(0.235), 0.8);
  assert.strictEqual(vatSol(0.19), 0.8);
  assert.strictEqual(vatSol(0.26), 1.0);
  assert.strictEqual(vatSol(0.41), 1.6);
  assert.strictEqual(vatSol(0.6), 1.6);
  // Whole epochs, counted in lamports
  assert.strictEqual(vatEpochsCovered(2.4, 0.8), 3);
  assert.strictEqual(vatEpochsCovered(11.4065, 0.8), 14);
  assert.strictEqual(vatEpochsCovered(0.79, 0.8), 0);
});
test('lag is measured against the newest vote in the same snapshot', () => {
  const votes = {
    current: [
      voteAccount('me', 1, [], { lastVote: 995 }),
      voteAccount('a', 1, [], { lastVote: 1002 }),
    ],
    delinquent: [voteAccount('b', 1, [], { lastVote: 10 })],
  };
  const lag = computeLag(votes, 'me');
  assert.deepStrictEqual(
    { delinquent: lag.delinquent, voteLag: lag.voteLag, activatedStake: lag.activatedStake },
    { delinquent: false, voteLag: 7, activatedStake: 1 }
  );
  assert.strictEqual(lag.account.votePubkey, 'me');
  assert.strictEqual(computeLag(votes, 'b').delinquent, true);
  assert.strictEqual(computeLag(votes, 'missing'), null);
});
test('Jito tip account: commission read after the optional merkle root', () => {
  const none = Buffer.alloc(168);
  none[72] = 0;
  none.writeUInt16LE(800, 81);
  assert.strictEqual(parseTipCommissionBps(none), 800);

  const some = Buffer.alloc(168);
  some[72] = 1;
  some.writeUInt16LE(1000, 145);
  assert.strictEqual(parseTipCommissionBps(some), 1000);

  const corrupt = Buffer.alloc(168);
  corrupt[72] = 7;
  assert.strictEqual(parseTipCommissionBps(corrupt), null);
});

test('next leader slot', () => {
  assert.strictEqual(nextLeaderSlotSeconds([50, 10, 30], 20, 0.5), 5);
  assert.strictEqual(nextLeaderSlotSeconds([10], 20, 0.5), null);
});

test('cached: one call in flight, reused within the TTL, failures not kept', async () => {
  let t = 0;
  let calls = 0;
  let fail = false;
  const get = cached(
    async () => {
      calls++;
      await new Promise((r) => setTimeout(r, 5));
      if (fail) {
        throw new Error('boom');
      }
      return calls;
    },
    1000,
    () => t
  );
  assert.deepStrictEqual(await Promise.all([get(), get()]), [1, 1]);
  t = 500;
  assert.strictEqual(await get(), 1);
  t = 2000;
  fail = true;
  await assert.rejects(get());
  fail = false;
  assert.strictEqual(await get(), 3);
});

test('cached: a hung call times out instead of being joined forever', async () => {
  let calls = 0;
  const get = cached(
    () => {
      calls++;
      return calls === 1 ? new Promise(() => {}) : Promise.resolve('ok');
    },
    1000,
    () => 0,
    20
  );
  await assert.rejects(get(), /timed out/);
  assert.strictEqual(await get(), 'ok');
});

// The Epoch view with stubbed RPC and HTTP: vx.tools is optional there
function epochSource(vxAnswer) {
  const connection = {
    getEpochInfo: async () => ({ epoch: 1113, slotIndex: 216_000, slotsInEpoch: 432_000 }),
    getVoteAccounts: async () => ({
      current: [voteAccount('me', 270_000, [[1113, 20e9, 0]], { lastVote: 993 })],
      delinquent: [],
    }),
    getRecentPerformanceSamples: async () => [{ numSlots: 280, samplePeriodSecs: 60 }],
    getBlockProduction: async () => ({ value: { byIdentity: { ID: [120, 120] } } }),
  };
  const fetchImpl = async (url) => {
    if (url === 'http://rpc') {
      return { ok: true, json: async () => ({ result: { ID: [10, 300_000] } }) };
    }
    return vxAnswer(url);
  };
  return createDataSource({
    connection,
    rpcUrl: 'http://rpc',
    votePubkey: 'me',
    identity: 'ID',
    fetchImpl,
  });
}
test('epoch view: voting efficiency from vx.tools, ours and the cluster', async () => {
  const rewards = { votingLamports: 999, missedLamports: 1, unpayableLamports: 0 };
  const data = await epochSource(async (url) => ({
    ok: true,
    json: async () =>
      url.includes('voteKey=me')
        ? [
            { epoch: 1112, rewards: {} },
            { epoch: 1113, rewards },
          ]
        : { epoch: 1113, rewardTotals: { ...rewards, votingLamports: 998, missedLamports: 2 } },
  })).epoch();
  assert.deepStrictEqual(data.voting, { mine: 0.999, cluster: 0.998 });
  assert.strictEqual(data.leaderDone, 1);
  assert.strictEqual(data.activeStake, 270_000);
});
test('epoch view: still loads when vx.tools fails or answers garbage', async () => {
  for (const vx of [
    async () => ({ ok: false, status: 503 }),
    async () => ({ ok: true, json: async () => ({ error: 'not an array' }) }),
    async () => {
      throw new Error('timeout');
    },
  ]) {
    const data = await epochSource(vx).epoch();
    assert.deepStrictEqual(data.voting, { mine: null, cluster: null });
    assert.strictEqual(data.epoch, 1113);
  }
});

// The Health loader with stubbed RPC and Stakewiz
function healthSource(stakewizAnswer) {
  const vote = 'Vote111111111111111111111111111111111111111';
  const connection = {
    getVoteAccounts: async () => ({
      current: [
        voteAccount(vote, 270_000, [], { lastVote: 991, inflationRewardsCommissionBps: 500 }),
      ],
      delinquent: [],
    }),
    getSlot: async () => 1000,
    getEpochInfo: async () => ({ epoch: 1113, slotIndex: 1, slotsInEpoch: 432_000 }),
    getRecentPerformanceSamples: async () => [{ numSlots: 280, samplePeriodSecs: 60 }],
    getClusterNodes: async () => [{ pubkey: 'ID', version: '26.11.2' }],
    getParsedAccountInfo: async () => ({
      value: {
        lamports: 3_000_000_000,
        data: {
          space: 3762,
          parsed: {
            info: { inflationRewardsCommissionBps: 500, blockRevenueCommissionBps: 10_000 },
          },
        },
      },
    }),
    getMinimumBalanceForRentExemption: async () => 27_074_400,
    getAccountInfo: async () => null,
  };
  return createDataSource({
    connection,
    rpcUrl: 'http://rpc',
    votePubkey: vote,
    identity: 'ID',
    fetchImpl: async () => stakewizAnswer(),
  });
}
test('health loader: slots behind the tip, VATs covered and the Stakewiz checks', async () => {
  const data = await healthSource(async () => ({
    ok: true,
    json: async () => ({ version: '26.11.2', version_valid: true, uptime: 99.98, wiz_score: 83.3 }),
  })).health();
  assert.strictEqual(data.slotsBehindTip, 9);
  assert.strictEqual(data.delinquent, false);
  // (3 SOL - 0.0270744 rent) / 0.8 VAT = 3.7 -> 3 epochs
  assert.strictEqual(data.vatEpochs, 3);
  assert.strictEqual(data.version, '26.11.2');
  assert.deepStrictEqual(data.stakewiz, {
    version: '26.11.2',
    versionValid: true,
    uptime: 99.98,
    wizScore: 83.3,
  });
});
test('health loader: Stakewiz down leaves the on-chain checks', async () => {
  const data = await healthSource(async () => ({ ok: false, status: 502 })).health();
  assert.strictEqual(data.stakewiz, null);
  assert.strictEqual(data.vatEpochs, 3);
  assert.strictEqual(data.inflationCommissionBps, 500);
});
