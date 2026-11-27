import { Body, Controller, Headers, Inject, Post } from '@nestjs/common';
import { DomainError, ErrorCode } from '@artax/shared';

import { Public } from './auth/auth.types';
import { ENV, type AppEnv } from './common/env';
import { BotService } from './notifications/bot.service';

@Controller('telegram')
export class TelegramWebhookController {
  constructor(
    private readonly bot: BotService,
    @Inject(ENV) private readonly env: AppEnv,
  ) {}

  /**
   * Вебхук бота. Telegram присылает секрет в заголовке — проверяем его,
   * иначе кто угодно смог бы слать нам апдейты.
   */
  @Public()
  @Post('webhook')
  async webhook(
    @Body() update: unknown,
    @Headers('x-telegram-bot-api-secret-token') secret?: string,
  ): Promise<{ ok: true }> {
    if (!this.env.TELEGRAM_WEBHOOK_SECRET || secret !== this.env.TELEGRAM_WEBHOOK_SECRET) {
      throw new DomainError(ErrorCode.FORBIDDEN, 'Неверный секрет вебхука');
    }
    await this.bot.handleUpdate(update);
    return { ok: true };
  }
}
