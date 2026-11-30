import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import * as fs from 'node:fs';
import * as path from 'node:path';
import {
  formatDuration,
  formatTimeShort,
  formatTimestamp,
} from './duration.util';
import { MeetingRepository } from './meeting.repository';
import {
  AttendanceEvent,
  MeetingRecord,
  MeetingReport,
  ParticipantReportSummary,
  ParticipantSession,
  SessionSummary,
} from './meeting.types';

@Injectable()
export class ReportGeneratorService {
  private readonly logger = new Logger(ReportGeneratorService.name);

  constructor(
    private readonly repository: MeetingRepository,
    private readonly configService: ConfigService,
  ) {}

  buildReport(meetingId: string, referenceTime = new Date()): MeetingReport | null {
    const meeting = this.repository.findMeetingById(meetingId);
    if (!meeting) {
      return null;
    }

    const sessions = this.repository.findSessionsByMeeting(meetingId);
    const timeline = this.repository.findEventsByMeeting(meetingId);

    return this.assembleReport(meeting, sessions, timeline, referenceTime);
  }

  assembleReport(
    meeting: MeetingRecord,
    sessions: ParticipantSession[],
    timeline: AttendanceEvent[],
    referenceTime = new Date(),
  ): MeetingReport {
    const startedAtMs = new Date(meeting.startedAt).getTime();
    const effectiveEndMs = meeting.endedAt
      ? new Date(meeting.endedAt).getTime()
      : referenceTime.getTime();
    const totalDurationMs = Math.max(0, effectiveEndMs - startedAtMs);

    const participantMap = new Map<
      string,
      {
        userId: string;
        username: string;
        displayName: string;
        sessions: SessionSummary[];
        enterCount: number;
        exitCount: number;
        totalDurationMs: number;
        firstJoinedAt: string;
        lastLeftAt: string | null;
        stillPresentAtEnd: boolean;
      }
    >();

    for (const session of sessions) {
      const joinedAtMs = new Date(session.joinedAt).getTime();
      const leftAtMs = session.leftAt ? new Date(session.leftAt).getTime() : effectiveEndMs;
      const durationMs =
        session.durationMs !== null && session.durationMs !== undefined
          ? session.durationMs
          : Math.max(0, leftAtMs - joinedAtMs);

      const sessionSummary: SessionSummary = {
        sessionId: session.id,
        joinedAt: session.joinedAt,
        leftAt: session.leftAt,
        durationMs,
        durationFormatted: formatDuration(durationMs),
        joinReason: session.joinReason,
        leaveReason: session.leaveReason,
      };

      const existing = participantMap.get(session.userId);
      if (!existing) {
        participantMap.set(session.userId, {
          userId: session.userId,
          username: session.username,
          displayName: session.displayName,
          sessions: [sessionSummary],
          enterCount: 0,
          exitCount: 0,
          totalDurationMs: durationMs,
          firstJoinedAt: session.joinedAt,
          lastLeftAt: session.leftAt,
          stillPresentAtEnd: session.leftAt === null,
        });
      } else {
        existing.username = session.username;
        existing.displayName = session.displayName;
        existing.sessions.push(sessionSummary);
        existing.totalDurationMs += durationMs;
        if (session.joinedAt < existing.firstJoinedAt) {
          existing.firstJoinedAt = session.joinedAt;
        }
        if (session.leftAt === null) {
          existing.stillPresentAtEnd = true;
          existing.lastLeftAt = null;
        } else if (!existing.stillPresentAtEnd) {
          if (!existing.lastLeftAt || session.leftAt > existing.lastLeftAt) {
            existing.lastLeftAt = session.leftAt;
          }
        }
      }
    }

    for (const event of timeline) {
      const entry = participantMap.get(event.userId);
      if (!entry) continue;
      if (event.eventType === 'ENTER') entry.enterCount += 1;
      if (event.eventType === 'EXIT') entry.exitCount += 1;
    }

    const participants: ParticipantReportSummary[] = Array.from(participantMap.values())
      .map((p) => {
        const attendancePercent =
          totalDurationMs > 0
            ? Math.min(100, Math.round((p.totalDurationMs / totalDurationMs) * 1000) / 10)
            : 100;
        const enterCount = p.enterCount > 0 ? p.enterCount : p.sessions.length;
        return {
          userId: p.userId,
          username: p.username,
          displayName: p.displayName,
          enterCount,
          exitCount: p.exitCount,
          reentries: Math.max(0, enterCount - 1),
          totalDurationMs: p.totalDurationMs,
          totalDurationFormatted: formatDuration(p.totalDurationMs),
          attendancePercent,
          firstJoinedAt: p.firstJoinedAt,
          lastLeftAt: p.lastLeftAt,
          stillPresentAtEnd: p.stillPresentAtEnd,
          sessions: p.sessions,
        };
      })
      .sort((a, b) => {
        if (b.totalDurationMs !== a.totalDurationMs) {
          return b.totalDurationMs - a.totalDurationMs;
        }
        return a.firstJoinedAt.localeCompare(b.firstJoinedAt);
      });

    return {
      meeting,
      totalDurationMs,
      totalDurationFormatted: formatDuration(totalDurationMs),
      uniqueParticipants: participants.length,
      totalEvents: timeline.length,
      participants,
      timeline,
      generatedAt: referenceTime.toISOString(),
    };
  }

