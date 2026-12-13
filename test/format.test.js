const test = require('node:test');
const assert = require('node:assert');
const {
  escapeHtml,
  visibleLength,
  bar,
  shortAddress,
  utcDateTime,
  fmtDuration,
  healthChecks,
  renderView,
  renderLoading,
  renderError,
} = require('../format');
const { summarizeRewards } = require('../lib');

const date = new Date('2026-12-13T14:02:11Z');
const meta = { who: 'Bob <script>', date, name: 'Paragon & Co' };

// Telegram rejects the whole message on an unbalanced or unsupported tag
function assertValidTelegramHtml(html) {
  // No <pre>: Telegram draws a copy button over its top-right corner, on top of the first value
  const allowed = new Set(['b', 'i', 'a', 'code', 'blockquote']);
  const stack = [];
  let entities = 0;
  for (const [, closing, tag] of html.matchAll(/<(\/?)([a-z]+)[^>]*>/g)) {
    assert.ok(allowed.has(tag), `unsupported tag <${tag}>`);
    if (closing) {
      assert.strictEqual(stack.pop(), tag, `unbalanced </${tag}>`);
    } else {
      assert.ok(!(tag === 'a' && stack.includes('code')), 'a link inside <code>');
      stack.push(tag);
      entities++;
    }
  }
  assert.deepStrictEqual(stack, [], 'unclosed tags');
  // Telegram drops the formatting past 100 entities in a message
  assert.ok(entities <= 100, `too many entities: ${entities}`);
  assert.ok(visibleLength(html) <= 4096, `too long: ${visibleLength(html)}`);
}

// The aligned rows: one inline <code> per line
function preLines(html) {
  return [...html.matchAll(/<code>([^<]*)<\/code>/g)].map((m) =>
    m[1].replace(/&(lt|gt|amp);/g, '_')
  );
}

const epochData = {
  epoch: 1113,
  slotIndex: 216_000,
  slotsInEpoch: 432_000,
  secondsLeft: 44_000,
  endsAt: new Date('2026-12-14T02:43:00Z'),
  leaderTotal: 284,
  leaderDone: 120,
  nextSlotSeconds: 457,
  production: {
    mine: { leaderSlots: 120, blocksProduced: 119 },
    cluster: { leaderSlots: 200_000, blocksProduced: 199_850 },
  },
  voting: { mine: 0.99906, cluster: 0.99806 },
  activeStake: 270_780.98,
};

// Every aligned row fits a phone: 30 characters
function assertRowsFit(html) {
  for (const line of preLines(html)) {
    assert.ok(line.length <= 30, `row too wide for a phone: "${line}"`);
  }
}

test('helpers: escaping, bar, short address, UTC date, durations', () => {
  assert.strictEqual(escapeHtml('a<b>&c'), 'a&lt;b&gt;&amp;c');
  assert.strictEqual(visibleLength('<b>a&amp;b</b>'), 3);
  assert.strictEqual(bar(0.52), '▰▰▰▰▰▱▱▱▱▱');
  assert.strictEqual(bar(1.4), '▰'.repeat(10));
  assert.strictEqual(shortAddress('FiRep26iRQbMaKbqhhs5CqXqy7YrHn462LbnQhXzB2ps'), 'FiRe…B2ps');
  // As on stats.paragon.gdn
  assert.strictEqual(utcDateTime(new Date('2026-12-14T02:43:00Z')), 'Mon, 14 Dec, 02:43 UTC');
  assert.deepStrictEqual([45, 457, 3599, 42_480, 100_000].map(fmtDuration), [
    '45 s',
    '8 min',
    '60 min',
    '11.8 h',
    '1.2 d',
  ]);
});

test('menu: name, one status dot, epoch, no emoji on the buttons', () => {
  const menu = renderView(
    'menu',
    { epoch: 1113, progress: 0.523, delinquent: false, nextSlotSeconds: 457 },
    meta
  );
  assertValidTelegramHtml(menu.text);
  assert.strictEqual(
    menu.text,
    '<b>Paragon &amp; Co</b> · Solana validator\n' +
      '🟢 Voting · next leader slot in ~8 min\n' +
      'Epoch 1113 ▰▰▰▰▰▱▱▱▱▱ 52.3%\n' +
      '<i>Updated 14:02:11 UTC</i>'
  );
  assert.deepStrictEqual(
    menu.reply_markup.inline_keyboard.map((row) => row.map((b) => b.text)),
    [
      ['Epoch', 'Rewards'],
      ['Health', 'Stake'],
      ['Balances', 'Ranking'],
    ]
  );
  const delinquent = renderView('menu', { epoch: 1, progress: 0, delinquent: true }, meta);
  assert.match(delinquent.text, /🔴 Delinquent/);
  const noStatus = renderView('menu', null, meta);
  assert.strictEqual(noStatus.text, '<b>Paragon &amp; Co</b> · Solana validator');
});

