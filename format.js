// Pure HTML renderers for the dashboard views (Telegram parse_mode HTML), kept free of I/O so
// they can be tested. Telegram rules they follow: only <b>, <i>, <a>, <code>, <blockquote> tags,
// no link inside <code>, few links, at most 100 entities and 4096 visible characters.

const MAX_VISIBLE_CHARS = 4000; // Telegram's limit is 4096, keep a margin
const ROW_WIDTH = 30; // monospace rows wrap past ~32 characters on a phone
const MAX_TOP_SLOTS = 3;
const MAX_LISTED_SKIPPED = 50;
const MAX_LISTED_GROUPS = 5;
// Same thresholds as the validator-stats dashboard's health checks (src/lib/checks.ts)
const VOTE_BEHIND_WARNING = 128; // slots behind the tip
const MIN_UPTIME = 99.5; // %, Stakewiz 30-day uptime
const MIN_WIZ_SCORE = 80;
const MISSING = '—';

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
const DAYS = 'Sun Mon Tue Wed Thu Fri Sat'.split(' ');

// "Mon, 14 Dec, 02:43 UTC", without depending on the host's locale data
function utcDateTime(date) {
  const time = date.toISOString().slice(11, 16);
  return `${DAYS[date.getUTCDay()]}, ${date.getUTCDate()} ${MONTHS[date.getUTCMonth()]}, ${time} UTC`;
}

// Durations as on stats.paragon.gdn: "45 s", "12 min", "3.4 h", "1.2 d"
function fmtDuration(seconds) {
  if (seconds < 60) {
    return `${Math.max(Math.round(seconds), 0)} s`;
  }
  if (seconds < 3600) {
    return `${Math.round(seconds / 60)} min`;
  }
  if (seconds < 86_400) {
    return `${(seconds / 3600).toFixed(1)} h`;
  }
  return `${(seconds / 86_400).toFixed(1)} d`;
}

const known = (v) => v !== null && v !== undefined && !Number.isNaN(v);
// Missing values show "—", as on the sites
const orMissing = (v, f) => (known(v) ? f(v) : MISSING);
// SOL amount with a true minus sign
const sol = (v, digits) => `${v < 0 ? '−' : ''}${fmt(Math.abs(v), digits)} SOL`;
const plural = (n, word) => `${n} ${word}${n === 1 ? '' : 's'}`;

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
      { text: 'Epoch', callback_data: 'v:epoch' },
      { text: 'Rewards', callback_data: 'v:rewards' },
    ],
    [
      { text: 'Health', callback_data: 'v:health' },
      { text: 'Stake', callback_data: 'v:stake' },
    ],
    [
      { text: 'Balances', callback_data: 'v:balances' },
      { text: 'Ranking', callback_data: 'v:rank' },
    ],
  ],
});

