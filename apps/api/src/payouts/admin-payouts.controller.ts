import { Body, Controller, Get, Param, Post, Query } from '@nestjs/common';
import { PayoutStatus } from '@prisma/client';
import { z } from 'zod';

import { ClientIp, CurrentUser, Roles, type RequestUser } from '../auth/auth.types';
import { IdempotencyService } from '../common/idempotency.service';
import { PrismaService } from '../common/prisma.service';
import { zodBody } from '../common/zod.pipe';
import { PayoutsService } from './payouts.service';
import { MoneyService, startOfYerevanDay } from '../money/money.service';

/** Очередь выплат для оператора (раздел 9 ТЗ). */
@Controller('admin/payouts')
@Roles('OPERATOR', 'PARK_OWNER')
export class AdminPayoutsController {
  constructor(
    private readonly payouts: PayoutsService,
    private readonly prisma: PrismaService,
    private readonly idempotency: IdempotencyService,
    private readonly money: MoneyService,
  ) {}

  /** Сколько водителю можно перевести прямо сейчас — для формы выплаты в админке. */
  @Get('available/:driverId')
  async available(@Param('driverId') driverId: string) {
    const [availability, account] = await Promise.all([
      this.money.getAvailability(driverId, { forceRefresh: true }),
      this.prisma.payoutAccount.findFirst({
        where: { driverId, isActive: true },
        select: { accountMasked: true, provider: true },
      }),
    ]);
    return {
      available: availability.available,
      fleetBalance: availability.breakdown.fleetBalance,
      bonusesHeldInFleet: availability.breakdown.bonusesHeldInFleet,
      pendingPayouts: availability.breakdown.pendingPayouts,
      account,
    };
  }

  /**
   * Перевод водителю из админки: сумма — и сразу отправка, как «Подтвердить».
   * Ключ идемпотентности — от формы: двойное нажатие не переведёт дважды.
   */
  @Post('send')
  async send(
    @CurrentUser() user: RequestUser,
    @Body(
      zodBody(
        z.object({
          driverId: z.string().min(1),
          amount: z.number().int().positive(),
          idempotencyKey: z.string().trim().min(8).max(100),
        }),
      ),
    )
    body: { driverId: string; amount: number; idempotencyKey: string },
    @ClientIp() ip?: string,
  ) {
    return this.payouts.createRequest({
      driverId: body.driverId,
      amount: body.amount,
      idempotencyKey: `admin:${body.idempotencyKey}`,
      ip,
      admin: { id: user.sub, name: user.name ?? user.sub },
    });
  }

  @Get()
  async queue(@Query('status') status?: string) {
    const where =
      status && status in PayoutStatus
        ? { status: status as PayoutStatus }
        : { status: { in: [PayoutStatus.NEW, PayoutStatus.IN_PROGRESS] } };

    const rows = await this.prisma.payout.findMany({
      where,
      orderBy: { createdAt: 'asc' },
      take: 200,
      include: {
        driver: { select: { id: true, firstName: true, lastName: true, phone: true, lastBalance: true } },
        payoutAccount: { select: { accountMasked: true, provider: true } },
      },
    });

    // Сумма выплат за день — показывается оператору над очередью.
    const since = startOfYerevanDay();
    const today = await this.prisma.payout.aggregate({
      where: { status: PayoutStatus.PAID, paidAt: { gte: since } },
      _sum: { amount: true },
      _count: true,
    });

    return {
      items: rows,
      today: { amount: today._sum.amount ?? 0, count: today._count ?? 0 },
    };
  }

  @Post(':id/take')
  async take(@Param('id') id: string, @CurrentUser() user: RequestUser, @ClientIp() ip?: string) {
    await this.payouts.take(id, { id: user.sub, name: user.name ?? user.sub }, ip);
    return { ok: true as const };
  }

  /**
   * «Выплачено». Ключ идемпотентности обязателен: повторное нажатие или
   * обрыв связи не должны списать деньги дважды.
   */
  @Post(':id/paid')
  async paid(
    @Param('id') id: string,
    @CurrentUser() user: RequestUser,
    @Body(zodBody(z.object({ idempotencyKey: z.string().trim().min(8).max(120) }))) body: { idempotencyKey: string },
    @ClientIp() ip?: string,
  ) {
    return this.idempotency.run({
      scope: 'admin.payout.paid',
      key: body.idempotencyKey,
      request: { id },
      handler: () => this.payouts.markPaid(id, { id: user.sub, name: user.name ?? user.sub }, { ip }),
    });
  }

  /**
   * Ответ по переводу: оператор сверился с кабинетом Idram.
   * «sent» — деньги дошли, закрываем заявку без второго перевода;
   * «not_sent» — перевода нет, заявку можно выплатить заново или отклонить.
   */
  @Post(':id/transfer-outcome')
  async transferOutcome(
    @Param('id') id: string,
    @CurrentUser() user: RequestUser,
    @Body(zodBody(z.object({ outcome: z.enum(['sent', 'not_sent']) }))) body: { outcome: 'sent' | 'not_sent' },
    @ClientIp() ip?: string,
  ) {
    const admin = { id: user.sub, name: user.name ?? user.sub };
    if (body.outcome === 'sent') {
      return this.payouts.markPaid(id, admin, { ip, transferConfirmed: true });
    }
    await this.payouts.transferNotSent(id, admin, ip);
    return { ok: true as const };
  }

  @Post(':id/reject')
  async reject(
    @Param('id') id: string,
    @CurrentUser() user: RequestUser,
    @Body(zodBody(z.object({ reason: z.string().trim().min(3).max(500) }))) body: { reason: string },
    @ClientIp() ip?: string,
  ) {
    await this.payouts.reject(id, body.reason, { id: user.sub, name: user.name ?? user.sub }, ip);
    return { ok: true as const };
  }
}
