import { Injectable, Logger, OnModuleInit } from '@nestjs/common';
import * as crypto from 'node:crypto';
import { formatDuration } from './duration.util';
import { MeetingRepository } from './meeting.repository';
import {
  AttendanceEvent,
  MeetingRecord,
  MeetingReport,
  ParticipantInfo,
  ParticipantSession,
} from './meeting.types';
import { ReportGeneratorService } from './report-generator.service';

export interface StartMeetingInput {
  guildId: string;
  guildName: string;
  voiceChannelId: string;
  voiceChannelName: string;
  reportChannelId?: string | null;
  startedByUserId?: string | null;
  startedByUsername?: string | null;
  initialParticipants?: ParticipantInfo[];
  startedAt?: Date;
}

export interface EndMeetingResult {
  meeting: MeetingRecord;
  report: MeetingReport;
  markdownPath: string;
  jsonPath: string;
}

@Injectable()
export class MeetingTrackerService implements OnModuleInit {
  private readonly logger = new Logger(MeetingTrackerService.name);

  constructor(
    private readonly repository: MeetingRepository,
    private readonly reportGenerator: ReportGeneratorService,
  ) {}

  onModuleInit(): void {
    const staleMeetings = this.repository.findAllActiveMeetings();
    for (const meeting of staleMeetings) {
      this.logger.warn(
        `Found stale active meeting ${meeting.id} from previous run; closing cleanly.`,
      );
      this.endMeeting(meeting.id, 'RECOVERED_ON_STARTUP');
    }
  }

  startMeeting(input: StartMeetingInput): MeetingRecord {
    const existingGuildMeeting = this.repository.findActiveMeetingByGuild(input.guildId);
    if (existingGuildMeeting) {
      throw new Error(
        `A meeting (${existingGuildMeeting.id}) is already active in #${existingGuildMeeting.voiceChannelName}.`,
      );
    }

    const startedAt = (input.startedAt ?? new Date()).toISOString();
    const meeting: MeetingRecord = {
      id: this.generateMeetingId(input.startedAt ?? new Date()),
      guildId: input.guildId,
      guildName: input.guildName,
      voiceChannelId: input.voiceChannelId,
      voiceChannelName: input.voiceChannelName,
      reportChannelId: input.reportChannelId ?? null,
      startedByUserId: input.startedByUserId ?? null,
      startedByUsername: input.startedByUsername ?? null,
      status: 'ACTIVE',
      startedAt,
      endedAt: null,
      endReason: null,
    };

    this.repository.createMeeting(meeting);
    this.logger.log(
      `Started meeting ${meeting.id} in ${meeting.guildName} / #${meeting.voiceChannelName}`,
    );

    if (input.initialParticipants?.length) {
      for (const participant of input.initialParticipants) {
        this.recordUserEnter(
          meeting.voiceChannelId,
          participant,
          'PRESENT_AT_START',
          input.startedAt ?? new Date(startedAt),
        );
      }
    }

    return meeting;
  }

  recordUserEnter(
    voiceChannelId: string,
    participant: ParticipantInfo,
    reason = 'JOINED_CHANNEL',
    timestamp = new Date(),
  ): AttendanceEvent | null {
    const meeting = this.repository.findActiveMeetingByChannel(voiceChannelId);
    if (!meeting) {
      return null;
    }

    const existingOpen = this.repository.findOpenSession(meeting.id, participant.userId);
    if (existingOpen) {
      this.logger.debug(
        `Ignoring duplicate ENTER for ${participant.username} in meeting ${meeting.id}`,
      );
      return null;
    }

    const iso = timestamp.toISOString();
    const session = this.repository.openSession({
      meetingId: meeting.id,
      userId: participant.userId,
      username: participant.username,
      displayName: participant.displayName,
      joinedAt: iso,
      joinReason: reason,
    });

    const event = this.repository.recordEvent({
      meetingId: meeting.id,
      userId: participant.userId,
      username: participant.username,
      displayName: participant.displayName,
      eventType: 'ENTER',
      timestamp: iso,
      reason,
      sessionId: session.id,
    });

    this.logger.log(
      `[${meeting.id}] ENTER: ${participant.displayName} (@${participant.username}) [${reason}]`,
    );

    return event;
  }

