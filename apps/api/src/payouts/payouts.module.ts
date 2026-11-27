import { Module } from '@nestjs/common';

import { AdminPayoutsController } from './admin-payouts.controller';
import { IdramProvider } from './idram.provider';
import { PayoutsController } from './payouts.controller';
import { PayoutsService } from './payouts.service';

@Module({
  controllers: [PayoutsController, AdminPayoutsController],
  providers: [PayoutsService, IdramProvider],
  exports: [PayoutsService],
})
export class PayoutsModule {}
