import { Injectable, Logger } from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import { DomainError, ErrorCode, type AuthResponse, type Locale, type Role } from '@artax/shared';
import { AuditActorType } from '@prisma/client';
import { randomInt } from 'node:crypto';

import { AuditAction, AuditService } from '../common/audit.service';
import { CryptoService, normalizePhone } from '../common/crypto.service';
import { PrismaService } from '../common/prisma.service';
import { BotService } from '../notifications/bot.service';
import { I18nService } from '../notifications/i18n.service';
import { AuthService } from './auth.service';
import type { SessionPayload } from './auth.types';

/** Сколько живёт код. Хватает, чтобы переключиться в Telegram и обратно. */
const CODE_TTL_MS = 5 * 60_000;
/** Неверных попыток на один код. Шесть цифр за пять попыток не подобрать. */
const MAX_ATTEMPTS = 5;
/** Не чаще одного кода в минуту на номер — иначе бот превращается в спамера. */
const RESEND_AFTER_MS = 60_000;
/** Не больше пяти кодов в час на номер и двадцати — с одного адреса. */
const MAX_CODES_PER_PHONE_HOUR = 5;
const MAX_CODES_PER_IP_HOUR = 20;

/**
 * Вход на сайт приложения — для тех, кто хочет иконку на рабочем столе,
 * а не мини-апп внутри Telegram.
 *
 * SMS нет: код присылает наш бот в Telegram, туда, где номер уже подтверждён
 * самим Telegram (кнопка «Поделиться номером»). Значит, войти по номеру может
 * только тот, у кого в руках этот Telegram, — так же, как в мини-аппе.
 *
 * Отвечаем одинаково, есть такой номер у нас или нет: иначе форма
 * превратилась бы в справочную «работает ли этот человек в парке».
 */
@Injectable()
export class WebLoginService {
  private readonly logger = new Logger(WebLoginService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly jwt: JwtService,
    private readonly crypto: CryptoService,
    private readonly audit: AuditService,
    private readonly bot: BotService,
    private readonly i18n: I18nService,
    private readonly auth: AuthService,
  ) {}

  async requestCode(rawPhone: string, ip?: string): Promise<{ sent: true }> {
    const phone = this.parsePhone(rawPhone);
    const hourAgo = new Date(Date.now() - 3_600_000);

    if (ip) {
      const fromIp = await this.prisma.webLoginCode.count({ where: { ip, createdAt: { gte: hourAgo } } });
      if (fromIp >= MAX_CODES_PER_IP_HOUR) {
        throw new DomainError(ErrorCode.RATE_LIMITED, 'Слишком много запросов кода');
      }
    }

    const user = await this.findUser(phone);
    // Номера нет — молча отвечаем тем же «отправлено»: см. комментарий к классу.
    if (!user) return { sent: true };

    const recent = await this.prisma.webLoginCode.findMany({
      where: { userId: user.id, createdAt: { gte: hourAgo } },
      orderBy: { createdAt: 'desc' },
      select: { createdAt: true },
    });
    if (recent.length >= MAX_CODES_PER_PHONE_HOUR) {
      throw new DomainError(ErrorCode.RATE_LIMITED, 'Слишком много запросов кода');
    }
    if (recent[0] && Date.now() - recent[0].createdAt.getTime() < RESEND_AFTER_MS) {
      throw new DomainError(ErrorCode.RATE_LIMITED, 'Код уже отправлен, подождите минуту');
    }

    const code = String(randomInt(0, 1_000_000)).padStart(6, '0');
    const row = await this.prisma.webLoginCode.create({
      data: {
        userId: user.id,
        codeHash: 'pending',
        expiresAt: new Date(Date.now() + CODE_TTL_MS),
        ip: ip ?? null,
      },
    });
    // В хэш входит id записи: одинаковые коды у разных людей дают разный хэш.
    await this.prisma.webLoginCode.update({
      where: { id: row.id },
      data: { codeHash: this.hash(row.id, code) },
    });

    const text = this.i18n.t('notifications.webLoginCode', user.locale as Locale, { code });
    const { error } = await this.bot.send(user.telegramId, text);
    if (error) this.logger.warn(`Код входа не доставлен в Telegram: ${error}`);
    return { sent: true };
  }

