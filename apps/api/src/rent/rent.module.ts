import { Module } from '@nestjs/common';

import { AdminRentController } from './admin-rent.controller';
import { OwnerController } from './owner.controller';
import { RentController } from './rent.controller';
import { RentService } from './rent.service';

@Module({
  controllers: [RentController, OwnerController, AdminRentController],
  providers: [RentService],
  exports: [RentService],
})
export class RentModule {}