test('epoch: progress, end time, rows, voting against the cluster average', () => {
  const epoch = renderView('epoch', epochData, meta);
  assertValidTelegramHtml(epoch.text);
  assertRowsFit(epoch.text);
  assert.match(epoch.text, /^<b>Epoch 1113 progress<\/b>\n▰▰▰▰▰▱▱▱▱▱ 50\.0%\n/);
  assert.match(epoch.text, /Ends Mon, 14 Dec, 02:43 UTC · in ~12\.2 h/);
  assert.deepStrictEqual(preLines(epoch.text), [
    'Leader slots         120 / 284',
    'Next leader slot     in ~8 min',
    'Skip rate                0.83%',
    '  cluster                0.08%',
    'Voting vs cluster       100.1%',
    'Activated stake    270,781 SOL',
  ]);
  assert.match(epoch.text, /<i>Epoch · Bob &lt;script&gt; · 14:02:11 UTC<\/i>$/);
  assert.deepStrictEqual(
    epoch.reply_markup.inline_keyboard[0].map((b) => [b.text, b.callback_data]),
    [
      ['↻ Refresh', 'v:epoch'],
      ['‹ Menu', 'v:menu'],
    ]
  );
});

test('epoch: missing voting and production show a dash', () => {
  const text = renderView(
    'epoch',
    {
      ...epochData,
      voting: { mine: 0.99, cluster: null },
      production: { mine: null, cluster: null },
      nextSlotSeconds: null,
    },
    meta
  ).text;
  assert.match(text, /Skip rate +—/);
  assert.match(text, /Voting vs cluster +—/);
  assert.match(text, /Next leader slot +none left/);
  assert.doesNotMatch(text, /n\/a|undefined|NaN/);
  assert.doesNotMatch(renderView('epoch', { ...epochData, voting: undefined }, meta).text, /NaN/);
});

const rewardsData = (overrides = {}) => ({
  epoch: 9,
  summary: summarizeRewards(
    [
      { slot: 5, status: 'produced', rewards: 0.2 },
      { slot: 6, status: 'produced', rewards: 0.3 },
    ],
    { totalLeaderSlots: 4, mevBalance: 2 }
  ),
  production: { leaderSlots: 2, blocksProduced: 2 },
  skippedConsistent: true,
  mev: 2,
  mevShare: 0.08 * 0.97,
  mevCommissionBps: 800,
  inflationGross: 20,
  inflationCommission: 0.05,
  inflationProjectedGross: 40,
  vat: 0.8,
  leaderTotal: 4,
  ...overrides,
});

test('rewards: projected net first, then so far and projected side by side', () => {
  const text = renderView('rewards', rewardsData(), meta).text;
  assertValidTelegramHtml(text);
  // So far: 0.5 + 2 × 0.0776 + 20 × 5% − 0.8 = 0.8552; projected: 1 + 0.3104 + 2 − 0.8 = 2.5104
  assert.match(
    text,
    /^<b>Epoch 9 so far<\/b>\nProjected epoch net <b>2\.51 SOL<\/b>\n0\.86 SOL earned so far · after 0\.80 SOL VAT\n/
  );
  assert.deepStrictEqual(preLines(text), [
    'SOL             So far   Proj.',
    'Block rewards    0.500   1.000',
    'MEV commission   0.155   0.310',
    'Inflation comm   1.000   2.000',
    'VAT             −0.800  −0.800',
    'Validator net    0.855   2.510',
    'Leader slots counted     2 / 4',
    'Skipped                      0',
  ]);
  assert.match(
    text,
    /MEV: 8% of 2\.000 SOL tips, after Jito’s 3%\. Inflation: 5% of 20\.000 SOL\./
  );
  assert.doesNotMatch(text, /BAM/);
});

test('rewards: amounts of 100 SOL and more still fit the row', () => {
  const summary = summarizeRewards([{ slot: 5, status: 'produced', rewards: 123.4567 }], {
    totalLeaderSlots: 2,
    mevBalance: 2,
  });
  const text = renderView('rewards', rewardsData({ summary, inflationGross: 1054 }), meta).text;
  assertRowsFit(text);
  assert.ok(preLines(text).every((line) => line.length === 30));
});

