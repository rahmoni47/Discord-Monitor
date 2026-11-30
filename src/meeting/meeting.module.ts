import { Module } from '@nestjs/common';
import { MeetingController } from './meeting.controller';
import { MeetingRepository } from './meeting.repository';
import { MeetingTrackerService } from './meeting-tracker.service';
import { ReportGeneratorService } from './report-generator.service';

@Module({
  controllers: [MeetingController],
  providers: [MeetingRepository, ReportGeneratorService, MeetingTrackerService],
  exports: [MeetingRepository, ReportGeneratorService, MeetingTrackerService],
})
export class MeetingModule {}
