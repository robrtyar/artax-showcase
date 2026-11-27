import { Body, Controller, Get, Param, Post } from '@nestjs/common';
import { z } from 'zod';

import { ClientIp, CurrentUser, Roles, type RequestUser } from '../auth/auth.types';
import { IdempotencyService } from '../common/idempotency.service';
import { zodBody } from '../common/zod.pipe';
import { RatingService } from './rating.service';

/** Раздел «Рейтинг» в админке: итоги недели и подтверждение наград. */
@Controller('admin/rating')
@Roles('OPERATOR', 'PARK_OWNER')
export class AdminRatingController {
  constructor(
    private readonly rating: RatingService,
    private readonly idempotency: IdempotencyService,
  ) {}

  private actor(user: RequestUser, ip?: string) {
    return { id: user.sub, name: user.name ?? user.sub, ip };
  }

  @Get('periods')
  async periods() {
    return this.rating.listPeriods();
  }

  @Get('periods/:id/results')
  async results(@Param('id') id: string) {
    return this.rating.listResults(id);
  }

  /** Подтверждение награды перечисляет бонус во Fleet — это движение денег. */
  @Post('results/:id/approve')
  async approve(
    @Param('id') id: string,
    @CurrentUser() user: RequestUser,
    @Body(zodBody(z.object({ idempotencyKey: z.string().trim().min(8).max(120) }))) body: { idempotencyKey: string },
    @ClientIp() ip?: string,
  ) {
    return this.idempotency.run({
      scope: 'admin.rating.approve',
      key: body.idempotencyKey,
      request: { id },
      handler: () => this.rating.approveAward(id, this.actor(user, ip)),
    });
  }

  @Post('results/:id/reject')
  async reject(
    @Param('id') id: string,
    @CurrentUser() user: RequestUser,
    @Body(zodBody(z.object({ reason: z.string().trim().min(3).max(500) }))) body: { reason: string },
    @ClientIp() ip?: string,
  ) {
    await this.rating.rejectAward(id, body.reason, this.actor(user, ip));
    return { ok: true as const };
  }
}
