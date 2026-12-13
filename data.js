// RPC loaders for the dashboard views, and the pure helpers they use (tested in test/data.test.js)

const { PublicKey, LAMPORTS_PER_SOL } = require('@solana/web3.js');
const { summarizeRewards } = require('./lib');

const STAKE_PROGRAM = new PublicKey('Stake11111111111111111111111111111111111111');
const TIP_DISTRIBUTION_PROGRAM = new PublicKey('4R3gSG8BpU4t19KYj8CfnbtRpnT8gtk4dvTHxVRwc2r7');
const MAX_EPOCH = '18446744073709551615'; // u64::MAX: the stake isn't deactivating
const FALLBACK_SLOT_SECONDS = 0.2; // only when the RPC's performance samples are unavailable
const VX_API = 'https://api.vx.tools';
// Jito keeps about 3% of the tips: a validator on 8% gets 7.75% of them (Trillium's mev_to_validator
// / mev_earned, epochs 1102-1104)
const JITO_NET_SHARE = 0.97;
// Validator Admission Ticket burned from the vote account at each epoch start, by slot time
// (Agave runtime/src/slot_params.rs, as mirrored by our validator-stats dashboard)
const VAT_SOL_BY_SLOT_MS = [
  [400, 1.6],
  [350, 1.4],
  [300, 1.2],
  [250, 1.0],
  [200, 0.8],
];

// Stake authorities we can name. "pool": the SPL/Sanctum [pool, "withdraw"] PDA, each re-derived on
// 2026-12-13 from a pool account whose mint is the named token; "program": a program PDA; "docs":
// published by the operator; "operator": confirmed by Paragon. Kept in step with validator-stats'
// src/lib/stake.ts. A Trillium-only match (5FaG…, "Jump Firedancer") is left out on purpose.
const KNOWN_STAKE_AUTHORITIES = new Map(
  Object.entries({
    '6iQKfEyhr3bZMotVkW6beNZz5CPAkiwvgV2CTje9pVSS': ['JitoSOL', 'pool'],
    '4cpnpiwgBfUgELVwNYiecwGti45YHSH3R72CPkFTiwJt': ['DoubleZero dzSOL', 'pool'],
    Hodkwm8xf43JzRuKNYPGnYJ7V9cXZ7LJGNy96TWQiSGN: ['JagPool jagSOL', 'pool'],
    BqPJdYKKpReEfXHv8kgdmRcBfLToBSHpt1qThtb52GSs: ['dynoSOL', 'pool'],
    EpH4ZKSeViL5qAHA9QANYVHxdmuzbUH2T79f32DmSCaM: ['Shinobi xSHIN', 'pool'],
    DwjnJy2EzduTJ19dwRGwGFdG9nE6iYaMmdzRWTBYfbcP: ['Paragon prgnSOL', 'pool'],
    GdNXJobf8fbTR5JSE7adxa6niaygjx4EEbnnRaDCHMMW: ['Vault vSOL', 'pool'],
    AKJt3m2xJ6ANda9adBGqb5BMrheKJSwxyCfYkLuZNmjn: ['Aero pdSOL', 'pool'],
    '5ugu8RogBq5ZdfGt4hKxKotRBkndiV1ndsqWCf7PBmST': ['definSOL', 'pool'],
    '5vzKiHVuZNx1XQWQZQEcuqKaq4nfDp6LhuSvowQK2ayd': ['STKESOL', 'pool'],
    HbJTxftxnXgpePCshA8FubsRj9MW4kfPscfuUfn44fnt: ['JPool JSOL', 'pool'],
    '6WecYymEARvjG5ZyqkrVQ6YkhPfujNzWpSPwNKXHCbV2': ['BlazeStake bSOL', 'pool'],
    '75NPzpxoh8sXGuSENFMREidq6FMzEx4g2AfcBEB6qjCV': ['Binance BNSOL', 'pool'],
    EMjuABxELpYWYEwjkKmQKBNCwdaFAy4QYAs6W9bDQDNw: ['Jupiter JupSOL', 'pool'],
    '3pFTQjRVwcJHSpUNH5n1hx6Jwx7V3EzJDDHaKuwExyGJ': ['bbSOL', 'pool'],
    '2rMuGTyXCqCHZBSu6NZR9Aq8MhZX9gLkCHoQsPhSj2YF': ['hSOL', 'pool'],
    '6727ZvQ2YEz8jky1Z9fqDFG5mYuAvC9G34o2MxwzmrUK': ['dSOL', 'pool'],
    '2oFvntttTFoEejX5uRoP5NLovNjhe7fiCZhs3Td1tpYa': ['pathSOL', 'pool'],
    '4bZ6o3eUUNXhKuqjdCnCoPAoLgWiuLYixKaxoa8PpiKk': ['Marinade', 'program'],
    stWirqFCf2Uts1JBL1Jsd3r6VBWhgnpdPxCTe1MFjrq: ['Marinade Native', 'docs'],
    STNi1NHDUi6Hvibvonawgze8fM83PFLeJhuGMEXyGps: ['Marinade Native', 'docs'],
    stRcP4kVnCNubspkcP3BXEthPfZFEriQBqSczDDwmYH: ['Marinade Native', 'docs'],
    mpa4abUkjQoAvPzREkh5Mo75hZhPFQ2FSH6w7dWKuQ5: ['Solana Foundation', 'docs'],
    FiRep26iRQbMaKbqhhs5CqXqy7YrHn462LbnQhXzB2ps: ['Firedancer', 'operator'],
  }).map(([address, [name, proof]]) => [address, { name, proof }])
);

