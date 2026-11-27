import { Injectable, Logger } from '@nestjs/common';
import { MANDATORY_TOPICS, type Locale, type NotificationTopic } from '@artax/shared';
import { NotificationTopic as PrismaTopic } from '@prisma/client';

import { PrismaService } from '../common/prisma.service';
import { BotService } from './bot.service';
import { I18nService } from './i18n.service';

/**
 * Уведомления приходят от бота парка (раздел 10 ТЗ).
 * Отключить можно всё, кроме денег и аренды — это проверяется здесь,
 * а не на клиенте.
 */
@Injectable()
export class NotificationsService {
  private readonly logger = new Logger(NotificationsService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly bot: BotService,
    private readonly i18n: I18nService,
  ) {}

  async notifyDriver(
    driverId: string,
    topic: NotificationTopic,
    templateKey: string,
    params: Record<string, string | number> = {},
  ): Promise<void> {
    const driver = await this.prisma.driver.findUnique({
      where: { id: driverId },
      select: { userId: true },
    });
    if (!driver?.userId) return;
    await this.notifyUser(driver.userId, topic, templateKey, params);
  }

  async notifyUser(
    userId: string,
    topic: NotificationTopic,
    templateKey: string,
    params: Record<string, string | number> = {},
  ): Promise<void> {
    const user = await this.prisma.user.findUnique({
      where: { id: userId },
      include: { notificationPreferences: { where: { topic: topic as PrismaTopic } } },
    });
    if (!user) return;

    const pref = user.notificationPreferences[0];
    const isMandatory = (MANDATORY_TOPICS as string[]).includes(topic);
    if (!isMandatory && pref && !pref.enabled) return;

    const text = this.i18n.t(templateKey, user.locale as Locale, params);

    const record = await this.prisma.notification.create({
      data: {
        userId,
        topic: topic as PrismaTopic,
        templateKey,
        params: params as never,
      },
    });

    const { messageId, error } = await this.bot.send(user.telegramId, text);
    await this.prisma.notification.update({
      where: { id: record.id },
      data: { sentAt: error ? null : new Date(), telegramMessageId: messageId, error },
    });
  }

  /** Операторам: новая заявка, анкета, привязка, бонус на проверке. */
  async notifyOperators(summary: string, payload: Record<string, unknown> = {}): Promise<void> {
    // Операторы работают в веб-админке, где очереди видны сразу.
    // Тут остаётся точка расширения: телеграм-канал для дежурного оператора.
    this.logger.log(`Оператору: ${summary} ${JSON.stringify(payload)}`);
  }

  /** Уведомление владельцу парка, когда Fleet молчит дольше порога. */
  async notifyParkOwner(templateKey: string, params: Record<string, string | number> = {}): Promise<void> {
    const owners = await this.prisma.user.findMany({
      where: { roles: { some: { role: 'PARK_OWNER' } } },
      select: { id: true },
    });
    for (const o of owners) {
      await this.notifyUser(o.id, 'SYSTEM', templateKey, params);
    }
  }

  /** Всем водителям: включение и выключение режима сбоя. */
  async broadcastToDrivers(
    topic: NotificationTopic,
    templateKey: string,
    params: Record<string, string | number> = {},
  ): Promise<{ sent: number }> {
    const drivers = await this.prisma.driver.findMany({
      where: { status: 'ACTIVE', userId: { not: null } },
      select: { userId: true },
    });
    let sent = 0;
    for (const d of drivers) {
      if (!d.userId) continue;
      await this.notifyUser(d.userId, topic, templateKey, params);
      sent += 1;
    }
    return { sent };
  }

  async setPreference(userId: string, topic: NotificationTopic, enabled: boolean): Promise<void> {
    if ((MANDATORY_TOPICS as string[]).includes(topic) && !enabled) return;
    await this.prisma.notificationPreference.upsert({
      where: { userId_topic: { userId, topic: topic as PrismaTopic } },
      create: { userId, topic: topic as PrismaTopic, enabled },
      update: { enabled },
    });
  }
}
