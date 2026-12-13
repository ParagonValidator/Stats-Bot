const test = require('node:test');
const assert = require('node:assert');
const {
  escapeHtml,
  visibleLength,
  bar,
  shortAddress,
  utcDateTime,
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

test('helpers: escaping, bar, short address, UTC date', () => {
  assert.strictEqual(escapeHtml('a<b>&c'), 'a&lt;b&gt;&amp;c');
  assert.strictEqual(visibleLength('<b>a&amp;b</b>'), 3);
  assert.strictEqual(bar(0.52), '▰▰▰▰▰▱▱▱▱▱');
  assert.strictEqual(bar(1.4), '▰'.repeat(10));
  assert.strictEqual(shortAddress('FiRep26iRQbMaKbqhhs5CqXqy7YrHn462LbnQhXzB2ps'), 'FiRe…B2ps');
  assert.strictEqual(utcDateTime(new Date('2026-12-14T02:43:00Z')), '14 Dec 02:43 UTC');
});

test('menu: status lines, escaped name, and a menu without status when the RPC failed', () => {
  const menu = renderView(
    'menu',
    { epoch: 1113, progress: 0.52, delinquent: false, nextSlotSeconds: 457 },
    meta
  );
  assertValidTelegramHtml(menu.text);
  assert.match(menu.text, /<b>Paragon &amp; Co<\/b>/);
  assert.match(menu.text, /Epoch 1113 ▰▰▰▰▰▱▱▱▱▱ 52%/);
  assert.match(menu.text, /🟢 Voting · next leader slot in ~7m 37s/);
  assert.match(menu.text, /Status at 14:02:11 UTC/);
  assert.strictEqual(menu.reply_markup.inline_keyboard.flat().length, 6);

  const delinquent = renderView('menu', { epoch: 1, progress: 0, delinquent: true }, meta);
  assert.match(delinquent.text, /🔴 Delinquent/);

  const noStatus = renderView('menu', null, meta);
  assert.strictEqual(noStatus.text, '<b>Paragon &amp; Co</b>');
});

test('views carry a footer with the escaped requester, and Refresh/Menu buttons', () => {
  const epoch = renderView('epoch', epochData, meta);
  assertValidTelegramHtml(epoch.text);
  assert.match(epoch.text, /<i>Epoch · Bob &lt;script&gt; · 14:02:11 UTC<\/i>$/);
  assert.deepStrictEqual(
    epoch.reply_markup.inline_keyboard[0].map((b) => b.callback_data),
    ['v:epoch', 'v:menu']
  );
  assert.match(epoch.text, /Skip rate +0\.83%/);
  assert.match(epoch.text, /cluster +0\.08%/);
  assert.match(epoch.text, /Voting +99\.91%<\/code>\n<code> {2}cluster +99\.81%/);
  assert.strictEqual(preLines(epoch.text).length, 9);
  for (const line of preLines(epoch.text)) {
    assert.ok(line.length <= 30, `row too wide for a phone: "${line}"`);
  }
});

test('epoch: missing voting and production show n/a', () => {
  const text = renderView(
    'epoch',
    {
      ...epochData,
      voting: { mine: null, cluster: null },
      production: { mine: null, cluster: null },
      nextSlotSeconds: null,
    },
    meta
  ).text;
  assert.match(text, /Skip rate +n\/a/);
  assert.match(text, /Voting +n\/a/);
  assert.match(text, /Next slot +none left/);
  assert.doesNotMatch(text, /Credits/);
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
});

test('rewards: no MEV account yet shows n/a', () => {
  const summary = summarizeRewards([{ slot: 5, status: 'produced', rewards: 0.1 }], {
    totalLeaderSlots: 2,
    mevBalance: 0,
  });
  const text = renderView(
    'rewards',
    {
      epoch: 9,
      summary,
      production: { leaderSlots: 1, blocksProduced: 1 },
      skippedConsistent: true,
      mev: null,
    },
    meta
  ).text;
  assertValidTelegramHtml(text);
  assert.match(text, /MEV share +n\/a/);
  assert.match(text, /Net +n\/a/);
  assert.match(text, /Produced +1 \/ 1/);
  assert.doesNotMatch(text, /undefined|NaN/);
});
test('rewards: income so far and projected, the VAT taken off', () => {
  const summary = summarizeRewards(
    [
      { slot: 5, status: 'produced', rewards: 0.2 },
      { slot: 6, status: 'produced', rewards: 0.3 },
    ],
    { totalLeaderSlots: 4, mevBalance: 2 }
  );
  const text = renderView(
    'rewards',
    {
      epoch: 9,
      summary,
      production: { leaderSlots: 2, blocksProduced: 2 },
      skippedConsistent: true,
      mev: 2,
      mevShare: 0.08 * 0.97,
      inflationGross: 20,
      inflationCommission: 0.05,
      inflationProjectedGross: 40,
      vat: 0.8,
    },
    meta
  ).text;
  assertValidTelegramHtml(text);
  // So far: 0.5 + 2 × 0.0776 + 20 × 5% - 0.8 = 0.8552
  assert.match(text, /Accrued so far<\/b>\n<code>Block rewards +0\.5000 SOL<\/code>/);
  assert.match(text, /MEV share +0\.1552 SOL/);
  assert.match(text, /Inflation share +1\.0000 SOL/);
  assert.match(text, /VAT +−0\.8000 SOL/);
  assert.match(text, /Net +0\.8552 SOL/);
  // Projected: 1 + 4 × 0.0776 + 40 × 5% - 0.8 = 2.5104
  assert.match(text, /Projected at epoch end<\/b>\n<code>Block rewards +1\.00 SOL<\/code>/);
  assert.match(text, /Net +2\.51 SOL/);
  assert.match(text, /MEV: 7\.76% of 2\.0000 SOL tips\. Inflation: 5% of 20\.0000 SOL/);
  assert.match(text, /Jito BAM boost not included/);
  for (const line of preLines(text)) {
    assert.ok(line.length <= 30, `row too wide for a phone: "${line}"`);
  }
});

test('health: values and n/a for what could not be read', () => {
  const text = renderView(
    'health',
    {
      delinquent: false,
      voteLag: 7,
      inflationCommissionBps: 500,
      blockRevenueCommissionBps: 10_000,
      mevCommissionBps: 800,
      version: null,
      voteFunds: 11.4165,
      vat: 0.8,
      vatEpochs: 14,
    },
    meta
  ).text;
  assertValidTelegramHtml(text);
  // 7 behind is how a third of the cluster reads while voting normally
  assert.match(text, /Last vote +up to date/);
  assert.match(text, /Inflation comm\. +5%/);
  assert.match(text, /Block rev\. comm\. +100%/);
  assert.match(text, /MEV commission +8%/);
  assert.match(text, /Version +n\/a/);
  assert.match(text, /VAT funds +11\.4165 SOL<\/code>\n<code> {2}covers +14 epochs/);
  assert.match(text, /VAT: 0\.8 SOL burned from the vote account each epoch/);
  assert.doesNotMatch(text, /Top up|Root|fee/i);
  for (const line of preLines(text)) {
    assert.ok(line.length <= 30, `row too wide for a phone: "${line}"`);
  }
});
test('health: a real vote gap shows its size', () => {
  const text = renderView('health', { delinquent: false, voteLag: 40, vat: 0.8 }, meta).text;
  assert.match(text, /Last vote +40 slots behind/);
});
test('rewards: a negative net (early in the epoch, VAT paid) uses the minus sign', () => {
  const summary = summarizeRewards([], { totalLeaderSlots: 4, mevBalance: 0 });
  const text = renderView(
    'rewards',
    {
      epoch: 9,
      summary,
      production: { leaderSlots: 0, blocksProduced: 0 },
      skippedConsistent: true,
      mev: 0,
      mevShare: 0.0776,
      inflationGross: 1,
      inflationCommission: 0.05,
      inflationProjectedGross: null,
      vat: 0.8,
    },
    meta
  ).text;
  assert.match(text, /Net +−0\.7500 SOL/);
  assert.doesNotMatch(text, /-0\.75/);
});
test('health: warns when the vote account cannot pay the next VATs', () => {
  const base = { delinquent: false, voteLag: 0, vat: 0.8 };
  const low = renderView('health', { ...base, voteFunds: 1.2, vatEpochs: 1 }, meta).text;
  assert.match(low, /⚠️ Top up the vote account/);
  const empty = renderView('health', { ...base, voteFunds: 0.3, vatEpochs: 0 }, meta).text;
  assert.match(empty, /🔴 Top up the vote account/);
  assert.match(empty, /covers +0 epochs/);
  const unknown = renderView('health', { ...base, voteFunds: null, vatEpochs: null }, meta).text;
  assert.doesNotMatch(unknown, /Top up/);
  assert.match(unknown, /VAT funds +n\/a/);
});
test('stake: groups with labels, linked addresses, "others" and a legend', () => {
  const group = (amount, extra) => ({ amount, ...extra });
  const text = renderView(
    'stake',
    {
      epoch: 1113,
      activating: {
        total: 25_104,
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
      deactivating: { total: 0, groups: [] },
      delegators: 72,
      accounts: 85,
    },
    meta
  ).text;
  assertValidTelegramHtml(text);
  assert.match(text, /Stake changes → epoch 1114/);
  assert.match(text, /• Found&lt;ation&gt; ✎ {2}\+20,000/);
  assert.match(text, /• JitoSOL ✓ {2}\+4,500/);
  assert.match(text, /• Solana Foundation {2}\+300/);
  assert.match(text, /3 others {2}\+312/);
  assert.match(text, /✓ stake pool, proven on chain · ✎ from STAKE_LABELS/);
  assert.doesNotMatch(text, /Deactivating/);
});

test('stake: nothing changing', () => {
  const empty = { total: 0, groups: [] };
  const text = renderView(
    'stake',
    { epoch: 3, activating: empty, deactivating: empty, delegators: 1, accounts: 1 },
    meta
  ).text;
  assertValidTelegramHtml(text);
  assert.match(text, /No stake activating or deactivating/);
});

test('balances, ranking, loading and error views', () => {
  const balances = renderView(
    'balances',
    {
      identityBalance: 0.8743,
      voteWithdrawable: 11.4165,
      vatEpochs: 14,
      collector: 'SysvarRent111111111111111111111111111111111',
      collectorBalance: 3.25,
    },
    meta
  ).text;
  assertValidTelegramHtml(balances);
  assert.match(balances, /covers +14 epochs of VAT/);
  assert.match(balances, /Fee collector +3\.2500 SOL/);
  assert.match(balances, /Sysv…1111<\/a>, receives the block rewards/);
  const sameCollector = renderView(
    'balances',
    { identityBalance: 1, voteWithdrawable: 2, vatEpochs: 2, collector: null },
    meta
  ).text;
  assert.doesNotMatch(sameCollector, /collector/i);
  const rank = renderView(
    'rank',
    { rank: 114, wizScore: 81.89, voteSuccess: 99.84, skipRate: 0 },
    meta
  );
  assertValidTelegramHtml(rank.text);
  assert.match(rank.text, /Rank +#114/);
  assert.strictEqual(renderLoading('rewards').text, '⏳ Fetching rewards…');
  const error = renderError('health', meta);
  assertValidTelegramHtml(error.text);
  assert.strictEqual(error.reply_markup.inline_keyboard[0][0].text, '🔁 Retry');
});

test('missing Stakewiz fields and an empty cluster average show n/a, not undefined or NaN', () => {
  const rank = renderView(
    'rank',
    { rank: undefined, wizScore: null, voteSuccess: 99, skipRate: undefined },
    meta
  ).text;
  assert.doesNotMatch(rank, /undefined|NaN/);
  assert.match(rank, /Rank +n\/a/);
  const epoch = renderView('epoch', { ...epochData, voting: undefined }, meta).text;
  assert.doesNotMatch(epoch, /NaN/);
});
