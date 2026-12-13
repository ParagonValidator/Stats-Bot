const { TelegramBot } = require('node-telegram-bot-api');
const { Connection } = require('@solana/web3.js');
require('dotenv').config();
const { parseAllowedChatIds, isAllowedChat, createRewardsTracker } = require('./lib');
const { createDataSource, parseStakeLabels } = require('./data');
const { createDashboard, parseCommand } = require('./dashboard');
const { renderView, renderLoading, renderError } = require('./format');

const COMMANDS = [
  { command: 'start', description: 'Open the dashboard' },
  { command: 'epoch', description: 'Epoch progress and performance' },
  { command: 'rewards', description: 'Income this epoch: blocks, MEV, inflation, VAT' },
  { command: 'health', description: 'Voting, commissions and VAT funding' },
  { command: 'stake', description: 'Stake changes by source' },
  { command: 'balances', description: 'Identity, vote account and collector' },
  { command: 'rank', description: 'Stakewiz ranking' },
];

// Shown in the dashboard footer; capped so a long name can't crowd the message
const firstName = (user) => (user?.first_name || user?.username || '').slice(0, 32) || null;

function start(env = process.env) {
  // No automatic retry on 429: the dashboard decides which edits are worth waiting for
  const bot = new TelegramBot(env.TELEGRAM_TOKEN, {
    polling: true,
    request: { maxRetriesOn429: 0 },
  });

  // Telegram calls return native promises: an unhandled failure would otherwise crash the process
  process.on('unhandledRejection', (e) => console.log(e));

  const allowedChats = parseAllowedChatIds(env.ALLOWED_CHAT_IDS);
  if (allowedChats === null) {
    console.log('Warning: ALLOWED_CHAT_IDS is "*", the bot answers every chat');
  } else if (allowedChats.size === 0) {
    console.log('Warning: ALLOWED_CHAT_IDS is not set, the bot answers no chat');
  }
  const checkChat = (chatId) => {
    if (isAllowedChat(allowedChats, chatId)) {
      return true;
    }
    console.log(`Ignored request from chat ${chatId} (not in ALLOWED_CHAT_IDS)`);
    return false;
  };

  const { labels, invalid } = parseStakeLabels(env.STAKE_LABELS);
  if (invalid.length > 0) {
    console.log(`Warning: ignored STAKE_LABELS entries: ${invalid.join(', ')}`);
  }

  const data = createDataSource({
    connection: new Connection(env.RPC_URL),
    rpcUrl: env.RPC_URL,
    votePubkey: env.VOTE_ADDRESS,
    identity: env.IDENTITY_ADDRESS,
    stakeLabels: labels,
    // At most 5 getBlock in flight, one batch at a time, results cached for the epoch
    rewardsTracker: createRewardsTracker({ concurrency: 5 }),
  });

  const name = env.VALIDATOR_NAME || 'Validator';
  const dashboard = createDashboard({
    bot,
    load: (view) => data[view](),
    render: {
      view: (view, viewData, meta) => renderView(view, viewData, { ...meta, name }),
      loading: renderLoading,
      error: renderError,
    },
    keepMessages: env.KEEP_MESSAGES === 'true',
  });

  // Commands show up in Telegram's "/" menu, only in the allowed chats
  const scopes =
    allowedChats === null
      ? [undefined]
      : [...allowedChats].map((id) => ({ type: 'chat', chat_id: id }));
  for (const scope of scopes) {
    bot
      .setMyCommands(COMMANDS, scope ? { scope } : {})
      .catch((e) =>
        console.log(`setMyCommands failed for ${scope?.chat_id ?? 'all'}: ${e.message}`)
      );
  }

  // To ignore "/start@OtherBot" in groups with several bots
  let username = null;
  bot
    .getMe()
    .then((me) => {
      username = me.username;
    })
    .catch((e) => console.log(`getMe failed: ${e.message}`));

  bot.on('message', (msg) => {
    const view = parseCommand(msg.text, username);
    if (!view) {
      return;
    }
    const chatId = msg.chat.id;
    if (!checkChat(chatId)) {
      if (view === 'menu') {
        // Costs no RPC call, and tells the owner which id to add
        bot
          .sendMessage(chatId, `Chat ${chatId} is not authorized: add it to ALLOWED_CHAT_IDS.`)
          .catch((e) => console.log(e.message));
      }
      return;
    }
    // In a forum group, post in the topic the command came from
    const sendOptions = msg.is_topic_message ? { message_thread_id: msg.message_thread_id } : {};
    dashboard.command(chatId, view, firstName(msg.from), sendOptions).catch((e) => console.log(e));
  });

  bot.on('callback_query', (query) => {
    const chatId = query.message?.chat?.id;
    let answer = '';
    if (chatId !== undefined && checkChat(chatId)) {
      answer = dashboard.tap({
        chatId,
        messageId: query.message.message_id,
        data: query.data,
        who: firstName(query.from),
      });
    }
    // A press older than the bot's restart can't be answered any more: still handled above
    bot
      .answerCallbackQuery(query.id, answer ? { text: answer } : {})
      .catch((e) => console.log(e.message));
  });

  return bot;
}

if (require.main === module) {
  start();
}

module.exports = { start, COMMANDS };
