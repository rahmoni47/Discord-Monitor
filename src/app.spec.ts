import { INestApplication } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { Test } from '@nestjs/testing';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { DatabaseModule } from './database/database.module';
import { DiscordModule } from './discord/discord.module';
import { MeetingTrackerService } from './meeting/meeting-tracker.service';
import { MeetingModule } from './meeting/meeting.module';
import { AppController } from './app.controller';

describe('HTTP API integration', () => {
  let app: INestApplication;
  let baseUrl: string;
  let reportsDir: string;

  beforeAll(async () => {
    reportsDir = fs.mkdtempSync(path.join(os.tmpdir(), 'discord-monitor-http-'));

    const moduleRef = await Test.createTestingModule({
      imports: [
        ConfigModule.forRoot({
          isGlobal: true,
          ignoreEnvFile: true,
          load: [
            () => ({
              DATABASE_PATH: ':memory:',
              REPORTS_DIR: reportsDir,
              DISCORD_TOKEN: '',
            }),
          ],
        }),
        DatabaseModule,
        MeetingModule,
        DiscordModule,
      ],
      controllers: [AppController],
    }).compile();

    app = moduleRef.createNestApplication();
    await app.listen(0, '127.0.0.1');
    const address = app.getHttpServer().address();
    baseUrl = `http://127.0.0.1:${address.port}`;
  });

  afterAll(async () => {
    await app.close();
    fs.rmSync(reportsDir, { recursive: true, force: true });
  });

  it('serves bot status and meeting reports over HTTP', async () => {
    const healthRes = await fetch(`${baseUrl}/health`);
    expect(healthRes.status).toBe(200);
    await expect(healthRes.json()).resolves.toEqual({ status: 'ok' });

    const statusRes = await fetch(`${baseUrl}/bot/status`);
    expect(statusRes.status).toBe(200);
    const statusJson = (await statusRes.json()) as { connected: boolean };
    expect(statusJson.connected).toBe(false);

    const tracker = app.get(MeetingTrackerService);
    const meeting = tracker.startMeeting({
      guildId: 'g-http',
      guildName: 'HTTP Guild',
      voiceChannelId: 'vc-http',
      voiceChannelName: 'Sync',
      initialParticipants: [{ userId: 'u-1', username: 'user1', displayName: 'User One' }],
      startedAt: new Date('2026-11-30T11:00:00.000Z'),
    });
    tracker.endMeeting(meeting.id, 'API', new Date('2026-11-30T11:10:00.000Z'));

    const reportRes = await fetch(`${baseUrl}/meetings/${meeting.id}/report`);
    expect(reportRes.status).toBe(200);
    const reportJson = (await reportRes.json()) as {
      uniqueParticipants: number;
      totalDurationFormatted: string;
    };
    expect(reportJson.uniqueParticipants).toBe(1);
    expect(reportJson.totalDurationFormatted).toBe('10m 0s');

    const mdRes = await fetch(`${baseUrl}/meetings/${meeting.id}/report/markdown`);
    expect(mdRes.status).toBe(200);
    const mdText = await mdRes.text();
    expect(mdText).toContain('User One (@user1)');
  });
});
