import { Injectable, Logger, OnModuleDestroy } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import {
  VoiceConnection,
  VoiceConnectionStatus,
  entersState,
  getVoiceConnection,
  joinVoiceChannel,
} from '@discordjs/voice';
import {
  AttachmentBuilder,
  Client,
  EmbedBuilder,
  GuildMember,
  StageChannel,
  TextBasedChannel,
  VoiceChannel,
  VoiceState,
} from 'discord.js';
import { formatTimestamp } from '../meeting/duration.util';
import { EndMeetingResult, MeetingTrackerService } from '../meeting/meeting-tracker.service';
import { MeetingRecord, MeetingReport, ParticipantInfo } from '../meeting/meeting.types';
import { ReportGeneratorService } from '../meeting/report-generator.service';

export type MonitoredVoiceChannel = VoiceChannel | StageChannel;

@Injectable()
export class VoiceMonitorService implements OnModuleDestroy {
  private readonly logger = new Logger(VoiceMonitorService.name);
  private readonly endingGuilds = new Set<string>();
  private readonly emptyTimers = new Map<string, NodeJS.Timeout>();
  private discordClient: Client | null = null;

  constructor(
    private readonly tracker: MeetingTrackerService,
    private readonly reportGenerator: ReportGeneratorService,
    private readonly configService: ConfigService,
  ) {}

  setClient(client: Client): void {
    this.discordClient = client;
  }

  onModuleDestroy(): void {
    for (const timer of this.emptyTimers.values()) {
      clearTimeout(timer);
    }
    this.emptyTimers.clear();

    const activeMeetings = this.tracker.getAllActiveMeetings();
    for (const meeting of activeMeetings) {
      try {
        const conn = getVoiceConnection(meeting.guildId);
        conn?.destroy();
      } catch {
        // Ignore cleanup errors during shutdown
      }
      try {
        this.tracker.endMeeting(meeting.id, 'SHUTDOWN');
      } catch (error) {
        this.logger.error(`Failed to close meeting ${meeting.id} on shutdown`, error);
      }
    }
  }

  async joinAndStartMeeting(params: {
    voiceChannel: MonitoredVoiceChannel;
    reportChannelId?: string | null;
    startedByUserId?: string | null;
    startedByUsername?: string | null;
  }): Promise<MeetingRecord> {
    const { voiceChannel } = params;
    const guild = voiceChannel.guild;

    const existing = this.tracker.getActiveMeetingByGuild(guild.id);
    if (existing) {
      throw new Error(
        `A meeting (${existing.id}) is already active in #${existing.voiceChannelName}. End it first with /meet end.`,
      );
    }

    const existingConnection = getVoiceConnection(guild.id);
    if (existingConnection) {
      existingConnection.destroy();
    }

    const connection = joinVoiceChannel({
      channelId: voiceChannel.id,
      guildId: guild.id,
      adapterCreator: guild.voiceAdapterCreator,
      selfDeaf: true,
      selfMute: true,
    });

    try {
      await entersState(connection, VoiceConnectionStatus.Ready, 15_000);
    } catch (error) {
      connection.destroy();
      throw new Error(
        `Failed to connect to voice channel #${voiceChannel.name}: ${(error as Error).message}`,
      );
    }

    this.attachConnectionLifecycle(connection, guild.id);

    const ignoreBots = this.isIgnoreBotsEnabled();
    const initialParticipants: ParticipantInfo[] = [];

    for (const member of voiceChannel.members.values()) {
      if (member.user.id === guild.client.user?.id) continue;
      if (ignoreBots && member.user.bot) continue;
      initialParticipants.push(this.extractParticipant(member));
    }

    const fallbackReportChannelId =
      params.reportChannelId ??
      this.configService.get<string>('REPORT_CHANNEL_ID') ??
      voiceChannel.id;

    return this.tracker.startMeeting({
      guildId: guild.id,
      guildName: guild.name,
      voiceChannelId: voiceChannel.id,
      voiceChannelName: voiceChannel.name,
      reportChannelId: fallbackReportChannelId,
      startedByUserId: params.startedByUserId ?? null,
      startedByUsername: params.startedByUsername ?? null,
      initialParticipants,
    });
  }

