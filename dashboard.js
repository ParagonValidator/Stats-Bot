// One live dashboard message per chat. Commands post a new one at the bottom (the previous one
// is removed); buttons edit the message in place. Everything Telegram-facing goes through the
// injected bot, so this is tested with a fake one (test/dashboard.test.js).

const { VIEWS, LEGACY_CALLBACKS } = require('./format');

const COMMAND_VIEWS = {
  start: 'menu',
  menu: 'menu',
  epoch: 'epoch',
  rewards: 'rewards',
  health: 'health',
  stake: 'stake',
  balances: 'balances',
  rank: 'rank',
  ranking: 'rank',
};

const SEND_OPTIONS = { parse_mode: 'HTML', link_preview_options: { is_disabled: true } };
// Shown if a renderer itself fails, so a dashboard never stays stuck
const FALLBACK_MESSAGE = {
  text: '⚠️ Something went wrong, try again.',
  reply_markup: { inline_keyboard: [[{ text: '⬅️ Menu', callback_data: 'v:menu' }]] },
};

// Own keys only: "constructor" or "__proto__" must not resolve to Object.prototype members
const own = (table, key) => (Object.prototype.hasOwnProperty.call(table, key) ? table[key] : null);

// "/rewards" or "/rewards@ThisBot" -> 'rewards'; another bot's command or plain text -> null
function parseCommand(text, botUsername) {
  const match = /^\/([a-z_]+)(?:@(\w+))?(?:\s|$)/i.exec(text || '');
  if (!match) {
    return null;
  }
  if (match[2] && botUsername && match[2].toLowerCase() !== botUsername.toLowerCase()) {
    return null;
  }
  return own(COMMAND_VIEWS, match[1].toLowerCase());
}

// 'v:rewards' -> 'rewards'; buttons of the previous bot version are still understood
function parseCallback(data) {
  if (typeof data !== 'string') {
    return null;
  }
  if (data.startsWith('v:')) {
    const view = data.slice(2);
    return own(VIEWS, view) ? view : null;
  }
  return own(LEGACY_CALLBACKS, data);
}

const isNotModified = (e) => /message is not modified/i.test(e?.message || '');
const retryAfterSeconds = (e) => e?.response?.body?.parameters?.retry_after;
const stripTags = (html) =>
  html
    .replace(/<[^>]*>/g, '')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&amp;/g, '&');