  async verify(rawPhone: string, rawCode: string, ip?: string): Promise<AuthResponse> {
    const phone = this.parsePhone(rawPhone);
    const code = rawCode.replace(/\D/g, '');
    const invalid = () => new DomainError(ErrorCode.LOGIN_CODE_INVALID, 'Код неверный или устарел');

    const user = await this.findUser(phone);
    if (!user || code.length !== 6) throw invalid();

    // Проверяется только последний код: запросили новый — старый больше не годится.
    const last = await this.prisma.webLoginCode.findFirst({
      where: { userId: user.id },
      orderBy: { createdAt: 'desc' },
    });
    if (!last || last.usedAt || last.expiresAt < new Date() || last.attempts >= MAX_ATTEMPTS) {
      throw invalid();
    }

    if (last.codeHash !== this.hash(last.id, code)) {
      await this.prisma.webLoginCode.update({ where: { id: last.id }, data: { attempts: { increment: 1 } } });
      throw invalid();
    }

    // Гасим атомарно: два одновременных запроса с верным кодом — вход один.
    const used = await this.prisma.webLoginCode.updateMany({
      where: { id: last.id, usedAt: null },
      data: { usedAt: new Date() },
    });
    if (used.count === 0) throw invalid();

    if (user.isBlocked) throw new DomainError(ErrorCode.FORBIDDEN, 'Доступ закрыт');

    await this.auth.attachByPhoneIfPossible(user.id);
    await this.audit.recordStandalone({
      actorType: AuditActorType.DRIVER,
      actorId: user.id,
      action: AuditAction.WEB_LOGIN,
      entityType: 'User',
      entityId: user.id,
      summary: 'Вход на сайт приложения по коду из Telegram',
      ip: ip ?? null,
    });

    return this.issue(user.id, 'web');
  }

  /**
   * Новый токен для уже вошедшего — с текущими правами. На сайте нет
   * initData, чтобы перезайти, а права могут поменяться: водителя привязали
   * по номеру, оператор одобрил анкету.
   */
  async refresh(userId: string): Promise<AuthResponse> {
    const user = await this.prisma.user.findUnique({ where: { id: userId }, select: { isBlocked: true } });
    if (!user) throw new DomainError(ErrorCode.WEB_LOGIN_REQUIRED, 'Нужен вход');
    await this.auth.attachByPhoneIfPossible(userId);
    return this.issue(userId, 'web');
  }

  private async issue(userId: string, kind: SessionPayload['kind']): Promise<AuthResponse> {
    const user = await this.auth.buildSessionUser(userId);
    const payload: SessionPayload = { sub: userId, kind, roles: user.roles as Role[] };
    return { token: await this.jwt.signAsync(payload), user };
  }

  /**
   * Номер подтверждён Telegram'ом у того, кто нажимал «Поделиться номером».
   * Если у номера несколько аккаунтов (сменил Telegram), берём тот, что
   * привязан к водителю, иначе — самый свежий.
   */
  private async findUser(phone: string) {
    const users = await this.prisma.user.findMany({
      where: { phoneHash: this.crypto.blindIndex(phone) },
      select: { id: true, telegramId: true, locale: true, isBlocked: true, driver: { select: { id: true } } },
      orderBy: { updatedAt: 'desc' },
      take: 5,
    });
    const found = users.find((u) => u.driver) ?? users[0];
    if (found) return found;

    // Ввели номер из Fleet или номер для входа, а Telegram водителя на
    // другом номере: код уходит в тот Telegram, что привязан к водителю.
    const hash = this.crypto.blindIndex(phone);
    const driver = await this.prisma.driver.findFirst({
      where: { OR: [{ phoneHash: hash }, { loginPhoneHash: hash }], userId: { not: null } },
      select: {
        user: { select: { id: true, telegramId: true, locale: true, isBlocked: true, driver: { select: { id: true } } } },
      },
    });
    return driver?.user ?? null;
  }

  private parsePhone(raw: string): string {
    const phone = normalizePhone(raw);
    if (phone.replace(/\D/g, '').length < 8) {
      throw new DomainError(ErrorCode.VALIDATION_FAILED, 'Проверьте номер телефона');
    }
    return phone;
  }

  private hash(id: string, code: string): string {
    return this.crypto.blindIndex(`web-login:${id}:${code}`);
  }
}