  async handleVoiceStateUpdate(
    oldState: VoiceState,
    newState: VoiceState,
    botUserId?: string,
  ): Promise<void> {
    const guildId = newState.guild.id || oldState.guild.id;
    const activeMeeting = this.tracker.getActiveMeetingByGuild(guildId);
    if (!activeMeeting) {
      return;
    }

    const monitoredChannelId = activeMeeting.voiceChannelId;
    const userId = newState.id || oldState.id;

    if (botUserId && userId === botUserId) {
      if (
        oldState.channelId === monitoredChannelId &&
        newState.channelId !== monitoredChannelId
      ) {
        const reason = newState.channelId === null ? 'BOT_DISCONNECTED' : 'BOT_MOVED';
        this.logger.warn(
          `Bot left monitored channel #${activeMeeting.voiceChannelName} (${reason}). Ending meeting ${activeMeeting.id}.`,
        );
        await this.endMeetingAndPublish(guildId, reason);
      }
      return;
    }

    const member = newState.member ?? oldState.member;
    if (this.isIgnoreBotsEnabled() && member?.user?.bot) {
      return;
    }

    const wasInMonitored = oldState.channelId === monitoredChannelId;
    const isInMonitored = newState.channelId === monitoredChannelId;

    if (!wasInMonitored && isInMonitored) {
      this.clearEmptyTimer(guildId);
      const participant = await this.resolveParticipant(newState, userId);
      this.tracker.recordUserEnter(monitoredChannelId, participant, 'JOINED_CHANNEL');
      return;
    }

    if (wasInMonitored && !isInMonitored) {
      const participant = await this.resolveParticipant(oldState, userId);
      const reason = newState.channelId === null ? 'LEFT_CHANNEL' : 'MOVED_CHANNEL';
      this.tracker.recordUserExit(monitoredChannelId, participant, reason);

      const graceSeconds = parseInt(
        this.configService.get<string>('AUTO_END_EMPTY_GRACE_SECONDS') ?? '0',
        10,
      );
      if (
        graceSeconds > 0 &&
        this.tracker.getActiveParticipantsCount(activeMeeting.id) === 0
      ) {
        this.scheduleAutoEndWhenEmpty(guildId, activeMeeting.id, graceSeconds);
      }
    }
  }

  async endMeetingAndPublish(
    guildId: string,
    endReason = 'COMMAND',
    overrideReportChannelId?: string | null,
  ): Promise<EndMeetingResult> {
    if (this.endingGuilds.has(guildId)) {
      throw new Error(`Meeting in guild ${guildId} is already being ended.`);
    }

    const activeMeeting = this.tracker.getActiveMeetingByGuild(guildId);
    if (!activeMeeting) {
      throw new Error('There is no active meeting in this server.');
    }

    this.endingGuilds.add(guildId);
    this.clearEmptyTimer(guildId);

    try {
      const connection = getVoiceConnection(guildId);
      if (connection) {
        connection.destroy();
      }

      const result = this.tracker.endMeeting(activeMeeting.id, endReason);
      const targetChannelId =
        overrideReportChannelId ??
        result.meeting.reportChannelId ??
        this.configService.get<string>('REPORT_CHANNEL_ID');

      if (targetChannelId && this.discordClient) {
        await this.sendReportToChannel(targetChannelId, result.report);
      }

      return result;
    } finally {
      this.endingGuilds.delete(guildId);
    }
  }

  async sendReportToChannel(channelId: string, report: MeetingReport): Promise<boolean> {
    if (!this.discordClient) return false;
    try {
      const channel = await this.discordClient.channels.fetch(channelId);
      if (!channel || !channel.isTextBased() || !('send' in channel)) {
        this.logger.warn(`Report channel ${channelId} is not a sendable text channel.`);
        return false;
      }

      const payload = this.buildDiscordReportPayload(report);
      await (channel as TextBasedChannel & { send: (data: unknown) => Promise<unknown> }).send(
        payload,
      );
      return true;
    } catch (error) {
      this.logger.error(`Failed to send report to channel ${channelId}`, error);
      return false;
    }
  }

  buildDiscordReportPayload(report: MeetingReport): {
    embeds: EmbedBuilder[];
    files: AttachmentBuilder[];
  } {
    const embed = this.buildReportEmbed(report);
    const mdContent = this.reportGenerator.formatMarkdownReport(report);
    const csvContent = this.reportGenerator.formatCsvReport(report);

    const mdAttachment = new AttachmentBuilder(Buffer.from(mdContent, 'utf-8'), {
      name: `${report.meeting.id}-report.md`,
    });
    const csvAttachment = new AttachmentBuilder(Buffer.from(csvContent, 'utf-8'), {
      name: `${report.meeting.id}-report.csv`,
    });

    return {
      embeds: [embed],
      files: [mdAttachment, csvAttachment],
    };
  }

