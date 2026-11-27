import { Body, Controller, Get, Param, Post } from '@nestjs/common';
import { z } from 'zod';

import { ClientIp, CurrentUser, Roles, type RequestUser } from '../auth/auth.types';
import { zodBody } from '../common/zod.pipe';
import { ReferralsService } from './referrals.service';

/**
 * Раздел «Рефералы» в админке: связки «пригласивший — друг» с подсветкой
 * совпадений, подтверждение или отклонение (раздел 9 ТЗ).
 */
@Controller('admin/referrals')
@Roles('OPERATOR', 'PARK_OWNER')
export class AdminReferralsController {
  constructor(private readonly referrals: ReferralsService) {}

  private actor(user: RequestUser, ip?: string) {
    return { id: user.sub, name: user.name ?? user.sub, ip };
  }

  @Get()
  async list() {
    return this.referrals.listForAdmin();
  }

  @Get('report')
  async report() {
    return this.referrals.costReport();
  }

  @Post(':id/approve')
  async approve(@Param('id') id: string, @CurrentUser() user: RequestUser, @ClientIp() ip?: string) {
    await this.referrals.approve(id, this.actor(user, ip));
    return { ok: true as const };
  }

  @Post(':id/block')
  async block(
    @Param('id') id: string,
    @CurrentUser() user: RequestUser,
    @Body(zodBody(z.object({ reason: z.string().trim().min(3).max(500) }))) body: { reason: string },
    @ClientIp() ip?: string,
  ) {
    await this.referrals.block(id, body.reason, this.actor(user, ip));
    return { ok: true as const };
  }
}