test('rewards: unknown parts show a dash, and a negative net the minus sign', () => {
  const missing = renderView(
    'rewards',
    rewardsData({
      mev: null,
      mevShare: null,
      mevCommissionBps: null,
      inflationProjectedGross: null,
    }),
    meta
  ).text;
  assertValidTelegramHtml(missing);
  assert.match(missing, /MEV commission +— +—/);
  assert.match(missing, /Projected epoch net <b>—<\/b>/);
  assert.doesNotMatch(missing, /undefined|NaN|n\/a/);

  const early = renderView(
    'rewards',
    rewardsData({
      summary: summarizeRewards([], { totalLeaderSlots: 4, mevBalance: 0 }),
      mev: 0,
      inflationGross: 1,
    }),
    meta
  ).text;
  assert.match(early, /−0\.75 SOL earned so far/);
  assert.match(early, /Validator net +−0\.750/);
  assert.doesNotMatch(early, /-0\.75/);
});

test('rewards: lists shrink until the message fits, with few links', () => {
  const results = [];
  for (let i = 0; i < 600; i++) {
    results.push({ slot: 400_000_000 + i, status: 'produced', rewards: i / 1000 });
  }
  for (let i = 0; i < 300; i++) {
    results.push({ slot: 400_001_000 + i, status: 'skipped' });
  }
  const summary = summarizeRewards(results, { totalLeaderSlots: 1000, mevBalance: 3 });
  const text = renderView(
    'rewards',
    { epoch: 9, summary, production: null, skippedConsistent: false, mev: 3 },
    meta
  ).text;
  assertValidTelegramHtml(text);
  assert.ok(visibleLength(text) <= 4000);
  assert.strictEqual((text.match(/<a /g) || []).length, 3);
  assert.match(text, /Skipped slots \(300\)/);
  assert.match(text, /…and \d+ more/);
  assert.match(text, /fewer skipped slots/);
  assert.match(text, /Leader slots counted +900 \/ 1,?000/);
});

const healthData = (overrides = {}) => ({
  delinquent: false,
  slotsBehindTip: 7,
  inflationCommissionBps: 500,
  blockRevenueCommissionBps: 10_000,
  mevCommissionBps: 800,
  version: '26.11.2',
  voteFunds: 11.4165,
  vat: 0.8,
  vatEpochs: 14,
  stakewiz: { version: '26.11.2', versionValid: true, uptime: 99.98, wizScore: 83.3 },
  ...overrides,
});

test('health: all checks passing, folded into a tap-to-open list', () => {
  const text = renderView('health', healthData(), meta).text;
  assertValidTelegramHtml(text);
  assertRowsFit(text);
  assert.match(
    text,
    /🟢 All 5 checks passing\n<blockquote expandable>✓ Voting · 7 slots behind tip\n✓ Vote account covers 14 VATs\n✓ Version 26\.11\.2\n✓ Uptime 99\.98% \(30 days\) · limit 99\.5%\n✓ Wiz score 83\.3 · limit 80<\/blockquote>/
  );
  assert.deepStrictEqual(preLines(text), [
    'Inflation commission        5%',
    'Block revenue commission  100%',
    'MEV commission              8%',
  ]);
  assert.match(text, /VAT: 0\.80 SOL per epoch, from the vote account\./);
});