// STAKE_LABELS="address=Name,address2=Other name" -> { labels: Map, invalid: [entries] }
function parseStakeLabels(value) {
  const labels = new Map();
  const invalid = [];
  for (const entry of (value || '').split(',')) {
    if (!entry.trim()) {
      continue;
    }
    const [address, ...rest] = entry.split('=');
    const label = rest.join('=').trim();
    try {
      if (!label) {
        throw new Error('no label');
      }
      labels.set(new PublicKey(address.trim()).toBase58(), label);
    } catch {
      invalid.push(entry.trim());
    }
  }
  return { labels, invalid };
}

// Who a stake account belongs to: user label first, then a known authority, else its staker.
// source: 'label' (STAKE_LABELS), 'pool' (proven on chain), 'known' (documented), 'address'.
function resolveStakeSource(staker, withdrawer, labels, known = KNOWN_STAKE_AUTHORITIES) {
  for (const address of [withdrawer, staker]) {
    if (labels.has(address)) {
      return { key: `label:${labels.get(address)}`, label: labels.get(address), source: 'label' };
    }
  }
  for (const address of [staker, withdrawer]) {
    const entry = known.get(address);
    if (entry) {
      const source = entry.proof === 'pool' || entry.proof === 'program' ? 'pool' : 'known';
      return { key: `known:${entry.name}`, label: entry.name, source };
    }
  }
  return { key: `addr:${staker}`, label: null, source: 'address', authority: staker };
}

// Parsed stake accounts delegated to the vote account -> activating / deactivating by source
function groupStakeChanges(accounts, epoch, resolve) {
  const activating = new Map();
  const deactivating = new Map();
  const delegators = new Set();
  let active = 0;
  for (const { account } of accounts) {
    const info = account?.data?.parsed?.info;
    const delegation = info?.stake?.delegation;
    if (!delegation) {
      continue;
    }
    const amount = Number(delegation.stake) / LAMPORTS_PER_SOL;
    const activationEpoch = Number(delegation.activationEpoch);
    const deactivationEpoch = String(delegation.deactivationEpoch);
    const { staker, withdrawer } = info.meta.authorized;
    if (deactivationEpoch === MAX_EPOCH && amount > 0) {
      active++;
      delegators.add(withdrawer);
    }
    let target = null;
    if (activationEpoch >= epoch && deactivationEpoch === MAX_EPOCH) {
      target = activating;
    } else if (activationEpoch < epoch && deactivationEpoch === String(epoch)) {
      target = deactivating;
    }
    if (!target || amount <= 0.01) {
      continue;
    }
    const source = resolve(staker, withdrawer);
    const group = target.get(source.key) || { ...source, amount: 0 };
    group.amount += amount;
    target.set(source.key, group);
  }
  const finish = (map) => {
    const groups = [...map.values()].sort((a, b) => b.amount - a.amount);
    return { groups, total: groups.reduce((acc, g) => acc + g.amount, 0) };
  };
  return {
    epoch,
    activating: finish(activating),
    deactivating: finish(deactivating),
    delegators: delegators.size,
    accounts: active,
  };
}

