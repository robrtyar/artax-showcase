import { Body, Controller, Get, Param, Post } from '@nestjs/common';
import { z } from 'zod';

import { ClientIp, CurrentUser, Roles, type RequestUser } from '../auth/auth.types';
import { zodBody } from '../common/zod.pipe';
import { RaceService } from './race.service';

/** Раздел «Гонка» в админке: отобранные, их ответы, дата, место и видео. */
@Controller('admin/race')
@Roles('OPERATOR', 'PARK_OWNER')
export class AdminRaceController {
  constructor(private readonly race: RaceService) {}

  @Get()
  async list() {
    return this.race.listRaces();
  }

  @Post(':id')
  async update(
    @Param('id') id: string,
    @CurrentUser() user: RequestUser,
    @Body(
      zodBody(
        z.object({
          heldAt: z.string().optional(),
          place: z.string().trim().max(200).optional(),
          videoUrl: z.string().url().optional(),
          winnerDriverId: z.string().optional(),
        }),
      ),
    )
    body: { heldAt?: string; place?: string; videoUrl?: string; winnerDriverId?: string },
    @ClientIp() ip?: string,
  ) {
    await this.race.updateRace(id, body, { id: user.sub, name: user.name ?? user.sub, ip });
    return { ok: true as const };
  }

  /** Финал среди победителей месяцев — собирается вручную раз в квартал. */
  @Post('quarter-final')
  @Roles('PARK_OWNER')
  async quarterFinal() {
    return this.race.createQuarterFinal();
  }
}
