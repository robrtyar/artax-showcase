import { Global, Module } from '@nestjs/common';

import { CarChangeService } from './car-change.service';
import { DriversController } from './drivers.controller';
import { DriversService } from './drivers.service';

@Global()
@Module({
  controllers: [DriversController],
  providers: [DriversService, CarChangeService],
  exports: [DriversService],
})
export class DriversModule {}