  formatMarkdownReport(report: MeetingReport): string {
    const { meeting } = report;
    const lines: string[] = [];

    lines.push(`# Discord Meet Attendance Report`);
    lines.push('');
    lines.push(`- **Meeting ID:** \`${meeting.id}\``);
    lines.push(`- **Server:** ${meeting.guildName} (\`${meeting.guildId}\`)`);
    lines.push(`- **Voice Channel:** #${meeting.voiceChannelName} (\`${meeting.voiceChannelId}\`)`);
    lines.push(`- **Status:** ${meeting.status}`);
    lines.push(`- **Started At:** ${formatTimestamp(meeting.startedAt)}`);
    lines.push(
      `- **Ended At:** ${meeting.endedAt ? formatTimestamp(meeting.endedAt) : 'In Progress'}`,
    );
    if (meeting.endReason) {
      lines.push(`- **End Reason:** ${meeting.endReason}`);
    }
    lines.push(`- **Total Meet Duration:** ${report.totalDurationFormatted}`);
    lines.push(`- **Unique Participants:** ${report.uniqueParticipants}`);
    lines.push(`- **Total Enter/Exit Events:** ${report.totalEvents}`);
    lines.push('');

    lines.push('## Participant Summary');
    lines.push('');
    if (report.participants.length === 0) {
      lines.push('_No participants joined this meet._');
    } else {
      lines.push(
        '| Participant | Total Time | Attendance | Joins | Exits | First In | Last Out |',
      );
      lines.push('| --- | --- | --- | ---: | ---: | --- | --- |');
      for (const p of report.participants) {
        const lastOut = p.stillPresentAtEnd
          ? 'Still in call'
          : p.lastLeftAt
            ? formatTimeShort(p.lastLeftAt)
            : '-';
        lines.push(
          `| ${p.displayName} (@${p.username}) | ${p.totalDurationFormatted} | ${p.attendancePercent}% | ${p.enterCount} | ${p.exitCount} | ${formatTimeShort(p.firstJoinedAt)} | ${lastOut} |`,
        );
      }

      lines.push('');
      lines.push('## Per-User Session Breakdown');
      lines.push('');
      for (const p of report.participants) {
        lines.push(
          `### ${p.displayName} (@${p.username}) — ${p.totalDurationFormatted} (${p.attendancePercent}%)`,
        );
        lines.push(`- **Joins:** ${p.enterCount} | **Exits:** ${p.exitCount} | **Re-entries:** ${p.reentries}`);
        p.sessions.forEach((s, index) => {
          const outText = s.leftAt ? formatTimestamp(s.leftAt) : 'Active';
          const reasonSuffix = s.leaveReason ? ` [${s.leaveReason}]` : '';
          lines.push(
            `  ${index + 1}. **In:** ${formatTimestamp(s.joinedAt)} -> **Out:** ${outText} (**${s.durationFormatted}**)${reasonSuffix}`,
          );
        });
        lines.push('');
      }
    }

    lines.push('## Chronological Event Log');
    lines.push('');
    if (report.timeline.length === 0) {
      lines.push('_No attendance events recorded._');
    } else {
      for (const ev of report.timeline) {
        const icon = ev.eventType === 'ENTER' ? '-->' : '<--';
        lines.push(
          `- \`${formatTimestamp(ev.timestamp)}\` ${icon} **${ev.eventType}** ${ev.displayName} (@${ev.username}) (${ev.reason})`,
        );
      }
    }

    lines.push('');
    lines.push(`_Generated at ${formatTimestamp(report.generatedAt)}_`);

    return lines.join('\n');
  }

  formatCsvReport(report: MeetingReport): string {
    const lines: string[] = [];
    lines.push(
      'record_type,meeting_id,user_id,username,display_name,event_or_session,started_or_timestamp,ended_at,duration_seconds,duration_formatted,reason',
    );

    for (const p of report.participants) {
      lines.push(
        [
          'PARTICIPANT_TOTAL',
          report.meeting.id,
          p.userId,
          this.escapeCsv(p.username),
          this.escapeCsv(p.displayName),
          `joins=${p.enterCount};exits=${p.exitCount}`,
          p.firstJoinedAt,
          p.lastLeftAt ?? '',
          Math.floor(p.totalDurationMs / 1000),
          this.escapeCsv(p.totalDurationFormatted),
          '',
        ].join(','),
      );
    }

    for (const ev of report.timeline) {
      lines.push(
        [
          'EVENT',
          report.meeting.id,
          ev.userId,
          this.escapeCsv(ev.username),
          this.escapeCsv(ev.displayName),
          ev.eventType,
          ev.timestamp,
          '',
          '',
          '',
          this.escapeCsv(ev.reason),
        ].join(','),
      );
    }

    return lines.join('\n');
  }

  saveReportFiles(report: MeetingReport): { markdownPath: string; jsonPath: string } {
    const reportsDir = path.resolve(
      this.configService.get<string>('REPORTS_DIR') ?? './reports',
    );
    fs.mkdirSync(reportsDir, { recursive: true });

    const markdownPath = path.join(reportsDir, `${report.meeting.id}.md`);
    const jsonPath = path.join(reportsDir, `${report.meeting.id}.json`);

    fs.writeFileSync(markdownPath, this.formatMarkdownReport(report), 'utf-8');
    fs.writeFileSync(jsonPath, JSON.stringify(report, null, 2), 'utf-8');

    this.logger.log(`Saved report files for ${report.meeting.id} in ${reportsDir}`);
    return { markdownPath, jsonPath };
  }

  private escapeCsv(value: string): string {
    if (value.includes(',') || value.includes('"') || value.includes('\n')) {
      return `"${value.replace(/"/g, '""')}"`;
    }
    return value;
  }
}
