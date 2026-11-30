import { Module } from '@nestjs/common';
import { MeetingModule } from '../meeting/meeting.module';
import { DiscordBotService } from './discord-bot.service';
import { DiscordController } from './discord.controller';
import { VoiceMonitorService } from './voice-monitor.service';

@Module({
  imports: [MeetingModule],
  controllers: [DiscordController],
  providers: [VoiceMonitorService, DiscordBotService],
  exports: [VoiceMonitorService, DiscordBotService],
})
export class DiscordModule {}
