const test = require('node:test');
const assert = require('node:assert');
const { createDashboard, parseCommand, parseCallback } = require('../dashboard');

const wait = (ms) => new Promise((r) => setTimeout(r, ms));

// Records every Telegram call; edits can be slowed down or made to fail per call
function fakeBot({ editDelay = () => 0, editError = () => null, deleteError = null } = {}) {
  const calls = [];
  let nextId = 100;
  return {
    calls,
    edits: (id) => calls.filter((c) => c.type === 'edit' && c.messageId === id).map((c) => c.text),
    sendMessage: async (chatId, text) => {
      const id = nextId++;
      calls.push({ type: 'send', chatId, text, messageId: id });
      return { message_id: id };
    },
    editMessageText: async (text, opts) => {
      const n = calls.filter((c) => c.type === 'edit-attempt').length;
      calls.push({ type: 'edit-attempt' });
      await wait(editDelay(text));
      const err = editError(text, n);
      if (err) {
        throw err;
      }
      calls.push({
        type: 'edit',
        messageId: opts.message_id,
        text,
        keyboard: opts.reply_markup,
        parseMode: opts.parse_mode,
      });
    },
    deleteMessage: async (chatId, messageId) => {
      if (deleteError) {
        throw deleteError;
      }
      calls.push({ type: 'delete', messageId });
    },
    editMessageReplyMarkup: async (markup, opts) => {
      calls.push({ type: 'strip', messageId: opts.message_id });
    },
  };
}

const render = {
  view: (view, data, meta) => ({
    text: `${view}:${data === null ? 'no-status' : data}:${meta.who}`,
    reply_markup: { inline_keyboard: [[{ text: 'x', callback_data: `v:${view}` }]] },
  }),
  loading: (view) => ({ text: `loading ${view}` }),
  error: (view) => ({ text: `error ${view}`, reply_markup: { retry: view } }),
};

function setup(options = {}) {
  const bot = options.bot || fakeBot();
  const loadCalls = [];
  const dashboard = createDashboard({
    bot,
    load: async (view) => {
      loadCalls.push(view);
      const delay = options.loadDelay ? options.loadDelay(view) : 0;
      await wait(delay);
      if (options.loadFails && options.loadFails(view)) {
        throw new Error('rpc down');
      }
      return 'data';
    },
    render,
    keepMessages: options.keepMessages || false,
    idleMs: options.idleMs ?? 10_000,
    cooldownMs: options.cooldownMs ?? 10_000,
    loadingDelayMs: options.loadingDelayMs ?? 20,
    timeoutMs: options.timeoutMs ?? 1_000,
    log: () => {},
  });
  return { bot, dashboard, loadCalls };
}

test('parseCommand: views, @mentions of this bot only, unknown commands ignored', () => {
  assert.strictEqual(parseCommand('/start', 'StatsBot'), 'menu');
  assert.strictEqual(parseCommand('/rewards@statsbot', 'StatsBot'), 'rewards');
  assert.strictEqual(parseCommand('/rewards@OtherBot', 'StatsBot'), null);
  assert.strictEqual(parseCommand('/rank now', null), 'rank');
  assert.strictEqual(parseCommand('/ranking', null), 'rank');
  assert.strictEqual(parseCommand('/startx', null), null);
  assert.strictEqual(parseCommand('hello /start', null), null);
  assert.strictEqual(parseCommand(undefined, null), null);
});

test('parseCallback: new and legacy buttons, unknown data rejected', () => {
  assert.strictEqual(parseCallback('v:health'), 'health');
  assert.strictEqual(parseCallback('v:constructor'), null);
  assert.strictEqual(parseCallback('epochInfos'), 'epoch');
  assert.strictEqual(parseCallback('stakeChanges'), 'stake');
  assert.strictEqual(parseCallback('ranking'), 'rank');
  assert.strictEqual(parseCallback('balances'), 'balances');
  assert.strictEqual(parseCallback('rewards'), 'rewards');
  assert.strictEqual(parseCallback('nope'), null);
});

