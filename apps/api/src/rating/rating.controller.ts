import { Controller, Get, Query } from '@nestjs/common';

import { CurrentUser, Roles, type RequestUser } from '../auth/auth.types';
import { DriversService } from '../drivers/drivers.service';
import { RatingService } from './rating.service';

/** Экран «Рейтинг» (раздел 7 ТЗ). */
@Controller('rating')
@Roles('DRIVER')
export class RatingController {
  constructor(
    private readonly rating: RatingService,
    private readonly drivers: DriversService,
  ) {}

  @Get()
  async screen(
    @CurrentUser() user: RequestUser,
    @Query('nomination') nomination?: string,
    @Query('league') league?: string,
  ) {
    const driverId = await this.drivers.requireDriverId(user.sub);
    return this.rating.getRatingScreen({ driverId, nomination, league });
  }

  /** Архив прошлых недель и награды водителя. */
  @Get('archive')
  async archive(@CurrentUser() user: RequestUser) {
    const driverId = await this.drivers.requireDriverId(user.sub);
    return this.rating.getArchive(driverId);
  }
}
