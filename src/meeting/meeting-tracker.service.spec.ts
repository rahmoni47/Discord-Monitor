import { ConfigModule } from '@nestjs/config';
import { Test, TestingModule } from '@nestjs/testing';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { DatabaseModule } from '../database/database.module';
import { SqliteService } from '../database/sqlite.service';
import { MeetingTrackerService } from './meeting-tracker.service';
import { MeetingModule } from './meeting.module';
import { ReportGeneratorService } from './report-generator.service';

describe('MeetingTrackerService & ReportGeneratorService', () => {
  let moduleRef: TestingModule;
  let tracker: MeetingTrackerService;
  let reportGenerator: ReportGeneratorService;
  let reportsDir: string;

  beforeEach(async () => {
    reportsDir = fs.mkdtempSync(path.join(os.tmpdir(), 'discord-monitor-reports-'));

    moduleRef = await Test.createTestingModule({
      imports: [
        ConfigModule.forRoot({
          isGlobal: true,
          ignoreEnvFile: true,
          load: [
            () => ({
              DATABASE_PATH: ':memory:',
              REPORTS_DIR: reportsDir,
            }),
          ],
        }),
        DatabaseModule,
        MeetingModule,
      ],
    }).compile();

    await moduleRef.init();
    tracker = moduleRef.get(MeetingTrackerService);
    reportGenerator = moduleRef.get(ReportGeneratorService);
  });

  afterEach(async () => {
    await moduleRef.close();
    fs.rmSync(reportsDir, { recursive: true, force: true });
  });

  it('tracks initial participants, joins, exits, re-entries, and generates full end-of-meet report', () => {
    const t0 = new Date('2026-11-30T10:00:00.000Z');
    const t1 = new Date('2026-11-30T10:05:00.000Z'); // Alice exits (5m)
    const t2 = new Date('2026-11-30T10:10:00.000Z'); // Bob joins
    const t3 = new Date('2026-11-30T10:15:00.000Z'); // Alice re-enters
    const t4 = new Date('2026-11-30T10:25:00.000Z'); // Bob leaves (15m)
    const tEnd = new Date('2026-11-30T10:30:00.000Z'); // Meet ends; Alice still present (5m + 15m = 20m)

    const meeting = tracker.startMeeting({
      guildId: 'guild-1',
      guildName: 'Test Guild',
      voiceChannelId: 'vc-1',
      voiceChannelName: 'General Meet',
      reportChannelId: 'tc-1',
      startedByUserId: 'admin-1',
      startedByUsername: 'admin',
      initialParticipants: [
        { userId: 'u-alice', username: 'alice', displayName: 'Alice' },
      ],
      startedAt: t0,
    });

    // Duplicate enter should be ignored
    const dupEnter = tracker.recordUserEnter(
      'vc-1',
      { userId: 'u-alice', username: 'alice', displayName: 'Alice' },
      'JOINED_CHANNEL',
      new Date('2026-11-30T10:01:00.000Z'),
    );
    expect(dupEnter).toBeNull();

    // Alice exits at t1
    tracker.recordUserExit(
      'vc-1',
      { userId: 'u-alice', username: 'alice', displayName: 'Alice' },
      'LEFT_CHANNEL',
      t1,
    );

    // Bob joins at t2
    tracker.recordUserEnter(
      'vc-1',
      { userId: 'u-bob', username: 'bob', displayName: 'Bob' },
      'JOINED_CHANNEL',
      t2,
    );

    // Alice re-enters at t3
    tracker.recordUserEnter(
      'vc-1',
      { userId: 'u-alice', username: 'alice', displayName: 'Alice' },
      'JOINED_CHANNEL',
      t3,
    );

    // Bob exits at t4
    tracker.recordUserExit(
      'vc-1',
      { userId: 'u-bob', username: 'bob', displayName: 'Bob' },
      'MOVED_CHANNEL',
      t4,
    );

    // End meeting at tEnd
    const result = tracker.endMeeting(meeting.id, 'COMMAND', tEnd);

    expect(result.meeting.status).toBe('ENDED');
    expect(result.report.totalDurationMs).toBe(30 * 60 * 1000);
    expect(result.report.totalDurationFormatted).toBe('30m 0s');
    expect(result.report.uniqueParticipants).toBe(2);
    expect(result.report.totalEvents).toBe(6);

    const alice = result.report.participants.find((p) => p.userId === 'u-alice');
    const bob = result.report.participants.find((p) => p.userId === 'u-bob');

    expect(alice).toBeDefined();
    expect(alice!.enterCount).toBe(2);
    expect(alice!.exitCount).toBe(2);
    expect(alice!.reentries).toBe(1);
    expect(alice!.totalDurationMs).toBe(20 * 60 * 1000);
    expect(alice!.totalDurationFormatted).toBe('20m 0s');
    expect(alice!.sessions).toHaveLength(2);
    expect(alice!.sessions[1].leaveReason).toBe('MEET_ENDED');

    expect(bob).toBeDefined();
    expect(bob!.enterCount).toBe(1);
    expect(bob!.exitCount).toBe(1);
    expect(bob!.reentries).toBe(0);
    expect(bob!.totalDurationMs).toBe(15 * 60 * 1000);
    expect(bob!.totalDurationFormatted).toBe('15m 0s');
    expect(bob!.sessions[0].leaveReason).toBe('MOVED_CHANNEL');

    // Verify chronological timeline order
    expect(result.report.timeline.map((e) => `${e.userId}:${e.eventType}`)).toEqual([
      'u-alice:ENTER',
      'u-alice:EXIT',
      'u-bob:ENTER',
      'u-alice:ENTER',
      'u-bob:EXIT',
      'u-alice:EXIT',
    ]);

    // Verify Markdown and CSV output plus saved files
    expect(fs.existsSync(result.markdownPath)).toBe(true);
    expect(fs.existsSync(result.jsonPath)).toBe(true);

    const md = reportGenerator.formatMarkdownReport(result.report);
    expect(md).toContain('Alice (@alice)');
    expect(md).toContain('20m 0s');
    expect(md).toContain('Chronological Event Log');

    const csv = reportGenerator.formatCsvReport(result.report);
    expect(csv).toContain('PARTICIPANT_TOTAL');
    expect(csv).toContain('EVENT');
  });

  it('prevents starting two simultaneous active meetings in the same guild', () => {
    tracker.startMeeting({
      guildId: 'guild-1',
      guildName: 'Test Guild',
      voiceChannelId: 'vc-1',
      voiceChannelName: 'Room 1',
    });

    expect(() =>
      tracker.startMeeting({
        guildId: 'guild-1',
        guildName: 'Test Guild',
        voiceChannelId: 'vc-2',
        voiceChannelName: 'Room 2',
      }),
    ).toThrow(/already active/i);
  });

  it('closes stale active meetings cleanly on startup recovery', () => {
    const sqlite = moduleRef.get(SqliteService);
    sqlite
      .getDatabase()
      .prepare(
        `INSERT INTO meetings (id, guild_id, guild_name, voice_channel_id, voice_channel_name, status, started_at)
         VALUES ('meet_stale_1', 'g-9', 'Old Guild', 'vc-9', 'Old VC', 'ACTIVE', '2026-11-30T08:00:00.000Z')`,
      )
      .run();

    tracker.onModuleInit();

    const recovered = tracker.getMeeting('meet_stale_1');
    expect(recovered?.status).toBe('ENDED');
    expect(recovered?.endReason).toBe('RECOVERED_ON_STARTUP');
  });
});
