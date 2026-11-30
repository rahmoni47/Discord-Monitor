import { ConfigModule } from '@nestjs/config';
import { Test, TestingModule } from '@nestjs/testing';
import { VoiceState } from 'discord.js';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { DatabaseModule } from '../database/database.module';
import { MeetingTrackerService } from '../meeting/meeting-tracker.service';
import { MeetingModule } from '../meeting/meeting.module';
import { VoiceMonitorService } from './voice-monitor.service';

function makeVoiceState(opts: {
  guildId: string;
  userId: string;
  username: string;
  displayName?: string;
  channelId: string | null;
  bot?: boolean;
}): VoiceState {
  return {
    id: opts.userId,
    channelId: opts.channelId,
    guild: { id: opts.guildId },
    member: {
      displayName: opts.displayName ?? opts.username,
      user: {
        id: opts.userId,
        username: opts.username,
        globalName: opts.displayName ?? opts.username,
        bot: opts.bot ?? false,
      },
    },
  } as unknown as VoiceState;
}

describe('VoiceMonitorService', () => {
  let moduleRef: TestingModule;
  let voiceMonitor: VoiceMonitorService;
  let tracker: MeetingTrackerService;
  let reportsDir: string;

  beforeEach(async () => {
    reportsDir = fs.mkdtempSync(path.join(os.tmpdir(), 'discord-monitor-vc-'));

    moduleRef = await Test.createTestingModule({
      imports: [
        ConfigModule.forRoot({
          isGlobal: true,
          ignoreEnvFile: true,
          load: [
            () => ({
              DATABASE_PATH: ':memory:',
              REPORTS_DIR: reportsDir,
              IGNORE_BOTS: 'true',
              AUTO_END_EMPTY_GRACE_SECONDS: '0',
            }),
          ],
        }),
        DatabaseModule,
        MeetingModule,
      ],
      providers: [VoiceMonitorService],
    }).compile();

    await moduleRef.init();
    voiceMonitor = moduleRef.get(VoiceMonitorService);
    tracker = moduleRef.get(MeetingTrackerService);
  });

  afterEach(async () => {
    await moduleRef.close();
    fs.rmSync(reportsDir, { recursive: true, force: true });
  });

  it('logs ENTER/EXIT on voice channel transitions, ignores mute/deafen and bots, and auto-ends if bot disconnects', async () => {
    const meeting = tracker.startMeeting({
      guildId: 'guild-1',
      guildName: 'Dev Server',
      voiceChannelId: 'vc-meet',
      voiceChannelName: 'Standup',
      reportChannelId: 'tc-reports',
    });

    // Human user enters vc-meet
    await voiceMonitor.handleVoiceStateUpdate(
      makeVoiceState({ guildId: 'guild-1', userId: 'u-1', username: 'sara', channelId: null }),
      makeVoiceState({ guildId: 'guild-1', userId: 'u-1', username: 'sara', channelId: 'vc-meet' }),
      'bot-999',
    );

    // Same user mutes/unmutes inside vc-meet (channelId unchanged)
    await voiceMonitor.handleVoiceStateUpdate(
      makeVoiceState({ guildId: 'guild-1', userId: 'u-1', username: 'sara', channelId: 'vc-meet' }),
      makeVoiceState({ guildId: 'guild-1', userId: 'u-1', username: 'sara', channelId: 'vc-meet' }),
      'bot-999',
    );

    // Another bot enters vc-meet -> should be ignored
    await voiceMonitor.handleVoiceStateUpdate(
      makeVoiceState({
        guildId: 'guild-1',
        userId: 'bot-music',
        username: 'musicbot',
        channelId: null,
        bot: true,
      }),
      makeVoiceState({
        guildId: 'guild-1',
        userId: 'bot-music',
        username: 'musicbot',
        channelId: 'vc-meet',
        bot: true,
      }),
      'bot-999',
    );

    // Sara moves to another channel
    await voiceMonitor.handleVoiceStateUpdate(
      makeVoiceState({ guildId: 'guild-1', userId: 'u-1', username: 'sara', channelId: 'vc-meet' }),
      makeVoiceState({ guildId: 'guild-1', userId: 'u-1', username: 'sara', channelId: 'vc-other' }),
      'bot-999',
    );

    const midReport = tracker.getReport(meeting.id);
    expect(midReport?.uniqueParticipants).toBe(1);
    expect(midReport?.totalEvents).toBe(2);
    expect(midReport?.timeline.map((e) => `${e.eventType}:${e.reason}`)).toEqual([
      'ENTER:JOINED_CHANNEL',
      'EXIT:MOVED_CHANNEL',
    ]);

    // Monitor bot itself is disconnected from vc-meet -> ends meeting cleanly
    await voiceMonitor.handleVoiceStateUpdate(
      makeVoiceState({
        guildId: 'guild-1',
        userId: 'bot-999',
        username: 'monitor',
        channelId: 'vc-meet',
        bot: true,
      }),
      makeVoiceState({
        guildId: 'guild-1',
        userId: 'bot-999',
        username: 'monitor',
        channelId: null,
        bot: true,
      }),
      'bot-999',
    );

    const ended = tracker.getMeeting(meeting.id);
    expect(ended?.status).toBe('ENDED');
    expect(ended?.endReason).toBe('BOT_DISCONNECTED');
  });
});
