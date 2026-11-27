import { Global, Module } from '@nestjs/common';

import { ENV, type AppEnv } from '../common/env';
import { FleetService } from './fleet.service';
import { FLEET_PROVIDER } from './fleet.types';
import { MockFleetProvider } from './mock-fleet.provider';
import { YandexFleetProvider } from './yandex-fleet.provider';

/**
 * Какой провайдер подставить, решает FLEET_PROVIDER в конфигурации.
 * Весь остальной код про это не знает — он работает с интерфейсом FleetProvider.
 */
@Global()
@Module({
  providers: [
    MockFleetProvider,
    YandexFleetProvider,
    {
      provide: FLEET_PROVIDER,
      inject: [ENV, MockFleetProvider, YandexFleetProvider],
      useFactory: (env: AppEnv, mock: MockFleetProvider, yandex: YandexFleetProvider) =>
        env.FLEET_PROVIDER === 'yandex' ? yandex : mock,
    },
    FleetService,
  ],
  exports: [FleetService, FLEET_PROVIDER],
})
export class FleetModule {}
