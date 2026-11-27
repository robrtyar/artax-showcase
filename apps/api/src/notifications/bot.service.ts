import { Inject, Injectable, Logger, OnModuleInit } from '@nestjs/common';
import { Bot, type Context } from 'grammy';

import { ENV, type AppEnv } from '../common/env';
import { PrismaService } from '../common/prisma.service';
import { I18nService } from './i18n.service';

/**
 * Бот парка: открывает mini app и доставляет уведомления.
 *
 * Здесь же ловится реферальный код из ссылки вида t.me/<bot>?start=ABC123 —
 * код сохраняется при первом открытии бота, ещё до регистрации (пункт ТЗ 6.1).
 */
@Injectable()
export class BotService implements OnModuleInit {
  private readonly logger = new Logger(BotService.name);
  private bot: Bot | null = null;

  constructor(
    @Inject(ENV) private readonly env: AppEnv,
    private readonly prisma: PrismaService,
    private readonly i18n: I18nService,
  ) {}

  async onModuleInit(): Promise<void> {
    if (!this.env.TELEGRAM_BOT_TOKEN) {
      this.logger.warn('TELEGRAM_BOT_TOKEN не задан — бот не запущен');
      return;
    }
    this.bot = new Bot(this.env.TELEGRAM_BOT_TOKEN);
    this.registerHandlers(this.bot);

    // В разработке удобнее long polling, в production — вебхук,
    // который подключается отдельным эндпоинтом.
    if (this.env.NODE_ENV === 'development') {
      void this.bot.start({ onStart: () => this.logger.log('Бот запущен (long polling)') });
    } else {
      await this.bot.init();
      await this.ensureWebhook();
    }
  }

  /**
   * Подписывает бота на свой же вебхук. Делается кодом, а не руками через
   * curl: иначе токен попадает в историю команд, а после переезда сервиса
   * на другой адрес апдейты молча уходят в никуда — вход перестаёт работать,
   * и понять это можно только по жалобам водителей.
   */
  private async ensureWebhook(): Promise<void> {
    if (!this.bot) return;
    const url = `${this.env.API_PUBLIC_URL.replace(/\/+$/, '')}/api/telegram/webhook`;
    try {
      await this.bot.api.setWebhook(url, {
        secret_token: this.env.TELEGRAM_WEBHOOK_SECRET,
        // Лишние типы апдейтов не нужны: меньше запросов — дольше живёт
        // бесплатный тариф, да и обрабатывать их всё равно нечем.
        allowed_updates: ['message', 'callback_query'],
      });
      this.logger.log(`Вебхук установлен: ${url}`);
    } catch (e) {
      // Падать нельзя: без бота приложение всё равно отвечает админке,
      // а причина (например, адрес ещё не поднялся) видна в логе.
      this.logger.error(`Не удалось установить вебхук на ${url}: ${(e as Error).message}`);
    }
  }

  /**
   * Обработчик подтверждённого номера. Регистрируется службой входа, чтобы
   * бот не зависел от неё напрямую и не возникло кольца зависимостей.
   */
  private contactHandler: ((telegramId: bigint, phone: string) => Promise<string>) | null = null;

  onVerifiedContact(handler: (telegramId: bigint, phone: string) => Promise<string>): void {
    this.contactHandler = handler;
  }

  /**
   * Просит у водителя номер кнопкой Telegram. Именно кнопкой: только так
   * Telegram подтверждает, что номер принадлежит этому аккаунту.
   */
  async requestPhone(telegramId: bigint): Promise<boolean> {
    if (!this.bot) return false;
    try {
      await this.bot.api.sendMessage(
        Number(telegramId),
        'Нажмите кнопку ниже, чтобы подтвердить номер телефона. ' +
          'Вводить его вручную нельзя — так мы защищаем профили водителей.',
        {
          reply_markup: {
            keyboard: [[{ text: 'Поделиться номером', request_contact: true }]],
            resize_keyboard: true,
            one_time_keyboard: true,
          },
        },
      );
      return true;
    } catch (e) {
      this.logger.warn(`Не удалось запросить номер: ${(e as Error).message}`);
      return false;
    }
  }

  private registerHandlers(bot: Bot): void {
    /**
     * Контакт от водителя. Telegram разрешает переслать и чужой контакт,
     * поэтому принимаем номер, только если contact.user_id совпадает
     * с отправителем — иначе это чужой телефон.
     */
    bot.on('message:contact', async (ctx) => {
      const contact = ctx.message.contact;
      const fromId = ctx.from?.id;

      if (!fromId || contact.user_id !== fromId) {
        await ctx.reply(
          'Это чужой контакт. Нажмите кнопку «Поделиться номером» — ' +
            'она отправляет именно ваш номер.',
        );
        return;
      }

      if (!this.contactHandler) {
        await ctx.reply('Сервис временно недоступен, попробуйте позже.');
        return;
      }

      const reply = await this.contactHandler(BigInt(fromId), contact.phone_number);
      await ctx.reply(reply, {
        reply_markup: {
          inline_keyboard: [[{ text: 'Открыть', web_app: { url: this.env.MINIAPP_URL } }]],
        },
      });
    });

    bot.command('start', async (ctx: Context) => {
      const payload = ctx.message?.text?.split(' ')[1]?.trim();
      const telegramId = ctx.from?.id;

      if (telegramId && payload) {
        const code = payload.toUpperCase().slice(0, 32);
        const existing = await this.prisma.referralCodeClaim.findUnique({
          where: { telegramId: BigInt(telegramId) },
        });
        // Код можно сменить только до первого заказа — потом claim заблокирован.
        if (!existing?.lockedAt) {
          await this.prisma.referralCodeClaim.upsert({
            where: { telegramId: BigInt(telegramId) },
            create: { telegramId: BigInt(telegramId), code },
            update: { code },
          });
        }
      }

      await ctx.reply('ARTAX', {
        reply_markup: {
          inline_keyboard: [[{ text: 'Открыть', web_app: { url: this.env.MINIAPP_URL } }]],
        },
      });
    });
  }

  /** Отправка уведомления. Ошибка доставки не ломает бизнес-операцию. */
  async send(telegramId: bigint, text: string): Promise<{ messageId: bigint | null; error: string | null }> {
    if (!this.bot) return { messageId: null, error: 'Бот не настроен' };
    try {
      const msg = await this.bot.api.sendMessage(Number(telegramId), text);
      return { messageId: BigInt(msg.message_id), error: null };
    } catch (e) {
      const error = (e as Error).message;
      this.logger.warn(`Не доставлено в Telegram: ${error}`);
      return { messageId: null, error };
    }
  }

  /** Обработка апдейта из вебхука. */
  async handleUpdate(update: unknown): Promise<void> {
    if (!this.bot) return;
    await this.bot.handleUpdate(update as never);
  }

  get isReady(): boolean {
    return this.bot !== null;
  }
}