test('a command posts a new dashboard and removes the previous one', async () => {
  const { bot, dashboard } = setup();
  await dashboard.command(1, 'epoch', 'Alice');
  assert.deepStrictEqual(bot.calls[0], {
    type: 'send',
    chatId: 1,
    text: 'loading epoch',
    messageId: 100,
  });
  assert.deepStrictEqual(bot.edits(100), ['epoch:data:Alice']);

  await dashboard.command(1, 'rewards', 'Bob');
  await wait(5);
  assert.ok(bot.calls.some((c) => c.type === 'delete' && c.messageId === 100));
  assert.deepStrictEqual(bot.edits(101), ['rewards:data:Bob']);
});

test('two commands at once still leave a single dashboard', async () => {
  const { bot, dashboard } = setup();
  await Promise.all([dashboard.command(1, 'epoch', 'A'), dashboard.command(1, 'stake', 'B')]);
  await wait(5);
  const sent = bot.calls.filter((c) => c.type === 'send').map((c) => c.messageId);
  const deleted = bot.calls.filter((c) => c.type === 'delete').map((c) => c.messageId);
  assert.deepStrictEqual(sent, [100, 101]);
  assert.deepStrictEqual(deleted, [100]);
});

test('a previous dashboard that cannot be deleted loses its buttons instead', async () => {
  const bot = fakeBot({ deleteError: new Error("message can't be deleted") });
  const { dashboard } = setup({ bot });
  await dashboard.command(1, 'epoch', 'A');
  await dashboard.command(1, 'epoch', 'A');
  await wait(5);
  assert.ok(bot.calls.some((c) => c.type === 'strip' && c.messageId === 100));
});

test('KEEP_MESSAGES: the previous dashboard stays (buttons removed) and never resets', async () => {
  const { bot, dashboard } = setup({ keepMessages: true, idleMs: 30 });
  await dashboard.command(1, 'epoch', 'A');
  await dashboard.command(1, 'health', 'A');
  await wait(60);
  assert.ok(!bot.calls.some((c) => c.type === 'delete'));
  assert.ok(bot.calls.some((c) => c.type === 'strip' && c.messageId === 100));
  assert.deepStrictEqual(bot.edits(101), ['health:data:A']);
});

test('a tap edits the dashboard in place, showing "loading" only for a slow load', async () => {
  const { bot, dashboard } = setup({ loadDelay: (v) => (v === 'rewards' ? 60 : 0) });
  await dashboard.command(1, 'menu', 'A');

  assert.strictEqual(dashboard.tap({ chatId: 1, messageId: 100, data: 'v:epoch', who: 'B' }), '');
  await wait(40);
  assert.deepStrictEqual(bot.edits(100), ['menu:data:A', 'epoch:data:B']);

  dashboard.tap({ chatId: 1, messageId: 100, data: 'v:rewards', who: 'B' });
  await wait(120);
  assert.deepStrictEqual(bot.edits(100).slice(2), ['loading rewards', 'rewards:data:B']);
});

test('the result never lands before a slow "loading" edit', async () => {
  // The loading edit takes 80ms to go through, the load itself only 30ms
  const bot = fakeBot({ editDelay: (text) => (text.startsWith('loading') ? 80 : 0) });
  const { dashboard } = setup({ bot, loadDelay: () => 30, loadingDelayMs: 5 });
  await dashboard.command(1, 'menu', 'A');
  dashboard.tap({ chatId: 1, messageId: 100, data: 'v:epoch', who: 'B' });
  await wait(150);
  assert.deepStrictEqual(bot.edits(100).slice(-2), ['loading epoch', 'epoch:data:B']);
});

test('a tap during a load gets a toast naming who asked', async () => {
  const { dashboard } = setup({ loadDelay: () => 50 });
  dashboard.command(1, 'menu', 'A');
  await wait(60);
  dashboard.tap({ chatId: 1, messageId: 100, data: 'v:rewards', who: 'Bob' });
  assert.strictEqual(
    dashboard.tap({ chatId: 1, messageId: 100, data: 'v:epoch', who: 'Alice' }),
    'Loading rewards for Bob…'
  );
});

