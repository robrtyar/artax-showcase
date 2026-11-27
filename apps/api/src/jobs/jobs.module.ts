import { Module } from '@nestjs/common';
import { ScheduleModule } from '@nestjs/schedule';

import { PayoutsModule } from '../payouts/payouts.module';
import { RentModule } from '../rent/rent.module';
import { SyncJob } from './sync.job';

@Module({
  imports: [ScheduleModule.forRoot(), PayoutsModule, RentModule],
  providers: [SyncJob],
})
export class JobsModule {}
