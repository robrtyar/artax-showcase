import { Global, Module } from '@nestjs/common';

import { AdminBonusesController } from './admin-bonuses.controller';
import { BonusesService } from './bonuses.service';

@Global()
@Module({
  controllers: [AdminBonusesController],
  providers: [BonusesService],
  exports: [BonusesService],
})
export class BonusesModule {}
