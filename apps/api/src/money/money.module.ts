import { Global, Module } from '@nestjs/common';

import { MoneyController } from './money.controller';
import { MoneyService } from './money.service';

@Global()
@Module({
  controllers: [MoneyController],
  providers: [MoneyService],
  exports: [MoneyService],
})
export class MoneyModule {}
