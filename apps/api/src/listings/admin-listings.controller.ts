import { Body, Controller, Get, Param, Post, Query } from '@nestjs/common';
import { z } from 'zod';

import { ClientIp, CurrentUser, Roles, type RequestUser } from '../auth/auth.types';
import { zodBody } from '../common/zod.pipe';
import { ListingsService } from './listings.service';

/**
 * Доска в админке. Объявления публикуются сразу, без проверки: иначе оператор
 * становится узким местом, и доска, на которую надеются привлечь водителей,
 * просто не наполнится. Оператор разбирает жалобы и убирает мусор задним числом.
 */
@Controller('admin/listings')
@Roles('OPERATOR', 'PARK_OWNER')
export class AdminListingsController {
  constructor(private readonly listings: ListingsService) {}

  private actor(user: RequestUser, ip?: string) {
    return { id: user.sub, name: user.name ?? user.sub, ip };
  }

  @Get()
  async list(@Query('reported') reported?: string) {
    return this.listings.listForAdmin({ onlyReported: reported === '1' });
  }

  @Post(':id/hide')
  async hide(
    @Param('id') id: string,
    @CurrentUser() user: RequestUser,
    @Body(zodBody(z.object({ reason: z.string().trim().min(3).max(300) })))
    body: { reason: string },
    @ClientIp() ip?: string,
  ) {
    return this.listings.hide(id, body.reason, this.actor(user, ip));
  }

  @Post(':id/restore')
  async restore(@Param('id') id: string, @CurrentUser() user: RequestUser, @ClientIp() ip?: string) {
    return this.listings.restore(id, this.actor(user, ip));
  }
}