  buildReportEmbed(report: MeetingReport): EmbedBuilder {
    const { meeting } = report;
    const isEnded = meeting.status === 'ENDED';

    const participantLines = report.participants.map((p, index) => {
      const statusBadge = p.stillPresentAtEnd ? '🟢' : '⚪';
      const reentryInfo = p.reentries > 0 ? ` • ${p.reentries} re-entr${p.reentries === 1 ? 'y' : 'ies'}` : '';
      return `${index + 1}. ${statusBadge} **${p.displayName}** (@${p.username}) — \`${p.totalDurationFormatted}\` (${p.attendancePercent}%) • In: ${p.enterCount} / Out: ${p.exitCount}${reentryInfo}`;
    });

    const summaryText =
      participantLines.length > 0
        ? this.truncateLines(participantLines, 3500)
        : '_No participants joined this meet._';

    const recentEvents = report.timeline.slice(-10).map((ev) => {
      const icon = ev.eventType === 'ENTER' ? '📥' : '📤';
      return `${icon} \`${ev.timestamp.slice(11, 19)} UTC\` **${ev.eventType}** ${ev.displayName} (${ev.reason})`;
    });

    const embed = new EmbedBuilder()
      .setTitle(
        isEnded
          ? `📋 Meet Attendance Report — #${meeting.voiceChannelName}`
          : `🎙️ Live Meet Status — #${meeting.voiceChannelName}`,
      )
      .setColor(isEnded ? 0x2ecc71 : 0x3498db)
      .setDescription(summaryText)
      .addFields(
        { name: 'Meeting ID', value: `\`${meeting.id}\``, inline: true },
        { name: 'Total Duration', value: report.totalDurationFormatted, inline: true },
        {
          name: 'Participants / Events',
          value: `${report.uniqueParticipants} users / ${report.totalEvents} events`,
          inline: true,
        },
        { name: 'Started At', value: formatTimestamp(meeting.startedAt), inline: true },
        {
          name: 'Ended At',
          value: meeting.endedAt ? formatTimestamp(meeting.endedAt) : 'In Progress',
          inline: true,
        },
        {
          name: 'End Reason',
          value: meeting.endReason ?? (isEnded ? 'COMPLETED' : 'ACTIVE'),
          inline: true,
        },
      )
      .setFooter({
        text: isEnded
          ? 'Full per-session breakdown and timeline attached (.md & .csv)'
          : 'Meeting is currently active and tracking',
      })
      .setTimestamp(new Date(report.generatedAt));

    if (recentEvents.length > 0) {
      embed.addFields({
        name: `Recent Activity (last ${recentEvents.length} of ${report.timeline.length})`,
        value: this.truncateLines(recentEvents, 1000),
        inline: false,
      });
    }

    return embed;
  }

  private attachConnectionLifecycle(connection: VoiceConnection, guildId: string): void {
    connection.on(VoiceConnectionStatus.Disconnected, async () => {
      try {
        await Promise.race([
          entersState(connection, VoiceConnectionStatus.Signalling, 5_000),
          entersState(connection, VoiceConnectionStatus.Connecting, 5_000),
        ]);
      } catch {
        this.logger.warn(`Voice connection disconnected permanently in guild ${guildId}`);
        try {
          connection.destroy();
        } catch {
          // ignore
        }
        const active = this.tracker.getActiveMeetingByGuild(guildId);
        if (active) {
          await this.endMeetingAndPublish(guildId, 'BOT_DISCONNECTED').catch((err) =>
            this.logger.error(`Error ending meeting on disconnect for ${guildId}`, err),
          );
        }
      }
    });
  }

  private scheduleAutoEndWhenEmpty(
    guildId: string,
    meetingId: string,
    graceSeconds: number,
  ): void {
    this.clearEmptyTimer(guildId);
    this.logger.log(
      `[${meetingId}] Voice channel is empty. Will auto-end in ${graceSeconds}s if nobody rejoins.`,
    );

    const timer = setTimeout(() => {
      this.emptyTimers.delete(guildId);
      const current = this.tracker.getActiveMeetingByGuild(guildId);
      if (!current || current.id !== meetingId) return;

      if (this.tracker.getActiveParticipantsCount(meetingId) === 0) {
        this.logger.log(`[${meetingId}] Auto-ending empty meeting after ${graceSeconds}s.`);
        void this.endMeetingAndPublish(guildId, 'CHANNEL_EMPTY').catch((err) =>
          this.logger.error(`Failed to auto-end empty meeting ${meetingId}`, err),
        );
      }
    }, graceSeconds * 1000);

    this.emptyTimers.set(guildId, timer);
  }

  private clearEmptyTimer(guildId: string): void {
    const existing = this.emptyTimers.get(guildId);
    if (existing) {
      clearTimeout(existing);
      this.emptyTimers.delete(guildId);
    }
  }

  private isIgnoreBotsEnabled(): boolean {
    const raw = this.configService.get<string>('IGNORE_BOTS') ?? 'true';
    return raw.toLowerCase() !== 'false';
  }

  private async resolveParticipant(
    state: VoiceState,
    userId: string,
  ): Promise<ParticipantInfo> {
    if (state.member) {
      return this.extractParticipant(state.member);
    }
    try {
      const fetched = await state.guild.members.fetch(userId);
      return this.extractParticipant(fetched);
    } catch {
      return {
        userId,
        username: userId,
        displayName: userId,
      };
    }
  }

  private extractParticipant(member: GuildMember): ParticipantInfo {
    return {
      userId: member.user.id,
      username: member.user.username,
      displayName: member.displayName || member.user.globalName || member.user.username,
    };
  }

  private truncateLines(lines: string[], maxChars: number): string {
    const output: string[] = [];
    let currentLen = 0;

    for (const line of lines) {
      const addition = line.length + (output.length > 0 ? 1 : 0);
      if (currentLen + addition > maxChars - 30) {
        output.push('... _(see attached report for full list)_');
        break;
      }
      output.push(line);
      currentLen += addition;
    }

    return output.join('\n');
  }
}
