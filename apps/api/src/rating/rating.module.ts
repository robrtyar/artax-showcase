import { Global, Module } from '@nestjs/common';

import { AdminRatingController } from './admin-rating.controller';
import { RatingController } from './rating.controller';
import { RatingService } from './rating.service';

@Global()
@Module({
  controllers: [RatingController, AdminRatingController],
  providers: [RatingService],
  exports: [RatingService],
})
export class RatingModule {}
