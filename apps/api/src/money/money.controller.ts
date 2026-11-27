import { Controller, Get } from '@nestjs/common';
import type { MoneyScreen } from '@artax/shared';

import { CurrentUser, Roles, type RequestUser } from '../auth/auth.types';
import { DriversService } from '../drivers/drivers.service';
import { MoneyService } from './money.service';

@Controller('money')
@Roles('DRIVER')
export class MoneyController {
  constructor(
    private readonly money: MoneyService,
    private readonly drivers: DriversService,
  ) {}

  /** Главный экран «Деньги»: доступно к выводу, баланс, бонусы, лимиты. */
  @Get()
  async screen(@CurrentUser() user: RequestUser): Promise<MoneyScreen> {
    const driverId = await this.drivers.requireDriverId(user.sub);
    return this.money.getMoneyScreen(driverId);
  }
}