const viewKeyboard = (view, firstLabel = '↻ Refresh') => ({
  inline_keyboard: [
    [
      { text: firstLabel, callback_data: `v:${view}` },
      { text: '‹ Menu', callback_data: 'v:menu' },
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
  return { text: `Loading ${VIEWS[view].toLowerCase()}…`, reply_markup: undefined };
}

function renderError(view, { who, date }) {
  return {
    text:
      `Couldn't load ${escapeHtml(VIEWS[view].toLowerCase())}: the RPC failed or was too slow.` +
      `\n\n${footer(view, who, date)}`,
    reply_markup: viewKeyboard(view, '↻ Retry'),
  };
}

function nextSlotPhrase(nextSlotSeconds) {
  return nextSlotSeconds === null
    ? 'no more leader slots this epoch'
    : `next leader slot in ~${fmtDuration(nextSlotSeconds)}`;
}

// status may be null (RPC failed): the menu still works, without the status lines
function menuBody(name, status, date) {
  const lines = [`<b>${escapeHtml(name)}</b> · Solana validator`];
  if (status) {
    if (status.delinquent === true) {
      lines.push('🔴 Delinquent');
    } else if (status.delinquent === false) {
      lines.push(`🟢 Voting · ${nextSlotPhrase(status.nextSlotSeconds)}`);
    }
    lines.push(`Epoch ${status.epoch} ${bar(status.progress)} ${fmtPercent(status.progress, 1)}`);
    lines.push(`<i>Updated ${utcTime(date)}</i>`);
  }
  return lines.join('\n');
}

function epochBody(d) {
  const skip = (p) => (p && p.leaderSlots > 0 ? 1 - p.blocksProduced / p.leaderSlots : null);
  const progress = d.slotIndex / d.slotsInEpoch;
  const voting = d.voting || {};
  // As on the dashboard: 100% = the cluster average
  const vsCluster =
    known(voting.mine) && known(voting.cluster) && voting.cluster > 0
      ? voting.mine / voting.cluster
      : null;
  return [
    `<b>Epoch ${d.epoch} progress</b>`,
    `${bar(progress)} ${fmtPercent(progress, 1)}`,
    `Ends ${utcDateTime(d.endsAt)} · in ~${fmtDuration(d.secondsLeft)}`,
    '',
    rows([
      ['Leader slots', `${d.leaderDone} / ${d.leaderTotal}`],
      [
        'Next leader slot',
        d.nextSlotSeconds === null ? 'none left' : `in ~${fmtDuration(d.nextSlotSeconds)}`,
      ],
      ['Skip rate', orMissing(skip(d.production.mine), fmtPercent)],
      ['  cluster', orMissing(skip(d.production.cluster), fmtPercent)],
      ['Voting vs cluster', orMissing(vsCluster, (v) => fmtPercent(v, 1))],
      ['Activated stake', `${fmt(d.activeStake, 0)} SOL`],
    ]),
    '<i>Voting: 100% = cluster average (vx.tools).</i>',
  ].join('\n');
}

// Label, then two right-aligned columns ("so far", "projected"), 30 characters
function rows3(triples) {
  return triples
    .map(([label, a, b]) => {
      const right = a.padStart(7) + b.padStart(8);
      const left = label.length < ROW_WIDTH - right.length ? label : `${label} `;
      return `<code>${escapeHtml(left.padEnd(ROW_WIDTH - right.length) + right)}</code>`;
    })
    .join('\n');
}

// Builds the rewards text, shortening lists until it fits Telegram's limit
function rewardsBody(d) {
  const s = d.summary;
  const skippedCount = d.production
    ? d.production.leaderSlots - d.production.blocksProduced
    : s.skipped.length;
  const doneCount = d.production ? d.production.leaderSlots : s.producedCount + s.skipped.length;
  const totalCount = known(d.leaderTotal) ? d.leaderTotal : doneCount + s.remainingSlots;
  const times = (a, b) => (known(a) && known(b) ? a * b : null);
  // The validator's own income, as the dashboard's "Epoch N so far" card: all block revenue (no
  // sharing with stakers yet), its MEV and inflation commissions, minus the VAT burned at the
  // epoch start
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
  const n3 = (v, negate = false) =>
    known(v) ? `${negate !== v < 0 && v !== 0 ? '−' : ''}${fmt(Math.abs(v), 3)}` : MISSING;
  const share = (v) => fmtPercent(v, Math.abs(v * 100 - Math.round(v * 100)) < 1e-9 ? 0 : 2);
  const notes = [];
  if (known(d.mevCommissionBps) && known(d.mev)) {
    notes.push(
      `MEV: ${share(d.mevCommissionBps / 10_000)} of ${fmt(d.mev, 3)} SOL tips, after Jito’s 3%.`
    );
  }
  if (known(d.inflationCommission) && known(d.inflationGross)) {
    notes.push(`Inflation: ${share(d.inflationCommission)} of ${fmt(d.inflationGross, 3)} SOL.`);
  }

  const build = (maxBest, maxSkipped) => {
    const parts = [
      `<b>Epoch ${d.epoch} so far</b>`,
      `Projected epoch net <b>${orMissing(projected.net, (v) => sol(v, 2))}</b>`,
      `${orMissing(soFar.net, (v) => sol(v, 2))} earned so far` +
        (known(d.vat) ? ` · after ${sol(d.vat, 2)} VAT` : ''),
      '',
      rows3([
        ['SOL', 'So far', 'Proj.'],
        ['Block rewards', n3(soFar.blocks), n3(projected.blocks)],
        ['MEV commission', n3(soFar.mev), n3(projected.mev)],
        ['Inflation comm', n3(soFar.inflation), n3(projected.inflation)],
        ['VAT', n3(soFar.vat, true), n3(projected.vat, true)],
        ['Validator net', n3(soFar.net), n3(projected.net)],
      ]),
      '',
      rows([
        ['Leader slots counted', `${doneCount} / ${totalCount}`],
        ['Skipped', `${skippedCount}`],
      ]),
    ];
    if (s.bestSlots.length > 0) {
      parts.push(
        '<b>Top slots</b>\n' +
          s.bestSlots
            .slice(0, MAX_TOP_SLOTS)
            .map((item) => `${slotLink(item.slot)} · ${fmt(item.rewards, 3)} SOL`)
            .join('\n')
      );
      const best = s.bestSlots.slice(0, maxBest);
      const lines = best.map((item) => `${fmt(item.slot, 0)}  ${fmt(item.rewards, 3)}`);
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
      parts.push('The RPC reports fewer skipped slots than listed: some may be missing data.');
    }
    if (s.unknown.length > 0) {
      parts.push(`${plural(s.unknown.length, 'slot')} couldn't be fetched (RPC error): try again.`);
    }
    if (notes.length > 0) {
      parts.push(`<i>${escapeHtml(notes.join(' '))}</i>`);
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

// The dashboard's health checks, worst first: [{ level: good|warning|critical, text }]
function healthChecks(d) {
  const checks = [];
  const behind = known(d.slotsBehindTip) ? ` · ${plural(d.slotsBehindTip, 'slot')} behind tip` : '';
  if (d.delinquent) {
    checks.push({ level: 'critical', text: `Delinquent${behind}` });
  } else {
    const late = known(d.slotsBehindTip) && d.slotsBehindTip > VOTE_BEHIND_WARNING;
    checks.push({ level: late ? 'warning' : 'good', text: `Voting${behind}` });
  }
  if (known(d.vatEpochs)) {
    if (d.vatEpochs < 1) {
      checks.push({ level: 'critical', text: "Vote account can't pay the next VAT · top up now" });
    } else if (d.vatEpochs < 2) {
      checks.push({
        level: 'warning',
        text: 'Vote account covers 1 VAT · top up before the epoch ends',
      });
    } else {
      checks.push({ level: 'good', text: `Vote account covers ${d.vatEpochs} VATs` });
    }
  }
  const sw = d.stakewiz;
  if (sw) {
    const version = d.version ?? sw.version;
    if (known(version)) {
      checks.push(
        sw.versionValid === false
          ? { level: 'warning', text: `Version ${version} · Stakewiz doesn't accept it` }
          : { level: 'good', text: `Version ${version}` }
      );
    }
    if (known(sw.uptime)) {
      checks.push({
        level: sw.uptime >= MIN_UPTIME ? 'good' : 'warning',
        text: `Uptime ${sw.uptime}% (30 days) · limit ${MIN_UPTIME}%`,
      });
    }
    if (known(sw.wizScore)) {
      checks.push({
        level: sw.wizScore >= MIN_WIZ_SCORE ? 'good' : 'warning',
        text: `Wiz score ${fmt(sw.wizScore, 1)} · limit ${MIN_WIZ_SCORE}`,
      });
    }
  }
  const rank = { critical: 0, warning: 1, good: 2 };
  return checks.sort((a, b) => rank[a.level] - rank[b.level]);
}

const CHECK_ICON = { good: '✓', warning: '!', critical: '✕' };
const checkLine = (c) => `${CHECK_ICON[c.level]} ${escapeHtml(c.text)}`;

function healthBody(d) {
  const checks = healthChecks(d);
  const failing = checks.filter((c) => c.level !== 'good');
  const passing = checks.filter((c) => c.level === 'good');
  const lines = ['<b>Health</b>'];
  if (failing.length === 0) {
    lines.push(`🟢 All ${plural(checks.length, 'check')} passing`);
    lines.push(`<blockquote expandable>${passing.map(checkLine).join('\n')}</blockquote>`);
  } else {
    const dot = failing.some((c) => c.level === 'critical') ? '🔴' : '🟠';
    const verb = failing.length === 1 ? 'needs' : 'need';
    lines.push(`${dot} ${plural(failing.length, 'check')} ${verb} attention`);
    lines.push(...failing.map(checkLine));
    if (passing.length > 0) {
      lines.push(
        `<blockquote expandable><b>All ${passing.length} other${passing.length === 1 ? '' : 's'} passing</b>\n` +
          `${passing.map(checkLine).join('\n')}</blockquote>`
      );
    }
  }
  const bps = (v) => `${fmt(v / 100, v % 100 ? 2 : 0)}%`;
  lines.push(
    rows([
      ['Inflation commission', orMissing(d.inflationCommissionBps, bps)],
      ['Block revenue commission', orMissing(d.blockRevenueCommissionBps, bps)],
      ['MEV commission', orMissing(d.mevCommissionBps, bps)],
    ])
  );
  const notes = [];
  if (known(d.vat)) {
    notes.push(`VAT: ${sol(d.vat, 2)} per epoch, from the vote account.`);
  }
  if (!d.stakewiz) {
    notes.push('Stakewiz checks unavailable.');
  }
  lines.push(`<i>${notes.join(' ')}</i>`);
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
  const parts = [`<b>Stake change at epoch ${d.epoch + 1}</b>`];
  const { activating, deactivating } = d;
  if (activating.groups.length === 0 && deactivating.groups.length === 0) {
    parts.push('Nothing activating or deactivating');
  } else {
    parts.push(
      `${fmtSigned(activating.total)} activating · ${fmtSigned(-deactivating.total)} deactivating`
    );
  }
  if (activating.groups.length > 0) {
    parts.push('<b>Activating</b>', stakeGroupLines(activating.groups, 1));
  }
  if (deactivating.groups.length > 0) {
    parts.push('<b>Deactivating</b>', stakeGroupLines(deactivating.groups, -1));
  }
  parts.push(
    '',
    rows([
      known(d.activatedStake) && ['Activated stake', `${fmt(d.activatedStake, 0)} SOL`],
      ['Delegators', fmt(d.delegators, 0)],
      ['Stake accounts', fmt(d.accounts, 0)],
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
  const covers =
    d.vatEpochs < 1
      ? "Vote account can't pay the next VAT"
      : `Vote account covers <b>${plural(d.vatEpochs, 'VAT')}</b>`;
  const collector = d.collector
    ? `Fee collector ${addressLink(d.collector, shortAddress(d.collector))} receives block rewards. `
    : '';
  return [
    '<b>Balances</b>',
    covers,
    '',
    rows([
      ['Vote account', sol(d.voteWithdrawable, 3)],
      d.collector && ['Fee collector', sol(d.collectorBalance, 3)],
      ['Identity', sol(d.identityBalance, 3)],
    ]),
    `<i>${collector}Rent excluded.</i>`,
  ].join('\n');
}

function rankBody(d) {
  return [
    '<b>Ranking</b> (Stakewiz)',
    `Rank <b>${orMissing(d.rank, (v) => `#${v}`)}</b>`,
    '',
    rows([
      ['Wiz score', orMissing(d.wizScore, (v) => `${fmt(v, 1)} · limit ${MIN_WIZ_SCORE}`)],
      ['Vote success', orMissing(d.voteSuccess, (v) => `${fmt(v, 2)}%`)],
      ['Skip rate', orMissing(d.skipRate, (v) => `${Number(v).toFixed(2)}%`)],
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
  fmtDuration,
  healthChecks,
  renderView,
  renderLoading,
  renderError,
  menuKeyboard,
};
