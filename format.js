// Pure HTML renderers for the dashboard views (Telegram parse_mode HTML), kept free of I/O so
// they can be tested. Telegram rules they follow: only <b>, <i>, <a>, <code>, <blockquote> tags,
// no link inside <code>, few links, at most 100 entities and 4096 visible characters.

const { formatSeconds } = require('./lib');

const MAX_VISIBLE_CHARS = 4000; // Telegram's limit is 4096, keep a margin
const ROW_WIDTH = 30; // monospace rows wrap past ~32 characters on a phone
const MAX_TOP_SLOTS = 3;
const MAX_LISTED_SKIPPED = 50;
const MAX_LISTED_GROUPS = 5;
const VOTE_LAG_TOLERANCE = 16; // slots; the cluster reads 0 or 7 behind while voting normally

const VIEWS = {
  menu: 'Menu',
  epoch: 'Epoch',
  rewards: 'Rewards',
  health: 'Health',
  stake: 'Stake',
  balances: 'Balances',
  rank: 'Ranking',
};

// Buttons of dashboards posted before this redesign, still in chats
const LEGACY_CALLBACKS = {
  epochInfos: 'epoch',
  rewards: 'rewards',
  balances: 'balances',
  ranking: 'rank',
  stakeChanges: 'stake',
};