// Under Alpenglow an epochCredits entry [epoch, total, previous] counts the epoch's inflation
// reward in lamports before commission (voting reward + producer bonus), not vote credits. It
// matches vx.tools' totalLamports to the lamport. Null when there's no entry for this epoch.
function inflationGrossSol(voteAccount, epoch) {
  const entry = voteAccount?.epochCredits?.find((e) => e[0] === epoch);
  return entry ? (entry[1] - entry[2]) / LAMPORTS_PER_SOL : null;
}

// Share of the voting rewards that could have been earned that were: vx.tools' votingLamports /
// maxVotingLamports. For the epoch in flight maxVotingLamports is the whole epoch's, so the
// denominator is what was at stake so far: earned + missed + unpayable (equal to the max once the
// epoch is complete). The cluster sits near 99.8%, not 100%: skipped slots pay no one.
function votingEfficiency(rewards) {
  if (!rewards) {
    return null;
  }
  const possible = rewards.votingLamports + rewards.missedLamports + rewards.unpayableLamports;
  return possible > 0 ? rewards.votingLamports / possible : null;
}

// Validator Admission Ticket for the measured slot time. Measured slots always run a little
// longer than their target (215 ms on a 200 ms target), so the tier is the slowest target at or
// below the measurement: a nearest-tier pick would flip to the next tier at 225 ms.
function vatSol(slotSeconds) {
  const ms = slotSeconds * 1000;
  const tier = VAT_SOL_BY_SLOT_MS.find(([target]) => target <= ms);
  return (tier || VAT_SOL_BY_SLOT_MS[VAT_SOL_BY_SLOT_MS.length - 1])[1];
}

// Whole epochs of VAT the vote account can pay, counted in lamports (2.4 / 0.8 is 2.9999… in
// floating point)
function vatEpochsCovered(withdrawableSol, vat) {
  return Math.floor(
    Math.round(withdrawableSol * LAMPORTS_PER_SOL) / Math.round(vat * LAMPORTS_PER_SOL)
  );
}

// How far our last vote is behind the newest one in the same snapshot. Under Alpenglow the
// cluster reads in steps (most validators at 0, a large group at exactly 7, whatever their client),
// so a few slots behind is normal: the view only flags a real gap.
function computeLag(voteAccounts, votePubkey) {
  const all = voteAccounts.current.concat(voteAccounts.delinquent);
  const mine = all.find((v) => v.votePubkey === votePubkey);
  if (!mine) {
    return null;
  }
  const maxVote = Math.max(...all.map((v) => v.lastVote || 0));
  return {
    delinquent: voteAccounts.delinquent.some((v) => v.votePubkey === votePubkey),
    voteLag: maxVote - mine.lastVote,
    activatedStake: mine.activatedStake / LAMPORTS_PER_SOL,
    account: mine,
  };
}

// Jito TipDistributionAccount (Anchor): 8 discriminator, 32 vote account, 32 upload authority,
// Option<MerkleRoot> (1-byte tag, then 64 bytes when Some), u64 epoch_created_at,
// u16 validator_commission_bps. Checked on chain on 2026-12-13 with both tags.
function parseTipCommissionBps(data) {
  const tag = data[72];
  if (tag !== 0 && tag !== 1) {
    return null;
  }
  const offset = (tag === 1 ? 73 + 64 : 73) + 8;
  return data.length >= offset + 2 ? data.readUInt16LE(offset) : null;
}

