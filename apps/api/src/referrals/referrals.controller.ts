import { Controller, Get } from '@nestjs/common';

import { CurrentUser, Roles, type RequestUser } from '../auth/auth.types';
import { DriversService } from '../drivers/drivers.service';
import { ReferralsService } from './referrals.service';

/** Экран «Друзья» (раздел 6 ТЗ). */
@Controller('referrals')
@Roles('DRIVER')
export class ReferralsController {
  constructor(
    private readonly referrals: ReferralsService,
    private readonly drivers: DriversService,
  ) {}

  @Get('me')
  async me(@CurrentUser() user: RequestUser) {
    const driverId = await this.drivers.requireDriverId(user.sub);
    return this.referrals.getFriendsScreen(driverId);
  }
}
