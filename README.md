# Discord Meet Monitor (NestJS)

A NestJS + Discord.js application that joins Discord voice channels ("Discord meets"), tracks every participant's **entry**, **exit**, **re-entries**, and **exact duration**, and automatically generates a comprehensive **end-of-meet report** posted directly in Discord (Embed + `.md` & `.csv` attachments), saved to disk, and exposed via REST API.

## Features

- **Joins Discord Voice & Stage Channels**: Uses `@discordjs/voice` (`selfDeaf: true`, `selfMute: true`) to enter any Discord voice channel.
- **Accurate Enter / Exit / Re-entry Logging**:
  - Logs users who are **already in the voice channel** when the meet starts (`PRESENT_AT_START`).
  - Logs every **entry** (`ENTER`) and **exit** (`EXIT`) with exact UTC timestamps, including channel moves (`MOVED_CHANNEL`) and disconnects (`LEFT_CHANNEL`).
  - Supports **multiple sessions per user** (if someone leaves and re-joins 2, 3, or more times, every interval is logged and summed into their total time).
  - Closes open sessions cleanly when the meet ends (`MEET_ENDED`), if the bot is disconnected (`BOT_DISCONNECTED`), or on app shutdown (`SHUTDOWN`).
- **End-of-Meet Reports**:
  - Posted automatically to Discord as a summary **Embed** with downloadable **Markdown (`.md`)** and **CSV (`.csv`)** attachments.
  - Saved locally in `./reports/<meetingId>.md` and `./reports/<meetingId>.json`.
  - Persisted in SQLite (`./data/meetings.db`) using Node's built-in `node:sqlite`.
- **Slash Commands & REST API**: Control meets from Discord (`/meet ...`) or HTTP endpoints.

## Setup

### 1. Create a Discord Bot

1. Go to the [Discord Developer Portal](https://discord.com/developers/applications) and create a new application.
2. Open **Bot** -> click **Reset Token** and copy your bot token.
3. Open **OAuth2 -> URL Generator**:
   - Scopes: `bot`, `applications.commands`
   - Bot Permissions:
     - `View Channels`
     - `Send Messages`
     - `Embed Links`
     - `Attach Files`
     - `Connect`
   - Open the generated URL to invite the bot to your Discord server.

### 2. Configure Environment

```bash
cp .env.example .env
```

Edit `.env` and fill in `DISCORD_TOKEN` and `DISCORD_CLIENT_ID` (and optionally `DISCORD_GUILD_ID` for instant guild slash command registration).

### 3. Install & Run

```bash
npm install
npm run start:dev
```

For production:

```bash
npm run build
npm run start:prod
```

## Discord Slash Commands

- `/meet start [channel] [report_channel]` — Bot joins the specified voice channel (or your current voice channel) and begins logging attendance.
- `/meet end` — Bot leaves the voice channel, closes all active sessions, and posts the attendance report.
- `/meet status` — Shows live attendance and durations for the currently active meet.
- `/meet report [meeting_id]` — Posts the report for a specific meeting (or the latest meeting in the server).
- `/meet history` — Lists the last 10 recorded meetings in the server.

## REST API Endpoints

- `GET /bot/status` — Bot connection status.
- `POST /bot/meetings/join` — Body: `{ "voiceChannelId": "...", "reportChannelId": "..." }`
- `POST /bot/meetings/guild/:guildId/end` — Ends active meeting in a guild and posts the Discord report.
- `GET /meetings` — Lists recorded meetings (`?limit=20&guildId=...`).
- `GET /meetings/active` — Lists currently active meetings.
- `GET /meetings/:id` — Gets meeting metadata.
- `GET /meetings/:id/report` — Full JSON report (summary, per-user sessions, chronological timeline).
- `GET /meetings/:id/report/markdown` — Full Markdown report.
- `GET /meetings/:id/report/csv` — Full CSV report.

## Tests

```bash
npm test
npm run build
```
