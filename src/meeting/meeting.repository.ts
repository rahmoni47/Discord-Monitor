import { Injectable } from '@nestjs/common';
import { SqliteService } from '../database/sqlite.service';
import {
  AttendanceEvent,
  AttendanceEventType,
  MeetingRecord,
  MeetingStatus,
  ParticipantSession,
} from './meeting.types';

@Injectable()
export class MeetingRepository {
  constructor(private readonly sqlite: SqliteService) {}

  createMeeting(meeting: MeetingRecord): MeetingRecord {
    const db = this.sqlite.getDatabase();
    db.prepare(
      `INSERT INTO meetings (
        id, guild_id, guild_name, voice_channel_id, voice_channel_name,
        report_channel_id, started_by_user_id, started_by_username,
        status, started_at, ended_at, end_reason
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    ).run(
      meeting.id,
      meeting.guildId,
      meeting.guildName,
      meeting.voiceChannelId,
      meeting.voiceChannelName,
      meeting.reportChannelId,
      meeting.startedByUserId,
      meeting.startedByUsername,
      meeting.status,
      meeting.startedAt,
      meeting.endedAt,
      meeting.endReason,
    );
    return meeting;
  }

  findMeetingById(meetingId: string): MeetingRecord | null {
    const row = this.sqlite
      .getDatabase()
      .prepare('SELECT * FROM meetings WHERE id = ?')
      .get(meetingId);
    return row ? this.mapMeeting(row) : null;
  }

  findActiveMeetingByGuild(guildId: string): MeetingRecord | null {
    const row = this.sqlite
      .getDatabase()
      .prepare(
        "SELECT * FROM meetings WHERE guild_id = ? AND status = 'ACTIVE' ORDER BY started_at DESC LIMIT 1",
      )
      .get(guildId);
    return row ? this.mapMeeting(row) : null;
  }

  findActiveMeetingByChannel(voiceChannelId: string): MeetingRecord | null {
    const row = this.sqlite
      .getDatabase()
      .prepare(
        "SELECT * FROM meetings WHERE voice_channel_id = ? AND status = 'ACTIVE' ORDER BY started_at DESC LIMIT 1",
      )
      .get(voiceChannelId);
    return row ? this.mapMeeting(row) : null;
  }

  findAllActiveMeetings(): MeetingRecord[] {
    const rows = this.sqlite
      .getDatabase()
      .prepare("SELECT * FROM meetings WHERE status = 'ACTIVE' ORDER BY started_at DESC")
      .all();
    return rows.map((row) => this.mapMeeting(row));
  }

  listMeetings(limit = 20, guildId?: string): MeetingRecord[] {
    const db = this.sqlite.getDatabase();
    const rows = guildId
      ? db
          .prepare('SELECT * FROM meetings WHERE guild_id = ? ORDER BY started_at DESC LIMIT ?')
          .all(guildId, limit)
      : db.prepare('SELECT * FROM meetings ORDER BY started_at DESC LIMIT ?').all(limit);
    return rows.map((row) => this.mapMeeting(row));
  }

  endMeeting(meetingId: string, endedAt: string, endReason: string): MeetingRecord | null {
    this.sqlite
      .getDatabase()
      .prepare(
        "UPDATE meetings SET status = 'ENDED', ended_at = ?, end_reason = ? WHERE id = ?",
      )
      .run(endedAt, endReason, meetingId);
    return this.findMeetingById(meetingId);
  }

  findOpenSession(meetingId: string, userId: string): ParticipantSession | null {
    const row = this.sqlite
      .getDatabase()
      .prepare(
        'SELECT * FROM participant_sessions WHERE meeting_id = ? AND user_id = ? AND left_at IS NULL ORDER BY id DESC LIMIT 1',
      )
      .get(meetingId, userId);
    return row ? this.mapSession(row) : null;
  }

  findOpenSessionsByMeeting(meetingId: string): ParticipantSession[] {
    const rows = this.sqlite
      .getDatabase()
      .prepare(
        'SELECT * FROM participant_sessions WHERE meeting_id = ? AND left_at IS NULL ORDER BY id ASC',
      )
      .all(meetingId);
    return rows.map((row) => this.mapSession(row));
  }

  openSession(params: {
    meetingId: string;
    userId: string;
    username: string;
    displayName: string;
    joinedAt: string;
    joinReason: string;
  }): ParticipantSession {
    const result = this.sqlite
      .getDatabase()
      .prepare(
        `INSERT INTO participant_sessions (
          meeting_id, user_id, username, display_name, joined_at, join_reason
        ) VALUES (?, ?, ?, ?, ?, ?)`,
      )
      .run(
        params.meetingId,
        params.userId,
        params.username,
        params.displayName,
        params.joinedAt,
        params.joinReason,
      );

    return {
      id: Number(result.lastInsertRowid),
      meetingId: params.meetingId,
      userId: params.userId,
      username: params.username,
      displayName: params.displayName,
      joinedAt: params.joinedAt,
      leftAt: null,
      durationMs: null,
      joinReason: params.joinReason,
      leaveReason: null,
    };
  }

  closeSession(params: {
    sessionId: number;
    leftAt: string;
    durationMs: number;
    leaveReason: string;
    username?: string;
    displayName?: string;
  }): void {
    this.sqlite
      .getDatabase()
      .prepare(
        `UPDATE participant_sessions
         SET left_at = ?,
             duration_ms = ?,
             leave_reason = ?,
             username = COALESCE(?, username),
             display_name = COALESCE(?, display_name)
         WHERE id = ?`,
      )
      .run(
        params.leftAt,
        params.durationMs,
        params.leaveReason,
        params.username ?? null,
        params.displayName ?? null,
        params.sessionId,
      );
  }

  findSessionsByMeeting(meetingId: string): ParticipantSession[] {
    const rows = this.sqlite
      .getDatabase()
      .prepare('SELECT * FROM participant_sessions WHERE meeting_id = ? ORDER BY joined_at ASC, id ASC')
      .all(meetingId);
    return rows.map((row) => this.mapSession(row));
  }

  recordEvent(params: {
    meetingId: string;
    userId: string;
    username: string;
    displayName: string;
    eventType: AttendanceEventType;
    timestamp: string;
    reason: string;
    sessionId: number | null;
  }): AttendanceEvent {
    const result = this.sqlite
      .getDatabase()
      .prepare(
        `INSERT INTO attendance_events (
          meeting_id, user_id, username, display_name, event_type, timestamp, reason, session_id
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        params.meetingId,
        params.userId,
        params.username,
        params.displayName,
        params.eventType,
        params.timestamp,
        params.reason,
        params.sessionId,
      );

    return {
      id: Number(result.lastInsertRowid),
      meetingId: params.meetingId,
      userId: params.userId,
      username: params.username,
      displayName: params.displayName,
      eventType: params.eventType,
      timestamp: params.timestamp,
      reason: params.reason,
      sessionId: params.sessionId,
    };
  }

  findEventsByMeeting(meetingId: string): AttendanceEvent[] {
    const rows = this.sqlite
      .getDatabase()
      .prepare('SELECT * FROM attendance_events WHERE meeting_id = ? ORDER BY timestamp ASC, id ASC')
      .all(meetingId);
    return rows.map((row) => this.mapEvent(row));
  }

  private mapMeeting(row: Record<string, unknown>): MeetingRecord {
    return {
      id: String(row.id),
      guildId: String(row.guild_id),
      guildName: String(row.guild_name),
      voiceChannelId: String(row.voice_channel_id),
      voiceChannelName: String(row.voice_channel_name),
      reportChannelId: row.report_channel_id ? String(row.report_channel_id) : null,
      startedByUserId: row.started_by_user_id ? String(row.started_by_user_id) : null,
      startedByUsername: row.started_by_username ? String(row.started_by_username) : null,
      status: String(row.status) as MeetingStatus,
      startedAt: String(row.started_at),
      endedAt: row.ended_at ? String(row.ended_at) : null,
      endReason: row.end_reason ? String(row.end_reason) : null,
    };
  }

  private mapSession(row: Record<string, unknown>): ParticipantSession {
    return {
      id: Number(row.id),
      meetingId: String(row.meeting_id),
      userId: String(row.user_id),
      username: String(row.username),
      displayName: String(row.display_name),
      joinedAt: String(row.joined_at),
      leftAt: row.left_at ? String(row.left_at) : null,
      durationMs: row.duration_ms !== null && row.duration_ms !== undefined ? Number(row.duration_ms) : null,
      joinReason: String(row.join_reason),
      leaveReason: row.leave_reason ? String(row.leave_reason) : null,
    };
  }

  private mapEvent(row: Record<string, unknown>): AttendanceEvent {
    return {
      id: Number(row.id),
      meetingId: String(row.meeting_id),
      userId: String(row.user_id),
      username: String(row.username),
      displayName: String(row.display_name),
      eventType: String(row.event_type) as AttendanceEventType,
      timestamp: String(row.timestamp),
      reason: String(row.reason),
      sessionId: row.session_id !== null && row.session_id !== undefined ? Number(row.session_id) : null,
    };
  }
}