test('health: failing checks first and spelled out, with the dashboard thresholds', () => {
  const low = renderView('health', healthData({ voteFunds: 1.2, vatEpochs: 1 }), meta).text;
  assertValidTelegramHtml(low);
  assert.match(
    low,
    /🟠 1 check needs attention\n! Vote account covers 1 VAT · top up before the epoch ends\n<blockquote expandable><b>All 4 others passing<\/b>\n✓ Voting/
  );
  const bad = renderView(
    'health',
    healthData({
      delinquent: true,
      vatEpochs: 0,
      stakewiz: { versionValid: false, uptime: 98, wizScore: 70 },
    }),
    meta
  ).text;
  assertValidTelegramHtml(bad);
  assert.match(
    bad,
    /🔴 5 checks need attention\n✕ Delinquent · 7 slots behind tip\n✕ Vote account can't pay the next VAT/
  );
  assert.match(bad, /! Version 26\.11\.2 · Stakewiz doesn't accept it/);
  assert.match(bad, /! Uptime 98% \(30 days\) · limit 99\.5%/);
  assert.match(bad, /! Wiz score 70\.0 · limit 80/);
  assert.doesNotMatch(bad, /blockquote/);
  // More than 128 slots behind the tip warns, as on the dashboard
  assert.strictEqual(healthChecks(healthData({ slotsBehindTip: 129 }))[0].level, 'warning');
  assert.strictEqual(healthChecks(healthData({ slotsBehindTip: 128 }))[0].level, 'good');
});

test('health: without Stakewiz, the on-chain checks only, and it says so', () => {
  const text = renderView(
    'health',
    healthData({ stakewiz: null, voteFunds: null, vatEpochs: null, mevCommissionBps: null }),
    meta
  ).text;
  assertValidTelegramHtml(text);
  assert.match(text, /🟢 All 1 check passing/);
  assert.match(text, /MEV commission +—/);
  assert.match(text, /Stakewiz checks unavailable\./);
});

test('stake: groups with labels, linked addresses, "others" and a legend', () => {
  const group = (amount, extra) => ({ amount, ...extra });
  const text = renderView(
    'stake',
    {
      epoch: 1113,
      activating: {
        total: 25_404,
        groups: [
          group(20_000, { label: 'Found<ation>', source: 'label' }),
          group(4_500, { label: 'JitoSOL', source: 'pool' }),
          group(300, { label: 'Solana Foundation', source: 'known' }),
          ...[1, 2, 3, 4, 5].map((n) =>
            group(100 + n, {
              source: 'address',
              authority: `Addr${n}1111111111111111111111111111111`,
            })
          ),
        ],
      },
      deactivating: { total: 1_200, groups: [group(1_200, { label: 'JitoSOL', source: 'pool' })] },
      delegators: 72,
      accounts: 85,
      activatedStake: 270_780.98,
    },
    meta
  ).text;
  assertValidTelegramHtml(text);
  assertRowsFit(text);
  assert.match(
    text,
    /^<b>Stake change at epoch 1114<\/b>\n\+25,404 activating · −1,200 deactivating\n/
  );
  assert.match(text, /• Found&lt;ation&gt; ✎ {2}\+20,000/);
  assert.match(text, /• JitoSOL ✓ {2}\+4,500/);
  assert.match(text, /• Solana Foundation {2}\+300/);
  assert.match(text, /3 others {2}\+312/);
  assert.match(text, /<b>Deactivating<\/b>\n• JitoSOL ✓ {2}−1,200/);
  assert.deepStrictEqual(preLines(text), [
    'Activated stake    270,781 SOL',
    'Delegators                  72',
    'Stake accounts              85',
  ]);
  assert.match(text, /✓ stake pool, proven on chain · ✎ from STAKE_LABELS/);
});

test('stake: nothing changing', () => {
  const empty = { total: 0, groups: [] };
  const text = renderView(
    'stake',
    {
      epoch: 3,
      activating: empty,
      deactivating: empty,
      delegators: 1,
      accounts: 1,
      activatedStake: null,
    },
    meta
  ).text;
  assertValidTelegramHtml(text);
  assert.match(text, /Stake change at epoch 4<\/b>\nNothing activating or deactivating\n/);
  assert.doesNotMatch(text, /Activated stake/);
});

test('balances: VATs covered first, then the three accounts', () => {
  const text = renderView(
    'balances',
    {
      identityBalance: 0.8743,
      voteWithdrawable: 11.4165,
      vatEpochs: 14,
      collector: 'SysvarRent111111111111111111111111111111111',
      collectorBalance: 18.72,
    },
    meta
  ).text;
  assertValidTelegramHtml(text);
  assert.match(text, /^<b>Balances<\/b>\nVote account covers <b>14 VATs<\/b>\n/);
  assert.deepStrictEqual(preLines(text), [
    'Vote account        11.417 SOL',
    'Fee collector       18.720 SOL',
    'Identity             0.874 SOL',
  ]);
  assert.match(
    text,
    /Fee collector <a [^>]+>Sysv…1111<\/a> receives block rewards\. Rent excluded\./
  );
  const broke = renderView(
    'balances',
    { identityBalance: 1, voteWithdrawable: 0.5, vatEpochs: 0, collector: null },
    meta
  ).text;
  assert.match(broke, /Vote account can't pay the next VAT/);
  assert.doesNotMatch(broke, /collector/i);
});

test('ranking, loading and error views', () => {
  const rank = renderView(
    'rank',
    { rank: 102, wizScore: 83.3, voteSuccess: 99.85, skipRate: 0 },
    meta
  );
  assertValidTelegramHtml(rank.text);
  assert.match(rank.text, /^<b>Ranking<\/b> \(Stakewiz\)\nRank <b>#102<\/b>\n/);
  assert.deepStrictEqual(preLines(rank.text), [
    'Wiz score      83.3 · limit 80',
    'Vote success            99.85%',
    'Skip rate                0.00%',
  ]);
  const missing = renderView(
    'rank',
    { rank: undefined, wizScore: null, voteSuccess: 99, skipRate: undefined },
    meta
  ).text;
  assert.doesNotMatch(missing, /undefined|NaN|n\/a/);
  assert.match(missing, /Rank <b>—<\/b>/);
  assert.strictEqual(renderLoading('rewards').text, 'Loading rewards…');
  const error = renderError('health', meta);
  assertValidTelegramHtml(error.text);
  assert.doesNotMatch(error.text, /⚠️/);
  assert.strictEqual(error.reply_markup.inline_keyboard[0][0].text, '↻ Retry');
});
