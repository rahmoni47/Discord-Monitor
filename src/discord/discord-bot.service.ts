import { Injectable, Logger, OnModuleDestroy, OnModuleInit } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import {
  ChannelType,
  ChatInputCommandInteraction,
  Client,
  EmbedBuilder,
  Events,
  GatewayIntentBits,
  GuildMember,
  REST,
  Routes,
} from 'discord.js';
import { formatTimestamp } from '../meeting/duration.util';
import { MeetingTrackerService } from '../meeting/meeting-tracker.service';
import { buildSlashCommands } from './slash-commands';
import { MonitoredVoiceChannel, VoiceMonitorService } from './voice-monitor.service';

@Injectable()
export class DiscordBotService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(DiscordBotService.name);
  private client: Client | null = null;
  private ready = false;

  constructor(
    private readonly configService: ConfigService,
    private readonly voiceMonitor: VoiceMonitorService,
    private readonly tracker: MeetingTrackerService,
  ) {}

  async onModuleInit(): Promise<void> {
    const token = this.configService.get<string>('DISCORD_TOKEN');
    if (!token) {
      this.logger.warn(
        'DISCORD_TOKEN is not configured. Discord bot will not connect until DISCORD_TOKEN is set.',
      );
      return;
    }

    this.client = new Client({
      intents: [GatewayIntentBits.Guilds, GatewayIntentBits.GuildVoiceStates],
    });

    this.voiceMonitor.setClient(this.client);
    this.registerEventHandlers(this.client);

    try {
      await this.client.login(token);
    } catch (error) {
      this.logger.error('Failed to login Discord client', error);
    }
  }

  async onModuleDestroy(): Promise<void> {
    if (this.client) {
      this.ready = false;
      await this.client.destroy();
      this.client = null;
    }
  }

  isReady(): boolean {
    return this.ready && this.client !== null;
  }

  getBotInfo(): {
    connected: boolean;
    tag: string | null;
    id: string | null;
    guilds: number;
  } {
    return {
      connected: this.isReady(),
      tag: this.client?.user?.tag ?? null,
      id: this.client?.user?.id ?? null,
      guilds: this.client?.guilds.cache.size ?? 0,
    };
  }

  async joinChannelById(params: {
    voiceChannelId: string;
    reportChannelId?: string | null;
  }) {
    if (!this.client || !this.ready) {
      throw new Error('Discord bot is not connected yet.');
    }

    const channel = await this.client.channels.fetch(params.voiceChannelId);
    if (
      !channel ||
      (channel.type !== ChannelType.GuildVoice &&
        channel.type !== ChannelType.GuildStageVoice)
    ) {
      throw new Error(`Channel ${params.voiceChannelId} is not a valid voice channel.`);
    }

    return this.voiceMonitor.joinAndStartMeeting({
      voiceChannel: channel as MonitoredVoiceChannel,
      reportChannelId: params.reportChannelId ?? null,
    });
  }

  async endMeetingInGuild(guildId: string, reason = 'API') {
    return this.voiceMonitor.endMeetingAndPublish(guildId, reason);
  }

  private registerEventHandlers(client: Client): void {
    client.once(Events.ClientReady, async (readyClient) => {
      this.ready = true;
      this.logger.log(`Discord bot logged in as ${readyClient.user.tag}`);
      await this.registerSlashCommands(readyClient.user.id);
    });

    client.on(Events.VoiceStateUpdate, (oldState, newState) => {
      void this.voiceMonitor
        .handleVoiceStateUpdate(oldState, newState, client.user?.id)
        .catch((err) => this.logger.error('Error handling voiceStateUpdate', err));
    });

    client.on(Events.InteractionCreate, (interaction) => {
      if (!interaction.isChatInputCommand()) return;
      if (interaction.commandName !== 'meet') return;
      void this.handleMeetCommand(interaction).catch((err) => {
        this.logger.error('Unhandled error in /meet command', err);
      });
    });

    client.on(Events.Error, (error) => {
      this.logger.error('Discord client error', error);
    });
  }

  private async registerSlashCommands(applicationId: string): Promise<void> {
    const token = this.configService.get<string>('DISCORD_TOKEN');
    if (!token) return;

    const clientId =
      this.configService.get<string>('DISCORD_CLIENT_ID') || applicationId;
    const guildId = this.configService.get<string>('DISCORD_GUILD_ID');

    const rest = new REST({ version: '10' }).setToken(token);
    const commands = buildSlashCommands();

    try {
      if (guildId) {
        await rest.put(Routes.applicationGuildCommands(clientId, guildId), {
          body: commands,
        });
        this.logger.log(`Registered /meet slash commands for guild ${guildId}`);
      } else {
        await rest.put(Routes.applicationCommands(clientId), {
          body: commands,
        });
        this.logger.log('Registered /meet slash commands globally');
      }
    } catch (error) {
      this.logger.error('Failed to register slash commands', error);
    }
  }

  private async handleMeetCommand(
    interaction: ChatInputCommandInteraction,
  ): Promise<void> {
    if (!interaction.guildId || !interaction.guild) {
      await interaction.reply({
        content: 'This command can only be used inside a Discord server.',
        ephemeral: true,
      });
      return;
    }

    const subcommand = interaction.options.getSubcommand();

    switch (subcommand) {
      case 'start':
        await this.handleStartSubcommand(interaction);
        break;
      case 'end':
        await this.handleEndSubcommand(interaction);
        break;
      case 'status':
        await this.handleStatusSubcommand(interaction);
        break;
      case 'report':
        await this.handleReportSubcommand(interaction);
        break;
      case 'history':
        await this.handleHistorySubcommand(interaction);
        break;
      default:
        await interaction.reply({ content: 'Unknown subcommand.', ephemeral: true });
    }
  }

  private async handleStartSubcommand(
    interaction: ChatInputCommandInteraction,
  ): Promise<void> {
    await interaction.deferReply();

    const selectedChannel = interaction.options.getChannel('channel');
    const reportChannel = interaction.options.getChannel('report_channel');

    let targetVoiceChannel: MonitoredVoiceChannel | null = null;

    if (
      selectedChannel &&
      (selectedChannel.type === ChannelType.GuildVoice ||
        selectedChannel.type === ChannelType.GuildStageVoice)
    ) {
      targetVoiceChannel = selectedChannel as MonitoredVoiceChannel;
    } else {
      const member = interaction.member as GuildMember | null;
      const memberVoice = member?.voice?.channel;
      if (
        memberVoice &&
        (memberVoice.type === ChannelType.GuildVoice ||
          memberVoice.type === ChannelType.GuildStageVoice)
      ) {
        targetVoiceChannel = memberVoice;
      }
    }

    if (!targetVoiceChannel) {
      await interaction.editReply(
        'Please specify a voice channel or join a voice channel before running `/meet start`.',
      );
      return;
    }

    try {
      const reportChannelId = reportChannel?.id ?? interaction.channelId;
      const meeting = await this.voiceMonitor.joinAndStartMeeting({
        voiceChannel: targetVoiceChannel,
        reportChannelId,
        startedByUserId: interaction.user.id,
        startedByUsername: interaction.user.username,
      });

      const report = this.tracker.getReport(meeting.id);
      const presentCount = report?.uniqueParticipants ?? 0;

      const embed = new EmbedBuilder()
        .setTitle(`🎙️ Meet Monitoring Started — #${meeting.voiceChannelName}`)
        .setColor(0x57f287)
        .setDescription(
          `I have joined **#${meeting.voiceChannelName}** and started logging all user entries, exits, and durations.`,
        )
        .addFields(
          { name: 'Meeting ID', value: `\`${meeting.id}\``, inline: true },
          { name: 'Users Currently In Call', value: `${presentCount}`, inline: true },
          {
            name: 'Report Channel',
            value: reportChannelId ? `<#${reportChannelId}>` : 'Default',
            inline: true,
          },
        )
        .setFooter({ text: 'Run /meet end when the meet finishes to generate the full report.' })
        .setTimestamp(new Date(meeting.startedAt));

      await interaction.editReply({ embeds: [embed] });
    } catch (error) {
      await interaction.editReply(`Could not start meet: ${(error as Error).message}`);
    }
  }

  private async handleEndSubcommand(
    interaction: ChatInputCommandInteraction,
  ): Promise<void> {
    await interaction.deferReply();

    try {
      const active = this.tracker.getActiveMeetingByGuild(interaction.guildId!);
      if (!active) {
        await interaction.editReply('There is no active meeting in this server.');
        return;
      }

      // If the report channel matches the interaction channel, reply directly with the report
      // to avoid sending duplicate messages in the same channel.
      const reportChannelId = active.reportChannelId;
      const sameChannel = reportChannelId === interaction.channelId;

      const result = await this.voiceMonitor.endMeetingAndPublish(
        interaction.guildId!,
        'COMMAND',
        sameChannel ? null : reportChannelId,
      );

      if (sameChannel || !reportChannelId) {
        const payload = this.voiceMonitor.buildDiscordReportPayload(result.report);
        await interaction.editReply(payload);
      } else {
        await interaction.editReply(
          `Meeting \`${result.meeting.id}\` ended! The attendance report has been posted in <#${reportChannelId}>.`,
        );
      }
    } catch (error) {
      await interaction.editReply(`Could not end meet: ${(error as Error).message}`);
    }
  }

  private async handleStatusSubcommand(
    interaction: ChatInputCommandInteraction,
  ): Promise<void> {
    const active = this.tracker.getActiveMeetingByGuild(interaction.guildId!);
    if (!active) {
      await interaction.reply({
        content: 'There is no active meeting in this server right now.',
        ephemeral: true,
      });
      return;
    }

    const report = this.tracker.getReport(active.id);
    if (!report) {
      await interaction.reply({
        content: 'Could not compute live status for the active meeting.',
        ephemeral: true,
      });
      return;
    }

    const embed = this.voiceMonitor.buildReportEmbed(report);
    await interaction.reply({ embeds: [embed] });
  }

  private async handleReportSubcommand(
    interaction: ChatInputCommandInteraction,
  ): Promise<void> {
    await interaction.deferReply();

    let meetingId = interaction.options.getString('meeting_id');
    if (!meetingId) {
      const recent = this.tracker.listMeetings(1, interaction.guildId!);
      if (recent.length === 0) {
        await interaction.editReply('No meetings have been recorded in this server yet.');
        return;
      }
      meetingId = recent[0].id;
    }

    const report = this.tracker.getReport(meetingId);
    if (!report || report.meeting.guildId !== interaction.guildId) {
      await interaction.editReply(`Meeting \`${meetingId}\` was not found in this server.`);
      return;
    }

    const payload = this.voiceMonitor.buildDiscordReportPayload(report);
    await interaction.editReply(payload);
  }

  private async handleHistorySubcommand(
    interaction: ChatInputCommandInteraction,
  ): Promise<void> {
    const meetings = this.tracker.listMeetings(10, interaction.guildId!);
    if (meetings.length === 0) {
      await interaction.reply({
        content: 'No meetings have been recorded in this server yet.',
        ephemeral: true,
      });
      return;
    }

    const lines = meetings.map((m) => {
      const report = this.tracker.getReport(m.id);
      const duration = report?.totalDurationFormatted ?? '-';
      const participants = report?.uniqueParticipants ?? 0;
      const badge = m.status === 'ACTIVE' ? '🟢 ACTIVE' : '✅ ENDED';
      return `• \`${m.id}\` | ${badge} | **#${m.voiceChannelName}** | ${duration} | ${participants} users | ${formatTimestamp(m.startedAt)}`;
    });

    const embed = new EmbedBuilder()
      .setTitle('🗂️ Recent Recorded Meets')
      .setColor(0x5865f2)
      .setDescription(lines.join('\n'))
      .setFooter({ text: 'Use /meet report meeting_id:<id> to view a full report' });

    await interaction.reply({ embeds: [embed] });
  }
}