function tipDistributionAddress(votePubkey, epoch) {
  const epochBuffer = Buffer.alloc(8);
  epochBuffer.writeBigUInt64LE(BigInt(epoch));
  return PublicKey.findProgramAddressSync(
    [Buffer.from('TIP_DISTRIBUTION_ACCOUNT'), new PublicKey(votePubkey).toBuffer(), epochBuffer],
    TIP_DISTRIBUTION_PROGRAM
  )[0];
}

// Single-flight cache: callers within ttlMs share one result; a failure isn't cached, and a call
// that hangs past timeoutMs fails so later callers don't keep joining it
function cached(fn, ttlMs, now, timeoutMs = 30_000) {
  let value = null;
  let at = 0;
  let pending = null;
  return () => {
    if (value !== null && now() - at < ttlMs) {
      return Promise.resolve(value);
    }
    if (!pending) {
      let timer = null;
      const timeout = new Promise((_, reject) => {
        timer = setTimeout(() => reject(new Error('RPC call timed out')), timeoutMs);
      });
      pending = Promise.race([fn(), timeout])
        .then((result) => {
          value = result;
          at = now();
          return result;
        })
        .finally(() => {
          clearTimeout(timer);
          pending = null;
        });
    }
    return pending;
  };
}

function nextLeaderSlotSeconds(leaderSlots, slotIndex, slotSeconds) {
  const next = leaderSlots.filter((s) => s > slotIndex).sort((a, b) => a - b)[0];
  return next === undefined ? null : Math.floor((next - slotIndex) * slotSeconds);
}