  recordUserExit(
    voiceChannelId: string,
    participant: ParticipantInfo,
    reason = 'LEFT_CHANNEL',
    timestamp = new Date(),
  ): { event: AttendanceEvent; session: ParticipantSession | null } | null {
    const meeting = this.repository.findActiveMeetingByChannel(voiceChannelId);
    if (!meeting) {
      return null;
    }

    const iso = timestamp.toISOString();
    const openSession = this.repository.findOpenSession(meeting.id, participant.userId);

    let closedSession: ParticipantSession | null = null;
    let durationMs = 0;

    if (openSession) {
      const joinedMs = new Date(openSession.joinedAt).getTime();
      const leftMs = timestamp.getTime();
      durationMs = Math.max(0, leftMs - joinedMs);

      this.repository.closeSession({
        sessionId: openSession.id,
        leftAt: iso,
        durationMs,
        leaveReason: reason,
        username: participant.username,
        displayName: participant.displayName,
      });

      closedSession = {
        ...openSession,
        leftAt: iso,
        durationMs,
        leaveReason: reason,
        username: participant.username,
        displayName: participant.displayName,
      };
    } else {
      this.logger.warn(
        `[${meeting.id}] EXIT received for ${participant.username} with no open session`,
      );
    }

    const event = this.repository.recordEvent({
      meetingId: meeting.id,
      userId: participant.userId,
      username: participant.username,
      displayName: participant.displayName,
      eventType: 'EXIT',
      timestamp: iso,
      reason,
      sessionId: openSession?.id ?? null,
    });

    this.logger.log(
      `[${meeting.id}] EXIT: ${participant.displayName} (@${participant.username}) after ${formatDuration(durationMs)} [${reason}]`,
    );

    return { event, session: closedSession };
  }

  endMeeting(
    meetingId: string,
    endReason = 'COMMAND',
    endedAt = new Date(),
  ): EndMeetingResult {
    const meeting = this.repository.findMeetingById(meetingId);
    if (!meeting) {
      throw new Error(`Meeting ${meetingId} not found.`);
    }

    if (meeting.status === 'ENDED') {
      const existingReport = this.reportGenerator.buildReport(meetingId, endedAt);
      if (!existingReport) {
        throw new Error(`Could not build report for meeting ${meetingId}.`);
      }
      const files = this.reportGenerator.saveReportFiles(existingReport);
      return { meeting, report: existingReport, ...files };
    }

    const endedIso = endedAt.toISOString();
    const openSessions = this.repository.findOpenSessionsByMeeting(meetingId);

    for (const session of openSessions) {
      const joinedMs = new Date(session.joinedAt).getTime();
      const durationMs = Math.max(0, endedAt.getTime() - joinedMs);

      this.repository.closeSession({
        sessionId: session.id,
        leftAt: endedIso,
        durationMs,
        leaveReason: 'MEET_ENDED',
      });

      this.repository.recordEvent({
        meetingId,
        userId: session.userId,
        username: session.username,
        displayName: session.displayName,
        eventType: 'EXIT',
        timestamp: endedIso,
        reason: 'MEET_ENDED',
        sessionId: session.id,
      });

      this.logger.log(
        `[${meetingId}] EXIT (meet ended): ${session.displayName} (@${session.username}) after ${formatDuration(durationMs)}`,
      );
    }

    const updatedMeeting = this.repository.endMeeting(meetingId, endedIso, endReason);
    if (!updatedMeeting) {
      throw new Error(`Failed to update meeting ${meetingId} status.`);
    }

    const report = this.reportGenerator.buildReport(meetingId, endedAt);
    if (!report) {
      throw new Error(`Failed to generate report for meeting ${meetingId}.`);
    }

    const files = this.reportGenerator.saveReportFiles(report);
    this.logger.log(
      `Ended meeting ${meetingId} (${endReason}). Duration: ${report.totalDurationFormatted}, Participants: ${report.uniqueParticipants}`,
    );

    return {
      meeting: updatedMeeting,
      report,
      ...files,
    };
  }

  getActiveMeetingByGuild(guildId: string): MeetingRecord | null {
    return this.repository.findActiveMeetingByGuild(guildId);
  }

  getActiveMeetingByChannel(voiceChannelId: string): MeetingRecord | null {
    return this.repository.findActiveMeetingByChannel(voiceChannelId);
  }

  getAllActiveMeetings(): MeetingRecord[] {
    return this.repository.findAllActiveMeetings();
  }

  getActiveParticipantsCount(meetingId: string): number {
    return this.repository.findOpenSessionsByMeeting(meetingId).length;
  }

  getMeeting(meetingId: string): MeetingRecord | null {
    return this.repository.findMeetingById(meetingId);
  }

  listMeetings(limit = 20, guildId?: string): MeetingRecord[] {
    return this.repository.listMeetings(limit, guildId);
  }

  getReport(meetingId: string): MeetingReport | null {
    return this.reportGenerator.buildReport(meetingId);
  }

  private generateMeetingId(date: Date): string {
    const pad = (n: number) => String(n).padStart(2, '0');
    const stamp =
      `${date.getUTCFullYear()}${pad(date.getUTCMonth() + 1)}${pad(date.getUTCDate())}` +
      `_${pad(date.getUTCHours())}${pad(date.getUTCMinutes())}${pad(date.getUTCSeconds())}`;
    const suffix = crypto.randomBytes(2).toString('hex');
    return `meet_${stamp}_${suffix}`;
  }
}
