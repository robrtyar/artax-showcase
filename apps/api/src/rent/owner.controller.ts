import { Controller, Get, Param, Query } from '@nestjs/common';
import { DomainError, ErrorCode } from '@artax/shared';

import { CurrentUser, Roles, type RequestUser } from '../auth/auth.types';
import { PrismaService } from '../common/prisma.service';
import { RentService } from './rent.service';

/**
 * Кабинет владельца машины: тот же бот, отдельная роль (раздел 8 ТЗ).
 * Владелец видит только свои машины — проверка в requireOwnerId, а не на клиенте.
 */
@Controller('owner')
@Roles('CAR_OWNER')
export class OwnerController {
  constructor(
    private readonly rent: RentService,
    private readonly prisma: PrismaService,
  ) {}

  private async requireOwnerId(userId: string): Promise<string> {
    const owner = await this.prisma.carOwner.findUnique({
      where: { userId },
      select: { id: true },
    });
    if (!owner) throw new DomainError(ErrorCode.FORBIDDEN, 'Профиль владельца машины не найден');
    return owner.id;
  }

  @Get('overview')
  async overview(@CurrentUser() user: RequestUser) {
    return this.rent.getOwnerOverview(await this.requireOwnerId(user.sub));
  }

  /** По дням: был ли водитель на линии, сколько часов и заказов. */
  @Get('cars/:carId/days')
  async days(
    @CurrentUser() user: RequestUser,
    @Param('carId') carId: string,
    @Query('days') days?: string,
  ) {
    const ownerId = await this.requireOwnerId(user.sub);
    const span = Math.min(Math.max(Number(days) || 14, 1), 90);
    const to = new Date();
    const from = new Date(to.getTime() - span * 86_400_000);
    return this.rent.getOwnerCarDays(ownerId, carId, from, to);
  }
}
