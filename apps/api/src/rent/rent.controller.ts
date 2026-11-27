import { Body, Controller, Get, Post } from '@nestjs/common';
import { payRentSchema, type PayRentRequest, type RentScreen } from '@artax/shared';

import { ClientIp, CurrentUser, Roles, type RequestUser } from '../auth/auth.types';
import { zodBody } from '../common/zod.pipe';
import { DriversService } from '../drivers/drivers.service';
import { RentService } from './rent.service';

/** Экран «Аренда» у водителя с договором (раздел 8 ТЗ). */
@Controller('rent')
@Roles('DRIVER')
export class RentController {
  constructor(
    private readonly rent: RentService,
    private readonly drivers: DriversService,
  ) {}

  @Get()
  async screen(@CurrentUser() user: RequestUser): Promise<RentScreen | null> {
    const driverId = await this.drivers.requireDriverId(user.sub);
    return this.rent.getRentScreen(driverId);
  }

  /** Оплата кнопкой: вся сумма или часть, списание с баланса во Fleet. */
  @Post('pay')
  async pay(
    @CurrentUser() user: RequestUser,
    @Body(zodBody(payRentSchema)) body: PayRentRequest,
    @ClientIp() ip?: string,
  ) {
    const driverId = await this.drivers.requireDriverId(user.sub);
    return this.rent.pay({
      driverId,
      invoiceId: body.invoiceId,
      amount: body.amount,
      idempotencyKey: body.idempotencyKey,
      ip,
    });
  }
}