function createDashboard({
  bot,
  load, // (view) -> Promise<data>
  render, // { view(view, data, meta), loading(view), error(view, meta) }
  keepMessages = false,
  idleMs = 5 * 60_000,
  cooldownMs = 5_000,
  loadingDelayMs = 500,
  timeoutMs = 90_000,
  menuTimeoutMs = 8_000,
  now = Date.now,
  log = console.log,
}) {
  const chats = new Map();
  const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

  function chatState(chatId) {
    if (!chats.has(chatId)) {
      chats.set(chatId, { current: null, lock: Promise.resolve(), messages: new Map() });
    }
    return chats.get(chatId);
  }

  const newMessageState = () => ({
    gen: 0,
    busy: null,
    lastLoad: null,
    idleTimer: null,
    edits: Promise.resolve(),
    retired: false,
  });

  function tracked(chat, messageId) {
    if (!chat.messages.has(messageId)) {
      chat.messages.set(messageId, newMessageState());
    }
    return chat.messages.get(messageId);
  }

  // Edits of one message run one after another, so a slow "Fetching…" edit can never land
  // after the result. A cosmetic edit is dropped on any error; the result edit waits out a rate
  // limit, and if Telegram rejects its HTML it is sent again as plain text. Resolves to true
  // when the message shows the text.
  function edit(m, chatId, messageId, { text, reply_markup }, { important = false } = {}) {
    const run = m.edits.then(async () => {
      let html = true;
      for (let attempt = 0; attempt < 3; attempt++) {
        try {
          await bot.editMessageText(html ? text : stripTags(text), {
            chat_id: chatId,
            message_id: messageId,
            reply_markup,
            ...(html ? SEND_OPTIONS : { link_preview_options: SEND_OPTIONS.link_preview_options }),
          });
          return true;
        } catch (e) {
          if (isNotModified(e)) {
            return true;
          }
          const wait = retryAfterSeconds(e);
          if (important && typeof wait === 'number' && wait <= 30) {
            await sleep(wait * 1000 + 500);
            continue;
          }
          if (important && html && typeof wait !== 'number') {
            log(`Edit of message ${messageId} failed (${e?.message}), sending it as plain text`);
            html = false;
            continue;
          }
          log(`Edit of message ${messageId} failed: ${e?.message}`);
          return false;
        }
      }
      return false;
    });
    m.edits = run.catch(() => false);
    return run;
  }

  function stripButtons(m, chatId, messageId) {
    m.edits = m.edits.then(() =>
      bot
        .editMessageReplyMarkup({ inline_keyboard: [] }, { chat_id: chatId, message_id: messageId })
        .catch((e) => log(`Couldn't remove the buttons of message ${messageId}: ${e?.message}`))
    );
    return m.edits;
  }

  // Removes a dashboard; a message too old to delete (48h) just loses its buttons
  function retire(chatId, messageId) {
    const chat = chatState(chatId);
    const m = chat.messages.get(messageId) || newMessageState();
    m.retired = true;
    clearTimeout(m.idleTimer);
    chat.messages.delete(messageId);
    if (keepMessages) {
      return stripButtons(m, chatId, messageId);
    }
    return bot.deleteMessage(chatId, messageId).catch(() => stripButtons(m, chatId, messageId));
  }

  function armIdleReset(chat, m, chatId, messageId) {
    clearTimeout(m.idleTimer);
    if (m.retired) {
      return;
    }
    m.idleTimer = setTimeout(() => {
      if (!m.retired && chat.current === messageId && !m.busy) {
        runLoad(chat, m, chatId, messageId, 'menu', null, { showLoading: false }).catch((e) =>
          log(`Idle reset failed: ${e?.message}`)
        );
      }
    }, idleMs);
    m.idleTimer.unref?.(); // never keeps the process alive on its own
  }

  function safeRender(fn) {
    try {
      return fn();
    } catch (e) {
      log(`Rendering failed: ${e?.stack || e?.message}`);
      return FALLBACK_MESSAGE;
    }
  }

  async function runLoad(chat, m, chatId, messageId, view, who, { showLoading }) {
    const gen = ++m.gen;
    m.busy = { view, who };
    clearTimeout(m.idleTimer);
    const live = () => m.gen === gen && !m.retired;
    const meta = () => ({ who, date: new Date(now()) });

    const loadingTimer = showLoading
      ? setTimeout(() => {
          if (live() && m.busy) {
            edit(m, chatId, messageId, render.loading(view));
          }
        }, loadingDelayMs)
      : null;
    let watchdog = null;
    const timeout = new Promise((_, reject) => {
      watchdog = setTimeout(
        () => reject(new Error(`${view} timed out`)),
        view === 'menu' ? menuTimeoutMs : timeoutMs
      );
    });

    try {
      let message;
      let ok = true;
      try {
        const data = await Promise.race([load(view), timeout]);
        message = safeRender(() => render.view(view, data, meta()));
      } catch (e) {
        ok = false;
        log(`Loading ${view} failed: ${e?.stack || e?.message}`);
        // The menu still works without its status lines
        message = safeRender(() =>
          view === 'menu' ? render.view('menu', null, meta()) : render.error(view, meta())
        );
      } finally {
        clearTimeout(loadingTimer);
        clearTimeout(watchdog);
      }

      if (m.gen !== gen) {
        return; // a newer load owns this message
      }
      if (m.retired) {
        // Replaced by a newer dashboard meanwhile: a kept one still gets its result, without buttons
        if (keepMessages) {
          await edit(m, chatId, messageId, { text: message.text }, { important: true });
        }
        return;
      }
      const shown = await edit(m, chatId, messageId, message, { important: true });
      m.lastLoad = ok && shown ? { view, at: now() } : null;
      if (!keepMessages && view !== 'menu') {
        armIdleReset(chat, m, chatId, messageId);
      }
    } finally {
      if (m.gen === gen) {
        m.busy = null;
      }
    }
  }

  // A command: post a new dashboard at the bottom, remove the previous one, then load the view.
  // sendOptions can carry message_thread_id, for a forum topic.
  async function command(chatId, view, who, sendOptions = {}) {
    const chat = chatState(chatId);
    const posted = chat.lock.then(async () => {
      let sent = null;
      for (let attempt = 0; attempt < 2 && !sent; attempt++) {
        try {
          sent = await bot.sendMessage(chatId, render.loading(view).text, {
            ...SEND_OPTIONS,
            ...sendOptions,
          });
        } catch (e) {
          const wait = retryAfterSeconds(e);
          if (attempt === 0 && typeof wait === 'number' && wait <= 30) {
            await sleep(wait * 1000 + 500);
            continue;
          }
          log(`Couldn't post a dashboard in chat ${chatId}: ${e?.message}`);
          return null;
        }
      }
      if (!sent) {
        return null;
      }
      const previous = chat.current;
      chat.current = sent.message_id;
      const m = tracked(chat, sent.message_id);
      if (previous !== null && previous !== sent.message_id) {
        retire(chatId, previous);
      }
      return { m, messageId: sent.message_id };
    });
    chat.lock = posted.catch(() => null);
    const result = await posted;
    if (result) {
      await runLoad(chat, result.m, chatId, result.messageId, view, who, { showLoading: false });
    }
  }

  // A button press. Returns the text of the callback answer ('' for none), decided at once.
  function tap({ chatId, messageId, data, who }) {
    const view = parseCallback(data);
    if (!view) {
      return 'This button is no longer supported, send /start.';
    }
    const chat = chatState(chatId);
    // Message ids only grow: after a restart the newest dashboard tapped becomes the live one
    if (chat.current === null || messageId > chat.current) {
      const previous = chat.current;
      chat.current = messageId;
      if (previous !== null) {
        retire(chatId, previous);
      }
    } else if (messageId < chat.current) {
      retire(chatId, messageId);
      return 'This dashboard is outdated: use the latest one below.';
    }
    const m = tracked(chat, messageId);
    if (m.busy) {
      const what = VIEWS[m.busy.view].toLowerCase();
      return m.busy.who ? `Loading ${what} for ${m.busy.who}…` : `Loading ${what}…`;
    }
    const sinceLast = m.lastLoad && m.lastLoad.view === view ? now() - m.lastLoad.at : Infinity;
    if (view !== 'menu' && sinceLast < cooldownMs) {
      return `Just updated, try again in ${Math.ceil((cooldownMs - sinceLast) / 1000)}s.`;
    }
    runLoad(chat, m, chatId, messageId, view, who, { showLoading: true }).catch((e) =>
      log(`Dashboard update failed: ${e?.message}`)
    );
    return '';
  }

  return { command, tap };
}

module.exports = { COMMAND_VIEWS, parseCommand, parseCallback, createDashboard };
