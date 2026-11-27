import { Module } from '@nestjs/common';
import { APP_GUARD } from '@nestjs/core';
import { ThrottlerModule } from '@nestjs/throttler';

import { ClientThrottlerGuard } from './common/client-throttler.guard';
import { AdminModule } from './admin/admin.module';
import { AuthGuard } from './auth/auth.guard';
import { AuthModule } from './auth/auth.module';
import { BonusesModule } from './bonuses/bonuses.module';
import { CommonModule } from './common/common.module';
import { DriversModule } from './drivers/drivers.module';
import { FleetModule } from './fleet/fleet.module';
import { HealthController } from './health.controller';
import { JobsModule } from './jobs/jobs.module';
import { ListingsModule } from './listings/listings.module';
import { MoneyModule } from './money/money.module';
import { NotificationsModule } from './notifications/notifications.module';
import { PayoutsModule } from './payouts/payouts.module';
import { RaceModule } from './race/race.module';
import { RatingModule } from './rating/rating.module';
import { ReferralsModule } from './referrals/referrals.module';
import { RentModule } from './rent/rent.module';
import { SettingsModule } from './settings/settings.module';
import { TelegramWebhookController } from './telegram-webhook.controller';

@Module({
  imports: [
    CommonModule,
    SettingsModule,
    FleetModule,
    NotificationsModule,
    AuthModule,
    DriversModule,
    MoneyModule,
    PayoutsModule,
    RentModule,
    ListingsModule,
    BonusesModule,
    ReferralsModule,
    RatingModule,
    RaceModule,
    AdminModule,
    JobsModule,
    // Защита от перебора: вход и заявки на выплату не должны дёргаться пачками.
    ThrottlerModule.forRoot([{ ttl: 60_000, limit: 120 }]),
  ],
  controllers: [HealthController, TelegramWebhookController],
  providers: [
    { provide: APP_GUARD, useClass: AuthGuard },
    { provide: APP_GUARD, useClass: ClientThrottlerGuard },
  ],
})
export class AppModule {}
