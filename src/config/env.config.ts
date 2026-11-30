export interface AppConfig {
  port: number;
  discordToken: string;
  discordClientId: string;
  discordGuildId?: string;
  defaultReportChannelId?: string;
  databasePath: string;
  reportsDir: string;
  ignoreBots: boolean;
  autoEndEmptyGraceSeconds: number;
}

export function loadConfig(): AppConfig {
  return {
    port: parseInt(process.env.PORT ?? '3000', 10),
    discordToken: process.env.DISCORD_TOKEN ?? '',
    discordClientId: process.env.DISCORD_CLIENT_ID ?? '',
    discordGuildId: process.env.DISCORD_GUILD_ID || undefined,
    defaultReportChannelId: process.env.REPORT_CHANNEL_ID || undefined,
    databasePath: process.env.DATABASE_PATH ?? './data/meetings.db',
    reportsDir: process.env.REPORTS_DIR ?? './reports',
    ignoreBots: (process.env.IGNORE_BOTS ?? 'true').toLowerCase() !== 'false',
    autoEndEmptyGraceSeconds: parseInt(
      process.env.AUTO_END_EMPTY_GRACE_SECONDS ?? '0',
      10,
    ),
  };
}
