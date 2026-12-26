import { Module } from '@nestjs/common';
import { PipelineModule } from '../pipeline/pipeline.module';
import { ModerationController } from './moderation.controller';
import { ModerationService } from './moderation.service';

@Module({
  imports: [PipelineModule],
  controllers: [ModerationController],
  providers: [ModerationService],
})
export class ModerationModule {}
