import { Body, Controller, Get, Param, Post } from '@nestjs/common';
import { BonusUsage } from '@prisma/client';
import { z } from 'zod';

import { ClientIp, CurrentUser, Roles, type RequestUser } from '../auth/auth.types';
import { IdempotencyService } from '../common/idempotency.service';
import { zodBody } from '../common/zod.pipe';
import { BonusesService } from './bonuses.service';

/** Раздел «Бонусы» в админке (раздел 9 ТЗ). */
@Controller('admin/bonuses')
@Roles('OPERATOR', 'PARK_OWNER')
export class AdminBonusesController {
  constructor(
    private readonly bonuses: BonusesService,
    private readonly idempotency: IdempotencyService,
  ) {}

  private actor(user: RequestUser, ip?: string) {
    return { id: user.sub, name: user.name ?? user.sub, ip };
  }

  @Get()
  async list() {
    return this.bonuses.listForReview();
  }

  /**
   * Перечисление во Fleet — именно этот шаг делает бонус деньгами,
   * поэтому он идёт через ключ идемпотентности.
   */
  @Post(':id/transfer')
  async transfer(
    @Param('id') id: string,
    @CurrentUser() user: RequestUser,
    @Body(zodBody(z.object({ idempotencyKey: z.string().trim().min(8).max(120) }))) body: { idempotencyKey: string },
    @ClientIp() ip?: string,
  ) {
    return this.idempotency.run({
      scope: 'admin.bonus.transfer',
      key: body.idempotencyKey,
      request: { id },
      handler: () => this.bonuses.transferToFleet(id, this.actor(user, ip)),
    });
  }

  @Post(':id/cancel')
  async cancel(
    @Param('id') id: string,
    @CurrentUser() user: RequestUser,
    @Body(zodBody(z.object({ reason: z.string().trim().min(3).max(500) }))) body: { reason: string },
    @ClientIp() ip?: string,
  ) {
    await this.bonuses.cancel(id, body.reason, this.actor(user, ip));
    return { ok: true as const };
  }

  /** Ручное начисление с комментарием: «только на комиссии» или «можно вывести». */
  @Post('manual')
  async manual(
    @CurrentUser() user: RequestUser,
    @Body(
      zodBody(
        z.object({
          driverId: z.string(),
          amount: z.number().int().min(1),
          usage: z.enum(['COMMISSION_ONLY', 'WITHDRAWABLE']),
          reason: z.string().trim().min(3).max(500),
        }),
      ),
    )
    body: { driverId: string; amount: number; usage: string; reason: string },
    @ClientIp() ip?: string,
  ) {
    return this.bonuses.grantManual({
      driverId: body.driverId,
      amount: body.amount,
      usage: body.usage === 'COMMISSION_ONLY' ? BonusUsage.COMMISSION_ONLY : BonusUsage.WITHDRAWABLE,
      reason: body.reason,
      actor: this.actor(user, ip),
    });
  }
}