function createDataSource({
  connection,
  rpcUrl,
  votePubkey,
  identity,
  stakeLabels = new Map(),
  rewardsTracker,
  fetchImpl = fetch,
  now = Date.now,
}) {
  // Short TTL: Health and Epoch are refreshed every 5s at most and must show fresh lag
  const voteAccounts = cached(() => connection.getVoteAccounts('confirmed'), 5_000, now);
  const clusterNodes = cached(() => connection.getClusterNodes(), 600_000, now);

  // Our leader slots only: web3.js 1.x can't pass the identity filter, and the full schedule
  // is several MB
  async function leaderSlots() {
    const res = await fetchImpl(rpcUrl, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        jsonrpc: '2.0',
        id: 1,
        method: 'getLeaderSchedule',
        params: [null, { identity }],
      }),
      signal: AbortSignal.timeout(20_000),
    });
    const json = await res.json();
    if (json.error) {
      throw new Error(`getLeaderSchedule: ${json.error.message}`);
    }
    return json.result?.[identity] || [];
  }

  // Average slot time over the last ~10 minutes, from the RPC's performance samples
  async function slotSeconds() {
    try {
      const samples = await connection.getRecentPerformanceSamples(10);
      const slots = samples.reduce((acc, s) => acc + s.numSlots, 0);
      const seconds = samples.reduce((acc, s) => acc + s.samplePeriodSecs, 0);
      return slots > 0 ? seconds / slots : FALLBACK_SLOT_SECONDS;
    } catch (e) {
      console.log(`getRecentPerformanceSamples failed: ${e?.message}`);
      return FALLBACK_SLOT_SECONDS;
    }
  }

  // Tips held for this epoch (rent excluded) and the MEV commission, or null if no account yet
  async function tipDistribution(epoch) {
    const account = await connection.getAccountInfo(tipDistributionAddress(votePubkey, epoch));
    if (!account) {
      return null;
    }
    const rent = await connection.getMinimumBalanceForRentExemption(account.data.length);
    return {
      tips: Math.max(account.lamports - rent, 0) / LAMPORTS_PER_SOL,
      commissionBps: parseTipCommissionBps(account.data),
    };
  }

  // Vote account state v4 (Alpenglow): commissions, collectors, and the SOL left once rent is
  // set aside, which pays the VAT
  async function voteState() {
    const account = await connection.getParsedAccountInfo(new PublicKey(votePubkey));
    const info = account.value?.data?.parsed?.info;
    if (!info) {
      throw new Error('Vote account not found or not parsed');
    }
    const rent = await connection.getMinimumBalanceForRentExemption(account.value.data.space);
    return {
      withdrawable: Math.max(account.value.lamports - rent, 0) / LAMPORTS_PER_SOL,
      inflationCommissionBps: info.inflationRewardsCommissionBps ?? info.commission * 100,
      blockRevenueCommissionBps: info.blockRevenueCommissionBps ?? null,
      blockRevenueCollector: info.blockRevenueCollector ?? null,
    };
  }

  const balanceOf = async (address) =>
    (await connection.getBalance(new PublicKey(address))) / LAMPORTS_PER_SOL;

  const vxGet = async (path) => {
    // Short timeout: the Epoch view waits for it, and voting efficiency is optional there
    const res = await fetchImpl(`${VX_API}${path}`, { signal: AbortSignal.timeout(5_000) });
    if (!res.ok) {
      throw new Error(`vx.tools answered ${res.status}`);
    }
    return res.json();
  };
  // Our rows for the last few epochs (the one in flight has complete: false)
  const vxOwn = cached(
    () => vxGet(`/epochs/participation?voteKey=${votePubkey}&limit=3`),
    60_000,
    now
  );
  // Cluster totals of the epoch in flight (the leaderboard is ~800 KB: kept 10 minutes)
  const vxClusterNow = cached(
    async () => {
      const epochInfo = await connection.getEpochInfo();
      const board = await vxGet(`/epochs/leaderboard/participation?epoch=${epochInfo.epoch}`);
      return { epoch: board.epoch ?? epochInfo.epoch, rewards: board.rewardTotals };
    },
    600_000,
    now
  );

  // Our voting efficiency so far this epoch and the cluster's, or null when vx.tools fails
  async function voting(epochNumber) {
    const [own, cluster] = await Promise.allSettled([vxOwn(), vxClusterNow()]);
    const rows = own.status === 'fulfilled' && Array.isArray(own.value) ? own.value : [];
    const row = rows.find((r) => r?.epoch === epochNumber);
    const clusterRow =
      cluster.status === 'fulfilled' && cluster.value.epoch === epochNumber ? cluster.value : null;
    [own, cluster]
      .filter((r) => r.status === 'rejected')
      .forEach((r) => console.log(`vx.tools: ${r.reason?.message}`));
    return {
      mine: votingEfficiency(row?.rewards),
      cluster: votingEfficiency(clusterRow?.rewards),
    };
  }

  async function menu() {
    const [epochInfo, votes, slots, seconds] = await Promise.all([
      connection.getEpochInfo(),
      voteAccounts(),
      leaderSlots(),
      slotSeconds(),
    ]);
    const lag = computeLag(votes, votePubkey);
    return {
      epoch: epochInfo.epoch,
      progress: epochInfo.slotIndex / epochInfo.slotsInEpoch,
      delinquent: lag ? lag.delinquent : null,
      nextSlotSeconds: nextLeaderSlotSeconds(slots, epochInfo.slotIndex, seconds),
    };
  }

  async function epoch() {
    const epochInfo = await connection.getEpochInfo();
    const [votes, slots, seconds, production, votingNow] = await Promise.all([
      voteAccounts(),
      leaderSlots(),
      slotSeconds(),
      connection.getBlockProduction(),
      voting(epochInfo.epoch),
    ]);
    const byIdentity = production.value.byIdentity;
    const cluster = Object.values(byIdentity).reduce(
      (acc, [leader, produced]) => ({
        leaderSlots: acc.leaderSlots + leader,
        blocksProduced: acc.blocksProduced + produced,
      }),
      { leaderSlots: 0, blocksProduced: 0 }
    );
    const mine = byIdentity[identity]
      ? { leaderSlots: byIdentity[identity][0], blocksProduced: byIdentity[identity][1] }
      : null;
    const secondsLeft = Math.floor((epochInfo.slotsInEpoch - epochInfo.slotIndex) * seconds);
    const lag = computeLag(votes, votePubkey);
    return {
      epoch: epochInfo.epoch,
      slotIndex: epochInfo.slotIndex,
      slotsInEpoch: epochInfo.slotsInEpoch,
      secondsLeft,
      endsAt: new Date(now() + secondsLeft * 1000),
      leaderTotal: slots.length,
      leaderDone: slots.filter((s) => s < epochInfo.slotIndex).length,
      nextSlotSeconds: nextLeaderSlotSeconds(slots, epochInfo.slotIndex, seconds),
      production: { mine, cluster },
      voting: votingNow,
      activeStake: lag ? lag.activatedStake : 0,
    };
  }

  async function rewards() {
    // The tracker reads the leader schedule through this facade, to get our slots only
    const facade = Object.create(connection);
    facade.getLeaderSchedule = async () => ({ [identity]: await leaderSlots() });
    const {
      epochInfo,
      leaderSlots: slots,
      results,
      production,
      skippedConsistent,
    } = await rewardsTracker.collect(facade, identity);
    const logged = (label) => (e) => {
      console.log(`${label} failed: ${e?.message}`);
      return undefined;
    };
    const [tip, state, votes, seconds] = await Promise.all([
      tipDistribution(epochInfo.epoch).catch(logged('Tip distribution read')),
      voteState().catch(logged('Vote account read')),
      voteAccounts().catch(logged('getVoteAccounts')),
      slotSeconds(),
    ]);
    const mev = tip === undefined ? null : tip ? tip.tips : 0;
    const lag = votes ? computeLag(votes, votePubkey) : null;
    const inflationGross = lag ? inflationGrossSol(lag.account, epochInfo.epoch) : null;
    // Voting rewards follow the epoch's progress, the producer bonus our leader slots (half each,
    // as in the cluster totals). Without leader slots there's no bonus: progress alone.
    const progress = epochInfo.slotIndex / epochInfo.slotsInEpoch;
    const clock = slots.length > 0 ? (progress + results.length / slots.length) / 2 : progress;
    return {
      epoch: epochInfo.epoch,
      summary: summarizeRewards(results, {
        totalLeaderSlots: slots.length,
        mevBalance: mev ?? 0,
        blocksProduced: production?.blocksProduced ?? null,
      }),
      production,
      skippedConsistent,
      mev,
      mevShare: tip?.commissionBps != null ? (tip.commissionBps / 10_000) * JITO_NET_SHARE : null,
      mevCommissionBps: tip?.commissionBps ?? null,
      leaderTotal: slots.length,
      inflationGross,
      inflationCommission: state ? state.inflationCommissionBps / 10_000 : null,
      // Too early in the epoch to extrapolate below 10%
      inflationProjectedGross:
        inflationGross !== null && clock >= 0.1 ? inflationGross / clock : null,
      vat: vatSol(seconds),
    };
  }

  // Stakewiz's view of the validator, shared by Health and Ranking
  const stakewiz = cached(
    async () => {
      const response = await fetchImpl(`https://api.stakewiz.com/validator/${votePubkey}`, {
        signal: AbortSignal.timeout(10_000),
      });
      if (!response.ok) {
        throw new Error(`Stakewiz answered ${response.status}`);
      }
      return response.json();
    },
    60_000,
    now
  );

  async function health() {
    // Fresh vote accounts and tip together: "slots behind tip" as on the dashboard
    const [votes, tip, seconds, epochInfo] = await Promise.all([
      connection.getVoteAccounts('confirmed'),
      connection.getSlot('confirmed'),
      slotSeconds(),
      connection.getEpochInfo(),
    ]);
    const lag = computeLag(votes, votePubkey);
    if (!lag) {
      throw new Error('Vote account not found in getVoteAccounts');
    }
    const settled = await Promise.allSettled([
      clusterNodes(),
      voteState(),
      tipDistribution(epochInfo.epoch),
      stakewiz(),
    ]);
    const value = (i) => (settled[i].status === 'fulfilled' ? settled[i].value : null);
    settled
      .filter((s) => s.status === 'rejected')
      .forEach((s) => console.log(`Health: ${s.reason?.message}`));
    const state = value(1);
    const sw = value(3);
    const vat = vatSol(seconds);
    return {
      delinquent: lag.delinquent,
      slotsBehindTip: Math.max(0, tip - lag.account.lastVote),
      inflationCommissionBps:
        state?.inflationCommissionBps ?? lag.account.inflationRewardsCommissionBps ?? null,
      blockRevenueCommissionBps: state?.blockRevenueCommissionBps ?? null,
      mevCommissionBps: value(2)?.commissionBps ?? null,
      version: value(0)?.find((n) => n.pubkey === identity)?.version ?? null,
      voteFunds: state ? state.withdrawable : null,
      vat,
      vatEpochs: state ? vatEpochsCovered(state.withdrawable, vat) : null,
      stakewiz: sw
        ? {
            version: sw.version ?? null,
            versionValid: typeof sw.version_valid === 'boolean' ? sw.version_valid : null,
            uptime: sw.uptime ?? null,
            wizScore: sw.wiz_score ?? null,
          }
        : null,
    };
  }

  async function stake() {
    const [epochInfo, accounts, votes] = await Promise.all([
      connection.getEpochInfo(),
      connection.getParsedProgramAccounts(STAKE_PROGRAM, {
        filters: [{ memcmp: { offset: 124, bytes: votePubkey } }],
      }),
      voteAccounts().catch(() => null),
    ]);
    const lag = votes ? computeLag(votes, votePubkey) : null;
    return {
      ...groupStakeChanges(accounts, epochInfo.epoch, (staker, withdrawer) =>
        resolveStakeSource(staker, withdrawer, stakeLabels)
      ),
      activatedStake: lag ? lag.activatedStake : null,
    };
  }

  async function balances() {
    const [identityBalance, state, seconds] = await Promise.all([
      balanceOf(identity),
      voteState(),
      slotSeconds(),
    ]);
    const collector = state.blockRevenueCollector;
    const separateCollector = collector && collector !== identity && collector !== votePubkey;
    return {
      identityBalance,
      voteWithdrawable: state.withdrawable,
      vatEpochs: vatEpochsCovered(state.withdrawable, vatSol(seconds)),
      collector: separateCollector ? collector : null,
      collectorBalance: separateCollector ? await balanceOf(collector) : null,
    };
  }

  async function rank() {
    const data = await stakewiz();
    return {
      rank: data.rank,
      wizScore: data.wiz_score,
      voteSuccess: data.vote_success,
      skipRate: data.skip_rate,
    };
  }

  // Commands bypass the dashboard's refresh cooldown: views asked for within 5s share one load.
  // Rewards has its own per-epoch cache in the tracker.
  const shared = (fn) => cached(fn, 5_000, now, 120_000);
  return {
    menu: shared(menu),
    epoch: shared(epoch),
    rewards,
    health: shared(health),
    stake: shared(stake),
    balances: shared(balances),
    rank: shared(rank),
  };
}

module.exports = {
  KNOWN_STAKE_AUTHORITIES,
  parseStakeLabels,
  resolveStakeSource,
  groupStakeChanges,
  inflationGrossSol,
  votingEfficiency,
  vatSol,
  vatEpochsCovered,
  computeLag,
  parseTipCommissionBps,
  tipDistributionAddress,
  nextLeaderSlotSeconds,
  cached,
  createDataSource,
};
