import { Body, Controller, Get, Post, Query } from '@nestjs/common';
import { Throttle } from '@nestjs/throttler';
import { carSchema, type CarInput } from '@artax/shared';
import { WalletKind } from '@prisma/client';
import { z } from 'zod';

import { CurrentUser, Roles, type RequestUser } from '../auth/auth.types';
import { zodBody } from '../common/zod.pipe';
import { NotificationsService } from '../notifications/notifications.service';
import { SettingsService } from '../settings/settings.service';
import { CarChangeService } from './car-change.service';
import { DriversService } from './drivers.service';

@Controller('driver')
@Roles('DRIVER')
export class DriversController {
  constructor(
    private readonly drivers: DriversService,
    private readonly notifications: NotificationsService,
    private readonly settings: SettingsService,
    private readonly carChange: CarChangeService,
  ) {}

  @Get('profile')
  async profile(@CurrentUser() user: RequestUser) {
    const driverId = await this.drivers.requireDriverId(user.sub);
    const [profile, operatorPhone] = await Promise.all([
      this.drivers.getProfile(driverId),
      this.settings.get<string>('general.operator_phone'),
    ]);
    // Реквизиты водитель сам не меняет — только звонком оператору.
    // Без номера кнопка «Позвонить» в профиле была бы пустой.
    return { ...profile, operatorPhone: operatorPhone || null };
  }

  /** Водитель сам меняет машину: она заводится во Fleet и закрепляется за ним. */
  @Post('car')
  @Throttle({ default: { limit: 5, ttl: 3_600_000 } })
  async changeCar(@CurrentUser() user: RequestUser, @Body(zodBody(carSchema)) body: CarInput) {
    const driverId = await this.drivers.requireDriverId(user.sub);
    return this.carChange.changeCar(driverId, body);
  }

  /** История: ?wallet=MONEY или ?wallet=BONUS. */
  @Get('history')
  async history(@CurrentUser() user: RequestUser, @Query('wallet') wallet?: string) {
    const driverId = await this.drivers.requireDriverId(user.sub);
    const kind = wallet === 'BONUS' ? WalletKind.BONUS : WalletKind.MONEY;
    return this.drivers.getHistory(driverId, kind);
  }

  /** Переключатели уведомлений. Деньги и аренду выключить нельзя — проверка на сервере. */
  @Post('notifications')
  async notifications_(
    @CurrentUser() user: RequestUser,
    @Body(
      zodBody(
        z.object({
          topic: z.enum(['MONEY', 'RENT', 'BONUS', 'REFERRAL', 'RATING', 'RACE', 'SYSTEM', 'BROADCAST']),
          enabled: z.boolean(),
        }),
      ),
    )
    body: { topic: string; enabled: boolean },
  ) {
    await this.notifications.setPreference(user.sub, body.topic as never, body.enabled);
    return { ok: true as const };
  }
}
