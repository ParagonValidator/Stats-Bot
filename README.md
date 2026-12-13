
# Validator Stats Bot

This JavaScript bot is designed to have some stats and infos for your validator. Follow the steps below to get started:

## Installation

First, ensure you have Node.js 18 or newer installed on your machine. You can download it [here](https://nodejs.org/).

Next, clone this repository to your local machine:

```bash
git clone https://github.com/ParagonValidator/Stats-Bot.git
```

Navigate to the project directory:

```bash
cd Stats-Bot
```

Install the necessary dependencies using either npm or yarn:

```bash
npm install
```
or
```bash
yarn
```

## Configuration

Before running the bot, you need to set up your environment variables. Copy the `.env.example` file and rename it to `.env`. Fill in the required values for the environment variables listed in the file.  
The telegram token can be generated using [BotFather](https://core.telegram.org/bots/tutorial#introduction)

`ALLOWED_CHAT_IDS` is a comma-separated list of the chat IDs allowed to use the bot (`*` allows every chat). When it is empty the bot answers no chat: send `/start` and the bot replies with the chat ID to add.

`STAKE_LABELS` (optional) names the stake authorities you know, shown in the stake view: `address=Name,address2=Other name`. An address matches a stake account's staker or withdrawer. The major stake pools (JitoSOL, Marinade, JupSOL, BNSOL, dzSOL and others, each derived from its pool account) and a few documented stakers (Solana Foundation, Marinade Native) are named without it.

`KEEP_MESSAGES=true` keeps old dashboards in the chat (without their buttons) and turns off the reset to the menu after 5 minutes.

## Running the Bot

Once you have installed the dependencies and configured the environment variables, you can start the bot by running:

```bash
node bot.js
```

The bot will now be up and running, performing its designated tasks.

## Usage

Once this script is running, add the bot to your Telegram chat and send `/start`. The bot posts a dashboard: one message whose buttons switch it between views in place.

| Command | View |
| --- | --- |
| `/start` | Menu: epoch progress, voting status, next leader slot |
| `/epoch` | Epoch progress and end time, skip rate and voting efficiency (vx.tools) against the cluster |
| `/rewards` | Income this epoch and projected: block rewards, MEV and inflation shares, minus the VAT; best and skipped slots |
| `/health` | Voting or delinquent, vote lag, inflation, block revenue and MEV commissions, version, vote account funds against the VAT |
| `/stake` | Stake activating and deactivating next epoch, by source |
| `/balances` | Identity, vote account (epochs of VAT it covers) and block revenue collector balances |
| `/rank` | Stakewiz ranking |

Each command posts a new dashboard at the bottom of the chat and removes the previous one. In a group everyone shares the same dashboard; its footer shows who asked for the current view. After 5 minutes without a tap it goes back to the menu.

## Contributing

If you'd like to contribute to this project, feel free to fork the repository and submit a pull request with your changes. Any contributions are welcome!

## Issues

If you encounter any issues with the bot, please open an issue on the GitHub repository. Be sure to provide detailed information about the problem you're experiencing.
