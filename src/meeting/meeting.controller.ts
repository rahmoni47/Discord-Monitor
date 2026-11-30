import {
  Controller,
  Get,
  Header,
  NotFoundException,
  Param,
  Query,
} from '@nestjs/common';
import { MeetingTrackerService } from './meeting-tracker.service';
import { MeetingRecord, MeetingReport } from './meeting.types';
import { ReportGeneratorService } from './report-generator.service';

@Controller('meetings')
export class MeetingController {
  constructor(
    private readonly tracker: MeetingTrackerService,
    private readonly reportGenerator: ReportGeneratorService,
  ) {}

  @Get()
  listMeetings(
    @Query('limit') limit?: string,
    @Query('guildId') guildId?: string,
  ): MeetingRecord[] {
    const parsedLimit = limit ? Math.min(100, Math.max(1, parseInt(limit, 10) || 20)) : 20;
    return this.tracker.listMeetings(parsedLimit, guildId);
  }

  @Get('active')
  listActiveMeetings(): MeetingRecord[] {
    return this.tracker.getAllActiveMeetings();
  }

  @Get(':id')
  getMeeting(@Param('id') id: string): MeetingRecord {
    const meeting = this.tracker.getMeeting(id);
    if (!meeting) {
      throw new NotFoundException(`Meeting ${id} not found`);
    }
    return meeting;
  }

  @Get(':id/report')
  getMeetingReport(@Param('id') id: string): MeetingReport {
    const report = this.tracker.getReport(id);
    if (!report) {
      throw new NotFoundException(`Meeting ${id} not found`);
    }
    return report;
  }

  @Get(':id/report/markdown')
  @Header('Content-Type', 'text/markdown; charset=utf-8')
  getMeetingMarkdownReport(@Param('id') id: string): string {
    const report = this.tracker.getReport(id);
    if (!report) {
      throw new NotFoundException(`Meeting ${id} not found`);
    }
    return this.reportGenerator.formatMarkdownReport(report);
  }

  @Get(':id/report/csv')
  @Header('Content-Type', 'text/csv; charset=utf-8')
  getMeetingCsvReport(@Param('id') id: string): string {
    const report = this.tracker.getReport(id);
    if (!report) {
      throw new NotFoundException(`Meeting ${id} not found`);
    }
    return this.reportGenerator.formatCsvReport(report);
  }
}
