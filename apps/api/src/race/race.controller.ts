import { Body, Controller, Get, Post } from '@nestjs/common';
import { z } from 'zod';

import { ClientIp, CurrentUser, Roles, type RequestUser } from '../auth/auth.types';
import { zodBody } from '../common/zod.pipe';
import { DriversService } from '../drivers/drivers.service';
import { RaceService } from './race.service';

/** Блок «Гонка месяца» на экране рейтинга (раздел 7 ТЗ). */
@Controller('race')
@Roles('DRIVER')
export class RaceController {
  constructor(
    private readonly race: RaceService,
    private readonly drivers: DriversService,
  ) {}

  @Get()
  async block(@CurrentUser() user: RequestUser) {
    const driverId = await this.drivers.requireDriverId(user.sub);
    return this.race.getRaceBlock(driverId);
  }

  /** Значки «Чемпион месяца» для профиля. */
  @Get('badges')
  async badges(@CurrentUser() user: RequestUser) {
    const driverId = await this.drivers.requireDriverId(user.sub);
    return this.race.championBadges(driverId);
  }

  /**
   * Ответ на приглашение. Согласие на съёмку и правила безопасности —
   * отдельная галочка: без неё участие невозможно.
   */
  @Post('respond')
  async respond(
    @CurrentUser() user: RequestUser,
    @Body(zodBody(z.object({ accept: z.boolean(), consent: z.boolean().default(false) })))
    body: { accept: boolean; consent: boolean },
    @ClientIp() ip?: string,
  ) {
    const driverId = await this.drivers.requireDriverId(user.sub);
    return this.race.respond({ driverId, accept: body.accept, consent: body.consent, ip });
  }
}
