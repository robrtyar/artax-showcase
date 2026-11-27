import { Global, Module } from '@nestjs/common';

import { BotService } from './bot.service';
import { I18nService } from './i18n.service';
import { NotificationsService } from './notifications.service';

@Global()
@Module({
  providers: [I18nService, BotService, NotificationsService],
  exports: [I18nService, BotService, NotificationsService],
})
export class NotificationsModule {}