test('refreshing the same view within the cooldown gets a toast and no edit', async () => {
  const { bot, dashboard } = setup({ cooldownMs: 5_000 });
  await dashboard.command(1, 'epoch', 'A');
  const answer = dashboard.tap({ chatId: 1, messageId: 100, data: 'v:epoch', who: 'A' });
  assert.match(answer, /^Just updated, try again in \ds\.$/);
  await wait(10);
  assert.deepStrictEqual(bot.edits(100), ['epoch:data:A']);
  // Another view isn't held back by the cooldown
  assert.strictEqual(dashboard.tap({ chatId: 1, messageId: 100, data: 'v:stake', who: 'A' }), '');
});

test('a tap on an older dashboard removes it and points to the latest one', async () => {
  const { bot, dashboard } = setup();
  await dashboard.command(1, 'epoch', 'A');
  const answer = dashboard.tap({ chatId: 1, messageId: 42, data: 'rewards', who: 'A' });
  assert.match(answer, /outdated/);
  await wait(5);
  assert.ok(bot.calls.some((c) => c.type === 'delete' && c.messageId === 42));
});

test('after a restart the first dashboard tapped becomes the live one', async () => {
  const { bot, dashboard } = setup();
  assert.strictEqual(dashboard.tap({ chatId: 1, messageId: 7, data: 'epochInfos', who: 'A' }), '');
  await wait(10);
  assert.deepStrictEqual(bot.edits(7), ['epoch:data:A']);
});

test('a load still running when a newer dashboard is posted is dropped', async () => {
  const { bot, dashboard } = setup({ loadDelay: (v) => (v === 'rewards' ? 60 : 0) });
  dashboard.command(1, 'rewards', 'A');
  await wait(10);
  await dashboard.command(1, 'epoch', 'B');
  await wait(80);
  assert.deepStrictEqual(bot.edits(100), []);
  assert.deepStrictEqual(bot.edits(101), ['epoch:data:B']);
});

test('a failed or hung load shows the error view; the menu falls back to no status', async () => {
  const { bot, dashboard } = setup({
    timeoutMs: 30,
    loadDelay: (v) => (v === 'stake' ? 1_000 : 0),
    loadFails: (v) => v === 'menu' || v === 'health',
  });
  await dashboard.command(1, 'stake', 'A');
  assert.deepStrictEqual(bot.edits(100), ['error stake']);
  await dashboard.command(1, 'health', 'A');
  assert.deepStrictEqual(bot.edits(101), ['error health']);
  await dashboard.command(1, 'menu', 'A');
  assert.deepStrictEqual(bot.edits(102), ['menu:no-status:A']);
  // An error doesn't start the cooldown, so Retry works at once
  assert.strictEqual(dashboard.tap({ chatId: 1, messageId: 102, data: 'v:health', who: 'A' }), '');
});

test('"message is not modified" is ignored, a rate-limited result edit is retried once', async () => {
  const notModified = new Error('400 Bad Request: message is not modified');
  const tooMany = Object.assign(new Error('429 Too Many Requests'), {
    response: { body: { parameters: { retry_after: 0 } } },
  });
  const bot = fakeBot({
    editError: (text, n) => (n === 0 ? notModified : n === 1 ? tooMany : null),
  });
  const { dashboard } = setup({ bot, cooldownMs: 0 });
  await dashboard.command(1, 'epoch', 'A'); // edit attempt 0: not modified, nothing to retry
  assert.deepStrictEqual(bot.edits(100), []);
  dashboard.tap({ chatId: 1, messageId: 100, data: 'v:stake', who: 'A' });
  await wait(700); // attempt 1: 429 with retry_after 0 -> retried after 500ms
  assert.deepStrictEqual(bot.edits(100), ['stake:data:A']);
});

test('after the idle time the dashboard goes back to the menu', async () => {
  const { bot, dashboard } = setup({ idleMs: 40 });
  await dashboard.command(1, 'rewards', 'A');
  await wait(20);
  dashboard.tap({ chatId: 1, messageId: 100, data: 'v:epoch', who: 'B' }); // restarts the timer
  await wait(30);
  assert.deepStrictEqual(bot.edits(100), ['rewards:data:A', 'epoch:data:B']);
  await wait(40);
  assert.deepStrictEqual(bot.edits(100), ['rewards:data:A', 'epoch:data:B', 'menu:data:null']);
});

