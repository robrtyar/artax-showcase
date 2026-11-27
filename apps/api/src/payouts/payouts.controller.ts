import { Body, Controller, Get, Post } from '@nestjs/common';
import { createPayoutSchema, maskAccount, type CreatePayoutRequest, type Payout } from '@artax/shared';

import { ClientIp, CurrentUser, Roles, type RequestUser } from '../auth/auth.types';
import { zodBody } from '../common/zod.pipe';
import { DriversService } from '../drivers/drivers.service';
import { PayoutsService } from './payouts.service';

@Controller('payouts')
@Roles('DRIVER')
export class PayoutsController {
  constructor(
    private readonly payouts: PayoutsService,
    private readonly drivers: DriversService,
  ) {}

  /** Заявка на выплату. Сумма проверяется заново на сервере. */
  @Post()
  async create(
    @CurrentUser() user: RequestUser,
    @Body(zodBody(createPayoutSchema)) body: CreatePayoutRequest,
    @ClientIp() ip?: string,
  ) {
    const driverId = await this.drivers.requireDriverId(user.sub);
    return this.payouts.createRequest({
      driverId,
      amount: body.amount,
      idempotencyKey: body.idempotencyKey,
      ip,
    });
  }

  @Get()
  async list(@CurrentUser() user: RequestUser): Promise<Payout[]> {
    const driverId = await this.drivers.requireDriverId(user.sub);
    const rows = await this.payouts.listForDriver(driverId);

    return rows.map((p) => ({
      id: p.id,
      amount: p.amount,
      status: p.status,
      source: p.source,
      createdAt: p.createdAt.toISOString(),
      paidAt: p.paidAt?.toISOString() ?? null,
      rejectionReason: p.rejectionReason,
      minutesToPay: p.paidAt
        ? Math.max(0, Math.round((p.paidAt.getTime() - p.createdAt.getTime()) / 60_000))
        : null,
      accountMasked: p.payoutAccount?.accountMasked ?? maskAccount(''),
    }));
  }
}
