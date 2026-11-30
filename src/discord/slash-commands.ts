import { ChannelType, SlashCommandBuilder } from 'discord.js';

export function buildSlashCommands() {
  const meetCommand = new SlashCommandBuilder()
    .setName('meet')
    .setDescription('Monitor attendance in a Discord voice meeting')
    .addSubcommand((sub) =>
      sub
        .setName('start')
        .setDescription('Enter a voice channel and start logging user attendance')
        .addChannelOption((opt) =>
          opt
            .setName('channel')
            .setDescription('Voice channel to join (defaults to your current voice channel)')
            .addChannelTypes(ChannelType.GuildVoice, ChannelType.GuildStageVoice)
            .setRequired(false),
        )
        .addChannelOption((opt) =>
          opt
            .setName('report_channel')
            .setDescription('Text channel to post the end-of-meet report')
            .addChannelTypes(
              ChannelType.GuildText,
              ChannelType.GuildAnnouncement,
              ChannelType.PublicThread,
              ChannelType.PrivateThread,
            )
            .setRequired(false),
        ),
    )
    .addSubcommand((sub) =>
      sub
        .setName('end')
        .setDescription('Leave the active voice meeting and generate the attendance report'),
    )
    .addSubcommand((sub) =>
      sub
        .setName('status')
        .setDescription('Show live attendance status for the current meeting'),
    )
    .addSubcommand((sub) =>
      sub
        .setName('report')
        .setDescription('Display the attendance report for a meeting')
        .addStringOption((opt) =>
          opt
            .setName('meeting_id')
            .setDescription('Meeting ID (defaults to latest meeting in this server)')
            .setRequired(false),
        ),
    )
    .addSubcommand((sub) =>
      sub
        .setName('history')
        .setDescription('List recent recorded meetings in this server'),
    );

  return [meetCommand.toJSON()];
}
