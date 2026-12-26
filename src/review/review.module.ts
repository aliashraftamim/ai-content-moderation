import { Module } from '@nestjs/common';
import { WebhooksModule } from '../webhooks/webhooks.module';
import { ReviewController } from './review.controller';
import { ReviewService } from './review.service';

@Module({
  imports: [WebhooksModule],
  controllers: [ReviewController],
  providers: [ReviewService],
})
export class ReviewModule {}
