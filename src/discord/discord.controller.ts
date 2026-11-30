import {
  BadRequestException,
  Body,
  Controller,
  Get,
  Param,
  Post,
} from '@nestjs/common';
import { DiscordBotService } from './discord-bot.service';

class JoinMeetingDto {
  voiceChannelId!: string;
  reportChannelId?: string;
}

@Controller('bot')
export class DiscordController {
  constructor(private readonly botService: DiscordBotService) {}

  @Get('status')
  getBotStatus() {
    return this.botService.getBotInfo();
  }

  @Post('meetings/join')
  async joinMeeting(@Body() body: JoinMeetingDto) {
    if (!body?.voiceChannelId) {
      throw new BadRequestException('voiceChannelId is required');
    }
    try {
      return await this.botService.joinChannelById({
        voiceChannelId: body.voiceChannelId,
        reportChannelId: body.reportChannelId,
      });
    } catch (error) {
      throw new BadRequestException((error as Error).message);
    }
  }

  @Post('meetings/guild/:guildId/end')
  async endGuildMeeting(@Param('guildId') guildId: string) {
    try {
      const result = await this.botService.endMeetingInGuild(guildId, 'API');
      return result.report;
    } catch (error) {
      throw new BadRequestException((error as Error).message);
    }
  }
}