function escapeHtml(value) {
  return String(value).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

// Length of the text Telegram counts: tags removed, entities decoded
function visibleLength(html) {
  return html.replace(/<[^>]*>/g, '').replace(/&(lt|gt|amp|quot);/g, '_').length;
}

function fmt(n, digits = 2) {
  return new Intl.NumberFormat('en-US', {
    minimumFractionDigits: digits,
    maximumFractionDigits: digits,
  }).format(n);
}

function fmtSigned(n, digits = 0) {
  return (n < 0 ? '−' : '+') + fmt(Math.abs(n), digits);
}

function fmtPercent(fraction, digits = 2) {
  return `${(fraction * 100).toFixed(digits)}%`;
}

function shortAddress(address) {
  return `${address.slice(0, 4)}…${address.slice(-4)}`;
}

function bar(fraction, width = 10) {
  const full = Math.round(Math.min(Math.max(fraction, 0), 1) * width);
  return '▰'.repeat(full) + '▱'.repeat(width - full);
}

function utcTime(date) {
  return `${date.toISOString().slice(11, 19)} UTC`;
}

const MONTHS = 'Jan Feb Mar Apr May Jun Jul Aug Sep Oct Nov Dec'.split(' ');

// "14 Dec 02:43 UTC", without depending on the host's locale data
function utcDateTime(date) {
  const time = date.toISOString().slice(11, 16);
  return `${date.getUTCDate()} ${MONTHS[date.getUTCMonth()]} ${time} UTC`;
}

const slotLink = (slot) =>
  `<a href="https://explorer.solana.com/block/${slot}">${fmt(slot, 0)}</a>`;
const addressLink = (address, text) =>
  `<a href="https://explorer.solana.com/address/${address}">${escapeHtml(text)}</a>`;

// Aligned "label   value" rows, one inline <code> per line. Not a <pre> block: Telegram draws a
// copy button over its top-right corner, on top of the first right-aligned value. Each line is an
// entity, and a message keeps its formatting up to 100 of them (the Rewards view uses ~25).
function rows(pairs) {
  const lines = pairs.filter(Boolean).map(([label, value]) => {
    const left = String(label);
    const right = String(value);
    return left + ' '.repeat(Math.max(ROW_WIDTH - left.length - right.length, 1)) + right;
  });
  return lines.map((line) => `<code>${escapeHtml(line)}</code>`).join('\n');
}

const menuKeyboard = () => ({
  inline_keyboard: [
    [
      { text: '📅 Epoch', callback_data: 'v:epoch' },
      { text: '🎁 Rewards', callback_data: 'v:rewards' },
    ],
    [
      { text: '🩺 Health', callback_data: 'v:health' },
      { text: '🔄 Stake', callback_data: 'v:stake' },
    ],
    [
      { text: '💰 Balances', callback_data: 'v:balances' },
      { text: '📊 Ranking', callback_data: 'v:rank' },
    ],
  ],
});

const viewKeyboard = (view, firstLabel = '🔄 Refresh') => ({
  inline_keyboard: [
    [
      { text: firstLabel, callback_data: `v:${view}` },
      { text: '⬅️ Menu', callback_data: 'v:menu' },
    ],
  ],
});

// "Rewards · Bob · 14:02:11 UTC"
function footer(view, who, date) {
  const parts = [VIEWS[view]];
  if (who) {
    parts.push(who);
  }
  parts.push(utcTime(date));
  return `<i>${escapeHtml(parts.join(' · '))}</i>`;
}

function renderLoading(view) {
  return { text: `⏳ Fetching ${VIEWS[view].toLowerCase()}…`, reply_markup: undefined };
}

function renderError(view, { who, date }) {
  return {
    text:
      `⚠️ Couldn't load ${escapeHtml(VIEWS[view].toLowerCase())}: the RPC failed or was too slow.` +
      `\n\n${footer(view, who, date)}`,
    reply_markup: viewKeyboard(view, '🔁 Retry'),
  };
}

function nextSlotPhrase(nextSlotSeconds) {
  return nextSlotSeconds === null
    ? 'no more leader slots this epoch'
    : `next leader slot in ~${formatSeconds(nextSlotSeconds)}`;
}

// status may be null (RPC failed): the menu still works, without the status lines
function menuBody(name, status, date) {
  const lines = [`<b>${escapeHtml(name)}</b>`];
  if (status) {
    lines.push(
      `Epoch ${status.epoch} ${bar(status.progress)} ${Math.floor(status.progress * 100)}%`
    );
    if (status.delinquent === true) {
      lines.push('🔴 Delinquent');
    } else if (status.delinquent === false) {
      lines.push(`🟢 Voting · ${nextSlotPhrase(status.nextSlotSeconds)}`);
    }
    lines.push(`<i>Status at ${utcTime(date)}</i>`);
  }
  return lines.join('\n');
}

function epochBody(d) {
  const skip = (p) => (p && p.leaderSlots > 0 ? 1 - p.blocksProduced / p.leaderSlots : null);
  const mySkip = skip(d.production.mine);
  const clusterSkip = skip(d.production.cluster);
  const voting = d.voting || {};
  const pct = (v) => (v === null || v === undefined ? 'n/a' : fmtPercent(v));
  return [
    `<b>Epoch ${d.epoch}</b>`,
    `${bar(d.slotIndex / d.slotsInEpoch)} ${fmtPercent(d.slotIndex / d.slotsInEpoch, 1)}`,
    rows([
      ['Ends', utcDateTime(d.endsAt)],
      ['Time left', formatSeconds(d.secondsLeft)],
      ['Leader slots', `${d.leaderDone} / ${d.leaderTotal}`],
      [
        'Next slot',
        d.nextSlotSeconds === null ? 'none left' : `~${formatSeconds(d.nextSlotSeconds)}`,
      ],
      ['Skip rate', mySkip === null ? 'n/a' : fmtPercent(mySkip)],
      ['  cluster', clusterSkip === null ? 'n/a' : fmtPercent(clusterSkip)],
      ['Voting', pct(voting.mine)],
      ['  cluster', pct(voting.cluster)],
      ['Active stake', `${fmt(d.activeStake)} SOL`],
    ]),
    '<i>Voting: share of the possible voting rewards earned so far (vx.tools).</i>',
  ].join('\n');
}

// Builds the rewards text, shortening lists until it fits Telegram's limit
function rewardsBody(d) {
  const s = d.summary;
  const skippedCount = d.production
    ? d.production.leaderSlots - d.production.blocksProduced
    : s.skipped.length;
  const doneCount = d.production ? d.production.leaderSlots : s.producedCount + s.skipped.length;
  const known = (v) => v !== null && v !== undefined && !Number.isNaN(v);
  const times = (a, b) => (known(a) && known(b) ? a * b : null);
  // The validator's own income: all block revenue (no sharing with stakers yet), its share of
  // the MEV tips and of the inflation, minus the VAT burned at the epoch start
  const income = (blocks, tips, inflationGross) => {
    const parts = {
      blocks,
      mev: times(tips, d.mevShare),
      inflation: times(inflationGross, d.inflationCommission),
      vat: d.vat,
    };
    const all = [parts.blocks, parts.mev, parts.inflation, parts.vat];
    parts.net = all.every(known) ? parts.blocks + parts.mev + parts.inflation - parts.vat : null;
    return parts;
  };
  const soFar = income(s.totalRewards, d.mev, d.inflationGross);
  const projected = income(
    s.estimatedTotalRewards,
    known(d.mev) ? s.estimatedTotalMEV : null,
    d.inflationProjectedGross
  );
  const sol = (v, digits) => (known(v) ? `${fmt(v, digits)} SOL` : 'n/a');
  const incomeRows = (p, digits) => [
    ['Block rewards', sol(p.blocks, digits)],
    ['MEV share', sol(p.mev, digits)],
    ['Inflation share', sol(p.inflation, digits)],
    ['VAT', known(p.vat) ? `−${fmt(p.vat, digits)} SOL` : 'n/a'],
    ['Net', known(p.net) && p.net < 0 ? `−${fmt(-p.net, digits)} SOL` : sol(p.net, digits)],
  ];
  const share = (v) =>
    known(v) ? fmtPercent(v, Math.abs(v * 100 - Math.round(v * 100)) < 1e-9 ? 0 : 2) : 'n/a';
  const grossNote =
    `MEV: ${share(d.mevShare)} of ${known(d.mev) ? fmt(d.mev, 4) : 'n/a'} SOL tips. ` +
    `Inflation: ${share(d.inflationCommission)} of ${known(d.inflationGross) ? fmt(d.inflationGross, 4) : 'n/a'} SOL ` +
    `(voting + producer bonus). Jito BAM boost not included.`;

  const build = (maxBest, maxSkipped) => {
    const parts = [
      `<b>Rewards · epoch ${d.epoch}</b>`,
      rows([
        ['Produced', `${doneCount - skippedCount} / ${doneCount}`],
        ['Skipped', `${skippedCount}`],
      ]),
      '<b>Accrued so far</b>',
      rows(incomeRows(soFar, 4)),
      '<b>Projected at epoch end</b>',
      rows(incomeRows(projected, 2)),
      `<i>${escapeHtml(grossNote)}</i>`,
    ];
    if (s.bestSlots.length > 0) {
      parts.push(
        '<b>Top slots</b>\n' +
          s.bestSlots
            .slice(0, MAX_TOP_SLOTS)
            .map((item) => `${slotLink(item.slot)} · ${fmt(item.rewards, 4)} SOL`)
            .join('\n')
      );
      const best = s.bestSlots.slice(0, maxBest);
      const lines = best.map((item) => `${fmt(item.slot, 0)}  ${fmt(item.rewards, 4)}`);
      parts.push(
        `<blockquote expandable><b>Best slots (${best.length} of ${s.producedCount})</b>\n` +
          `${escapeHtml(lines.join('\n'))}</blockquote>`
      );
    }
    if (s.skipped.length > 0) {
      const listed = s.skipped.slice(0, maxSkipped).map((item) => fmt(item.slot, 0));
      if (s.skipped.length > listed.length) {
        listed.push(`…and ${s.skipped.length - listed.length} more`);
      }
      parts.push(
        `<blockquote expandable><b>Skipped slots (${s.skipped.length})</b>\n` +
          `${escapeHtml(listed.join('\n'))}</blockquote>`
      );
    }
    if (!d.skippedConsistent) {
      parts.push('⚠️ The RPC reports fewer skipped slots than listed, some may be missing data.');
    }
    if (s.unknown.length > 0) {
      parts.push(`⚠️ ${s.unknown.length} slots couldn't be fetched (RPC error), try again.`);
    }
    return parts.join('\n');
  };

  let maxBest = 50;
  let maxSkipped = MAX_LISTED_SKIPPED;
  let text = build(maxBest, maxSkipped);
  while (visibleLength(text) > MAX_VISIBLE_CHARS - 200 && (maxBest > 0 || maxSkipped > 0)) {
    maxBest = Math.floor(maxBest / 2);
    maxSkipped = Math.floor(maxSkipped / 2);
    text = build(maxBest, maxSkipped);
  }
  return text;
}

function healthBody(d) {
  const na = (v, f) => (v === null || v === undefined ? 'n/a' : f(v));
  // A few slots behind is how Alpenglow vote accounts read (see computeLag), not a problem
  const lagText = (n) => (n <= VOTE_LAG_TOLERANCE ? 'up to date' : `${fmt(n, 0)} slots behind`);
  const bps = (v) => `${fmt(v / 100, v % 100 ? 2 : 0)}%`;
  const lines = [
    '<b>Health</b>',
    d.delinquent ? '🔴 Delinquent' : '🟢 Voting, not delinquent',
    rows([
      ['Last vote', na(d.voteLag, lagText)],
      ['Inflation comm.', na(d.inflationCommissionBps, bps)],
      ['Block rev. comm.', na(d.blockRevenueCommissionBps, bps)],
      ['MEV commission', na(d.mevCommissionBps, bps)],
      ['Version', na(d.version, String)],
      ['VAT funds', na(d.voteFunds, (v) => `${fmt(v, 4)} SOL`)],
      ['  covers', na(d.vatEpochs, (v) => `${v} epoch${v === 1 ? '' : 's'}`)],
    ]),
  ];
  if (d.vatEpochs !== null && d.vatEpochs !== undefined && d.vatEpochs < 2) {
    lines.push(
      `${d.vatEpochs < 1 ? '🔴' : '⚠️'} Top up the vote account: below the VAT plus rent, the ` +
        'validator is left out of the next epoch (no votes, no blocks).'
    );
  }
  lines.push(
    `<i>VAT: ${fmt(d.vat, 1)} SOL burned from the vote account each epoch. ` +
      `Last vote: against the newest in the cluster, up to ${VOTE_LAG_TOLERANCE} slots is normal.</i>`
  );
  return lines.join('\n');
}

function stakeGroupLines(groups, sign) {
  const listed = groups.slice(0, MAX_LISTED_GROUPS);
  const lines = listed.map((g) => {
    const name = g.label
      ? `${escapeHtml(g.label)}${{ pool: ' ✓', label: ' ✎' }[g.source] || ''}`
      : addressLink(g.authority, shortAddress(g.authority));
    return `• ${name}  ${fmtSigned(sign * g.amount)}`;
  });
  const rest = groups.slice(MAX_LISTED_GROUPS);
  if (rest.length > 0) {
    const restTotal = rest.reduce((acc, g) => acc + g.amount, 0);
    lines.push(`• ${rest.length} others  ${fmtSigned(sign * restTotal)}`);
  }
  return lines.join('\n');
}

function stakeBody(d) {
  const parts = [`<b>Stake changes → epoch ${d.epoch + 1}</b>`];
  const { activating, deactivating } = d;
  if (activating.groups.length === 0 && deactivating.groups.length === 0) {
    parts.push('No stake activating or deactivating.');
  }
  if (activating.groups.length > 0) {
    parts.push(`<b>Activating ${fmtSigned(activating.total, 2)} SOL</b>`);
    parts.push(stakeGroupLines(activating.groups, 1));
  }
  if (deactivating.groups.length > 0) {
    parts.push(`<b>Deactivating ${fmtSigned(-deactivating.total, 2)} SOL</b>`);
    parts.push(stakeGroupLines(deactivating.groups, -1));
  }
  parts.push(
    rows([
      ['Net change', `${fmtSigned(activating.total - deactivating.total, 2)} SOL`],
      ['Delegators', `${d.delegators} (${d.accounts} accounts)`],
    ])
  );
  const sources = new Set(
    [...activating.groups, ...deactivating.groups].filter((g) => g.label).map((g) => g.source)
  );
  const legend = [];
  if (sources.has('pool')) {
    legend.push('✓ stake pool, proven on chain');
  }
  if (sources.has('label')) {
    legend.push('✎ from STAKE_LABELS');
  }
  if (legend.length > 0) {
    parts.push(`<i>${legend.join(' · ')}</i>`);
  }
  return parts.join('\n');
}

function balancesBody(d) {
  return [
    '<b>Balances</b>',
    rows([
      ['Identity', `${fmt(d.identityBalance, 4)} SOL`],
      ['Vote account', `${fmt(d.voteWithdrawable, 4)} SOL`],
      ['  covers', `${d.vatEpochs} epochs of VAT`],
      d.collector && ['Fee collector', `${fmt(d.collectorBalance, 4)} SOL`],
    ]),
    d.collector
      ? `<i>Fee collector: ${addressLink(d.collector, shortAddress(d.collector))}, receives the block rewards.</i>`
      : null,
    '<i>Vote account: withdrawable (rent excluded), pays the VAT each epoch.</i>',
  ]
    .filter(Boolean)
    .join('\n');
}

function rankBody(d) {
  return [
    '<b>Ranking</b> (Stakewiz)',
    rows([
      ['Rank', d.rank == null ? 'n/a' : `#${d.rank}`],
      ['Wiz score', d.wizScore == null ? 'n/a' : `${d.wizScore}%`],
      ['Vote success', d.voteSuccess == null ? 'n/a' : `${d.voteSuccess}%`],
      ['Skip rate', d.skipRate == null ? 'n/a' : `${Number(d.skipRate).toFixed(2)}%`],
    ]),
  ].join('\n');
}

const BODIES = {
  epoch: epochBody,
  rewards: rewardsBody,
  health: healthBody,
  stake: stakeBody,
  balances: balancesBody,
  rank: rankBody,
};

// Full message for a loaded view: body + footer + keyboard
function renderView(view, data, { who, date, name }) {
  if (view === 'menu') {
    return { text: menuBody(name, data, date), reply_markup: menuKeyboard() };
  }
  return {
    text: `${BODIES[view](data)}\n\n${footer(view, who, date)}`,
    reply_markup: viewKeyboard(view),
  };
}

module.exports = {
  VIEWS,
  LEGACY_CALLBACKS,
  escapeHtml,
  visibleLength,
  fmt,
  bar,
  shortAddress,
  utcDateTime,
  renderView,
  renderLoading,
  renderError,
  menuKeyboard,
};
