import { Global, Module } from '@nestjs/common';

import { AdminRaceController } from './admin-race.controller';
import { RaceController } from './race.controller';
import { RaceService } from './race.service';

@Global()
@Module({
  controllers: [RaceController, AdminRaceController],
  providers: [RaceService],
  exports: [RaceService],
})
export class RaceModule {}
