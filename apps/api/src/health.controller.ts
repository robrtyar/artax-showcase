import { Controller, Get, Inject } from '@nestjs/common';

import { Public } from './auth/auth.types';
import { ENV, type AppEnv } from './common/env';
import { PrismaService } from './common/prisma.service';
import { FleetService } from './fleet/fleet.service';

@Controller('health')
export class HealthController {
  constructor(
    private readonly prisma: PrismaService,
    private readonly fleet: FleetService,
    @Inject(ENV) private readonly env: AppEnv,
  ) {}

  /** Для мониторинга и nginx. Секретов и персональных данных не отдаёт. */
  @Public()
  @Get()
  async health() {
    const dbOk = await this.prisma
      .$queryRaw`SELECT 1`
      .then(() => true)
      .catch(() => false);

    return {
      ok: dbOk,
      db: dbOk,
      fleetProvider: this.fleet.providerName,
      // Видно снаружи, что новая версия поднялась с переводами через Idram.
      payoutProvider: this.env.PAYOUT_PROVIDER,
      fleetSilentMinutes: await this.fleet.minutesSinceLastSuccess(),
      time: new Date().toISOString(),
    };
  }
}
