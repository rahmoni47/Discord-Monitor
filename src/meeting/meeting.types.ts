export type MeetingStatus = 'ACTIVE' | 'ENDED';

export type AttendanceEventType = 'ENTER' | 'EXIT';

export interface MeetingRecord {
  id: string;
  guildId: string;
  guildName: string;
  voiceChannelId: string;
  voiceChannelName: string;
  reportChannelId: string | null;
  startedByUserId: string | null;
  startedByUsername: string | null;
  status: MeetingStatus;
  startedAt: string;
  endedAt: string | null;
  endReason: string | null;
}

export interface ParticipantSession {
  id: number;
  meetingId: string;
  userId: string;
  username: string;
  displayName: string;
  joinedAt: string;
  leftAt: string | null;
  durationMs: number | null;
  joinReason: string;
  leaveReason: string | null;
}

export interface AttendanceEvent {
  id: number;
  meetingId: string;
  userId: string;
  username: string;
  displayName: string;
  eventType: AttendanceEventType;
  timestamp: string;
  reason: string;
  sessionId: number | null;
}

export interface ParticipantInfo {
  userId: string;
  username: string;
  displayName: string;
}

export interface SessionSummary {
  sessionId: number;
  joinedAt: string;
  leftAt: string | null;
  durationMs: number;
  durationFormatted: string;
  joinReason: string;
  leaveReason: string | null;
}

export interface ParticipantReportSummary {
  userId: string;
  username: string;
  displayName: string;
  enterCount: number;
  exitCount: number;
  reentries: number;
  totalDurationMs: number;
  totalDurationFormatted: string;
  attendancePercent: number;
  firstJoinedAt: string;
  lastLeftAt: string | null;
  stillPresentAtEnd: boolean;
  sessions: SessionSummary[];
}

export interface MeetingReport {
  meeting: MeetingRecord;
  totalDurationMs: number;
  totalDurationFormatted: string;
  uniqueParticipants: number;
  totalEvents: number;
  participants: ParticipantReportSummary[];
  timeline: AttendanceEvent[];
  generatedAt: string;
}
