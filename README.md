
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

## Running the Bot

Once you have installed the dependencies and configured the environment variables, you can start the bot by running:

```bash
node bot.js
```

The bot will now be up and running, performing its designated tasks.

## Usage

Once this script is running you can add your bot to your Telegram chat then calling `/start` will make it print its commands.

## Contributing

If you'd like to contribute to this project, feel free to fork the repository and submit a pull request with your changes. Any contributions are welcome!

## Issues

If you encounter any issues with the bot, please open an issue on the GitHub repository. Be sure to provide detailed information about the problem you're experiencing.