test('inherited property names are not views or commands', () => {
  for (const data of ['constructor', 'toString', '__proto__', 'v:__proto__', 'hasOwnProperty']) {
    assert.strictEqual(parseCallback(data), null, data);
  }
  assert.strictEqual(parseCommand('/constructor', null), null);
  assert.strictEqual(parseCommand('/__proto__', null), null);
});

test('a renderer that throws never leaves the dashboard stuck busy', async () => {
  const bot = fakeBot();
  const dashboard = createDashboard({
    bot,
    load: async (view) => {
      if (view === 'stake') {
        throw new Error('rpc down');
      }
      return 'data';
    },
    render: {
      ...render,
      error: () => {
        throw new Error('bug in the error view');
      },
    },
    loadingDelayMs: 20,
    log: () => {},
  });
  await dashboard.command(1, 'stake', 'A');
  assert.deepStrictEqual(bot.edits(100), ['⚠️ Something went wrong, try again.']);
  assert.strictEqual(dashboard.tap({ chatId: 1, messageId: 100, data: 'v:epoch', who: 'A' }), '');
  await wait(10);
  assert.deepStrictEqual(bot.edits(100).slice(-1), ['epoch:data:A']);
});

test('a result Telegram rejects as HTML is sent again as plain text, keeping the buttons', async () => {
  const parseError = new Error("400 Bad Request: can't parse entities");
  const bot = fakeBot({ editError: (text) => (text.includes('<b>') ? parseError : null) });
  const dashboard = createDashboard({
    bot,
    load: async () => 'data',
    render: {
      ...render,
      view: () => ({ text: '<b>Epoch</b> 1 &lt; 2', reply_markup: { keep: true } }),
    },
    log: () => {},
  });
  await dashboard.command(1, 'epoch', 'A');
  const shown = bot.calls.filter((c) => c.type === 'edit');
  assert.deepStrictEqual(
    shown.map((c) => [c.text, c.parseMode, c.keyboard]),
    [['Epoch 1 < 2', undefined, { keep: true }]]
  );
});

test('a failed result edit does not start the cooldown', async () => {
  const bot = fakeBot({ editError: () => new Error('500 Internal Server Error') });
  const { dashboard } = setup({ bot });
  await dashboard.command(1, 'epoch', 'A');
  assert.strictEqual(dashboard.tap({ chatId: 1, messageId: 100, data: 'v:epoch', who: 'A' }), '');
});

test('KEEP_MESSAGES: a dashboard replaced while loading still gets its result, without buttons', async () => {
  const { bot, dashboard } = setup({
    keepMessages: true,
    loadDelay: (v) => (v === 'balances' ? 50 : 0),
  });
  const first = dashboard.command(1, 'balances', 'A');
  await wait(10);
  await dashboard.command(1, 'menu', 'B');
  await first;
  await wait(10);
  const kept = bot.calls.filter((c) => c.type === 'edit' && c.messageId === 100);
  assert.deepStrictEqual(
    kept.map((c) => [c.text, c.keyboard]),
    [['balances:data:A', undefined]]
  );
  assert.ok(!bot.calls.some((c) => c.type === 'delete'));
});

test('KEEP_MESSAGES: a "loading" edit never lands on a dashboard already replaced', async () => {
  const { bot, dashboard } = setup({ keepMessages: true, loadingDelayMs: 30, loadDelay: () => 60 });
  await dashboard.command(1, 'menu', 'A');
  dashboard.tap({ chatId: 1, messageId: 100, data: 'v:epoch', who: 'A' });
  await wait(5);
  await dashboard.command(1, 'stake', 'B');
  await wait(100);
  assert.ok(!bot.edits(100).some((t) => t.startsWith('loading')));
});

test('after a restart, a newer dashboard wins over an older one', async () => {
  const { bot, dashboard } = setup();
  dashboard.tap({ chatId: 1, messageId: 7, data: 'v:epoch', who: 'A' });
  await wait(5);
  assert.strictEqual(dashboard.tap({ chatId: 1, messageId: 9, data: 'v:stake', who: 'A' }), '');
  await wait(5);
  assert.ok(bot.calls.some((c) => c.type === 'delete' && c.messageId === 7));
  assert.match(dashboard.tap({ chatId: 1, messageId: 8, data: 'v:stake', who: 'A' }), /outdated/);
});
