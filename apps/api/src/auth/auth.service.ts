import { Injectable, Logger, type OnModuleInit } from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import {
  CAR_CATALOG,
  DomainError,
  ErrorCode,
  LOCALES,
  mergeCarCatalog,
  type AuthResponse,
  type Locale,
  type RegistrationRequest,
  type Role,
  type SessionUser,
  type TelegramLinkRequest,
} from '@artax/shared';
import { AuditActorType, ApplicationKind, ApplicationStatus, DriverStatus, Prisma } from '@prisma/client';
import { randomBytes } from 'node:crypto';

import { AuditAction, AuditService } from '../common/audit.service';
import { CryptoService, normalizePhone, normalizePlate } from '../common/crypto.service';
import { PrismaService } from '../common/prisma.service';
import { FleetService } from '../fleet/fleet.service';
import { BotService } from '../notifications/bot.service';
import { ReferralsService } from '../referrals/referrals.service';
import { SettingsService } from '../settings/settings.service';
import { TelegramAuthService } from './telegram.service';
import type { SessionPayload } from './auth.types';

/**
 * Вход и регистрация (раздел 2 ТЗ).
 *
 * Паролей, PIN и SMS нет: личность подтверждает Telegram, а принадлежность
 * профиля во Fleet — либо совпадение номера, либо звонок оператора.
 * Одному профилю во Fleet соответствует один Telegram-аккаунт.
 */
@Injectable()
export class AuthService implements OnModuleInit {
  private readonly logger = new Logger(AuthService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly jwt: JwtService,
    private readonly telegram: TelegramAuthService,
    private readonly fleet: FleetService,
    private readonly crypto: CryptoService,
    private readonly audit: AuditService,
    private readonly settings: SettingsService,
    private readonly referrals: ReferralsService,
    private readonly bot: BotService,
  ) {}

  /** Вход по initData. Создаёт пользователя при первом открытии приложения. */
  async authenticate(initDataRaw: string, startParamFromClient?: string): Promise<AuthResponse> {
    const data = this.telegram.verify(initDataRaw);
    const locale = pickLocale(data.languageCode);

    const user = await this.prisma.user.upsert({
      where: { telegramId: data.telegramId },
      create: {
        telegramId: data.telegramId,
        telegramUsername: data.username,
        firstName: data.firstName,
        lastName: data.lastName,
        locale,
        // Роль не выдаём авансом. Раньше её получал каждый, кто просто
        // открыл бота, — и с появлением доски объявлений это перестало быть
        // безобидным: туда заходят люди со стороны, и «водителем» считался
        // бы любой из них. Роль появляется там же, где появляется профиль:
        // при привязке по номеру и при одобрении анкеты оператором.
      },
      update: {
        // Имя при каждом входе не перезаписываем: в Telegram часто стоит
        // прозвище, а человек мог ввести настоящее при вступлении в парк.
        // Затирать его сведениями из профиля Telegram — терять то, по чему
        // оператор его узнаёт.
        telegramUsername: data.username,
      },
      include: { roles: true, driver: true, carOwner: true },
    });

    // Человек мог зарегистрироваться у нас раньше, чем его завели во Fleet.
    // Раз теперь он там есть — связываем профиль молча, при первом открытии.
    // Просить его заново подтверждать номер незачем: он уже подтверждён.
    if (user.phone && !user.driver) await this.tryAttachByPhone(user.id, user.phone);

    // Код из ссылки сохраняется при первом открытии бота и до первого заказа
    // ещё может быть изменён (пункт ТЗ 6.1).
    const startParam = data.startParam ?? startParamFromClient;
    if (startParam) await this.claimReferralCode(data.telegramId, startParam);

    const sessionUser = await this.buildSessionUser(user.id);
    const payload: SessionPayload = {
      sub: user.id,
      kind: 'telegram',
      roles: sessionUser.roles as Role[],
    };
    return { token: await this.jwt.signAsync(payload), user: sessionUser };
  }

  /** Куда отправить пользователя после входа. */
  async buildSessionUser(userId: string): Promise<SessionUser> {
    const user = await this.prisma.user.findUniqueOrThrow({
      where: { id: userId },
      include: {
        roles: true,
        carOwner: true,
        driver: { include: { rentContracts: { where: { status: 'ACTIVE' }, select: { id: true } } } },
        applications: {
          where: { status: { in: [ApplicationStatus.PENDING, ApplicationStatus.NEEDS_FIX] } },
          orderBy: { createdAt: 'desc' },
          take: 1,
        },
      },
    });

    const roles = user.roles.map((r) => r.role as Role);
    // Код из ссылки, пойманный ботом: анкета подставит его сама.
    const claim = await this.prisma.referralCodeClaim.findUnique({
      where: { telegramId: user.telegramId },
      select: { code: true },
    });

    const base = {
      id: user.id,
      roles,
      locale: user.locale as Locale,
      firstName: user.firstName,
      lastName: user.lastName,
      phoneVerified: Boolean(user.phone),
      phone: user.phone ? `+${user.phone}` : null,
      hasRentContract: (user.driver?.rentContracts.length ?? 0) > 0,
      pendingReferralCode: claim?.code ?? null,
    };

    if (user.isBlocked) {
      return { ...base, entry: 'BLOCKED', entryReason: null };
    }

    const driver = user.driver;
    if (driver) {
      switch (driver.status) {
        case DriverStatus.ACTIVE:
          return { ...base, entry: 'DRIVER_HOME', entryReason: null };
        case DriverStatus.PENDING_LINK:
          return { ...base, entry: 'WAITING_LINK_CONFIRMATION', entryReason: null };
        case DriverStatus.PENDING_REVIEW:
          return { ...base, entry: 'REGISTRATION_PENDING', entryReason: null };
        case DriverStatus.NEEDS_FIX:
          return {
            ...base,
            entry: 'REGISTRATION_NEEDS_FIX',
            entryReason: user.applications[0]?.reason ?? null,
          };
        default:
          return { ...base, entry: 'BLOCKED', entryReason: null };
      }
    }

    if (user.carOwner) return { ...base, entry: 'CAR_OWNER_HOME', entryReason: null };

    const pending = user.applications[0];
    if (pending?.kind === ApplicationKind.TELEGRAM_LINK && pending.status === ApplicationStatus.PENDING) {
      return { ...base, entry: 'WAITING_LINK_CONFIRMATION', entryReason: null };
    }
    if (pending?.kind === ApplicationKind.REGISTRATION) {
      return pending.status === ApplicationStatus.NEEDS_FIX
        ? { ...base, entry: 'REGISTRATION_NEEDS_FIX', entryReason: pending.reason }
        : { ...base, entry: 'REGISTRATION_PENDING', entryReason: null };
    }

    // Номер подтверждён, но профиля в парке нет. Раньше здесь был тупик;
    // теперь это гость: доску объявлений он видит, а искать машину к нам
    // и приходят те, кого в парке ещё нет.
    if (user.phone) return { ...base, entry: 'GUEST', entryReason: null };

    return { ...base, entry: 'ONBOARDING', entryReason: null };
  }

  /**
   * Привязка по номеру, который подтвердил сам Telegram.
   *
   * Вызывается ТОЛЬКО из обработчика контакта в боте, где проверено, что
   * contact.user_id совпадает с отправителем. Номер, введённый руками,
   * сюда попадать не должен: иначе любой мог бы вписать чужой телефон
   * и войти в чужой профиль.
   */
  async linkByVerifiedPhone(userId: string, rawPhone: string): Promise<SessionUser> {
    const phone = normalizePhone(rawPhone);
    const phoneHash = this.crypto.blindIndex(phone);

    await this.prisma.user.update({ where: { id: userId }, data: { phone, phoneHash } });

    // Профиль уже заведён у нас и свободен — связываем.
    const local = await this.findFreeDriverByPhone(phoneHash);
    if (local) {
      await this.attachDriverToUser(local.id, userId, 'phone-match-local');
      return this.buildSessionUser(userId);
    }

    // Владелец машины заведён оператором заранее: узнаём его по телефону
    // и выдаём роль (раздел 8 ТЗ, вход в кабинет владельца).
    const owner = await this.prisma.carOwner.findFirst({ where: { phoneHash, userId: null } });
    if (owner) {
      await this.prisma.$transaction(async (tx) => {
        await tx.carOwner.update({ where: { id: owner.id }, data: { userId } });
        await tx.userRole.upsert({
          where: { userId_role: { userId, role: 'CAR_OWNER' } },
          create: { userId, role: 'CAR_OWNER' },
          update: {},
        });
        await this.audit.record(tx, {
          actorType: AuditActorType.SYSTEM,
          actorId: userId,
          action: AuditAction.TELEGRAM_LINK_APPROVED,
          entityType: 'CarOwner',
          entityId: owner.id,
          summary: `Владелец машины ${owner.fullName} вошёл по номеру`,
        });
      });
      return this.buildSessionUser(userId);
    }

    // Профиля у нас нет — спрашиваем Fleet.
    if (!(await this.attachFromFleet(userId, phone, phoneHash))) {
      throw new DomainError(
        ErrorCode.DRIVER_NOT_FOUND_IN_FLEET,
        'Такого номера нет в системе парка',
      );
    }
    return this.buildSessionUser(userId);
  }

  /**
   * Ищет водителя во Fleet по подтверждённому номеру, заводит его у нас,
   * если ещё не заведён, и привязывает к Telegram. false — во Fleet такого
   * номера нет (или Fleet не ответил).
   */
  private async attachFromFleet(userId: string, phone: string, phoneHash: string): Promise<boolean> {
    const fleetDriver = await this.fleet.findDriverByPhone(phone).catch((e) => {
      this.logger.warn(`Fleet не ответил при поиске по телефону: ${(e as Error).message}`);
      return null;
    });
    // Уволенного во Fleet к Telegram не привязываем: деньги и выплаты
    // ему больше не положены, а профиль остаётся только для истории.
    if (!fleetDriver || fleetDriver.firedAt) return false;

    const existing = await this.prisma.driver.findUnique({
      where: { fleetDriverId: fleetDriver.fleetDriverId },
    });
    // Оператор задал водителю другой номер для входа — по номеру из Fleet не пускаем.
    if (existing?.loginPhoneHash && existing.loginPhoneHash !== phoneHash) return false;
    if (existing?.userId && existing.userId !== userId) {
      throw new DomainError(ErrorCode.DRIVER_ALREADY_LINKED, 'К профилю уже привязан другой Telegram');
    }

    const driverId = existing
      ? existing.id
      : (
          await this.prisma.driver.create({
            data: {
              fleetDriverId: fleetDriver.fleetDriverId,
              firstName: fleetDriver.firstName,
              lastName: fleetDriver.lastName,
              middleName: fleetDriver.middleName ?? null,
              phone,
              phoneHash,
              licenseEncrypted: fleetDriver.licenseNumber
                ? this.crypto.encrypt(fleetDriver.licenseNumber)
                : null,
              licenseHash: fleetDriver.licenseNumber
                ? this.crypto.blindIndex(fleetDriver.licenseNumber)
                : null,
              status: DriverStatus.ACTIVE,
              hiredAt: fleetDriver.hiredAt ?? new Date(),
              referralCode: await this.generateReferralCode(),
            },
          })
        ).id;

    await this.attachDriverToUser(driverId, userId, 'phone-match-fleet');
    return true;
  }

  /**
   * Шаг «Нет, зарегистрирован на другой номер»: заявка «Привязать Telegram».
   * Оператор звонит на номер из Fleet и подтверждает.
   */
  async requestTelegramLink(userId: string, input: TelegramLinkRequest): Promise<SessionUser> {
    const phone = normalizePhone(input.registeredPhone);
    const plate = normalizePlate(input.plate);

    const duplicate = await this.prisma.application.findFirst({
      where: { userId, kind: ApplicationKind.TELEGRAM_LINK, status: ApplicationStatus.PENDING },
    });
    if (duplicate) return this.buildSessionUser(userId);

    await this.prisma.$transaction(async (tx) => {
      const app = await tx.application.create({
        data: {
          kind: ApplicationKind.TELEGRAM_LINK,
          userId,
          claimedPhone: phone,
          claimedPlate: plate,
          payload: { registeredPhone: phone, plate } as Prisma.InputJsonValue,
        },
      });
      await this.audit.record(tx, {
        actorType: AuditActorType.DRIVER,
        actorId: userId,
        action: AuditAction.TELEGRAM_LINK_REQUESTED,
        entityType: 'Application',
        entityId: app.id,
        summary: `Заявка на привязку Telegram: телефон ${maskPhone(phone)}, номер ${plate}`,
      });
    });

    return this.buildSessionUser(userId);
  }

  /**
   * Заявка на вступление в парк: человек, ВУ и машина — всё, что нужно,
   * чтобы завести водителя во Fleet.
   *
   * Номер водитель вводит сам (+374), но рядом сохраняем и номер,
   * подтверждённый Telegram. Если они разные, оператор видит это в заявке,
   * а подключение не цепляет чужой профиль по введённому номеру
   * (см. AdminService.approveRegistration).
   */
  async submitRegistration(userId: string, input: RegistrationRequest): Promise<SessionUser> {
    const user = await this.prisma.user.findUniqueOrThrow({
      where: { id: userId },
      select: { phone: true },
    });
    if (!user.phone) {
      throw new DomainError(ErrorCode.VALIDATION_FAILED, 'Сначала подтвердите номер телефона');
    }
    const verifiedPhone = user.phone;
    const phone = normalizePhone(input.phone);

    const active = await this.prisma.application.findFirst({
      where: { userId, kind: ApplicationKind.REGISTRATION, status: ApplicationStatus.PENDING },
    });
    if (active) {
      throw new DomainError(ErrorCode.CONFLICT, 'Заявка уже отправлена и ждёт проверки');
    }

    const payload: Prisma.InputJsonValue = {
      firstName: input.firstName,
      lastName: input.lastName,
      middleName: input.middleName ?? null,
      phone,
      telegramPhone: verifiedPhone,
      // Номер ВУ — персональные данные: в базе только зашифрованным.
      licenseNumber: this.crypto.encrypt(input.license.number),
      licenseCountry: input.license.country,
      licenseIssuedAt: input.license.issuedAt,
      licenseExpiresAt: input.license.expiresAt,
      car: {
        brand: input.car.brand,
        model: input.car.model,
        year: input.car.year,
        color: input.car.color,
        plate: normalizePlate(input.car.plate),
        vin: input.car.vin ?? null,
        sts: input.car.sts,
        custom: input.car.custom ?? false,
      },
      referralCode: input.referralCode ?? null,
    };

    await this.prisma.$transaction(async (tx) => {
      // Имя из Telegram — часто прозвище. Настоящее, которое человек ввёл
      // сам, нужно и оператору при звонке, и на доске объявлений.
      await tx.user.update({
        where: { id: userId },
        data: { firstName: input.firstName, lastName: input.lastName },
      });

      // Если заявку вернули на исправление — правим её же, а не плодим новые.
      const toFix = await tx.application.findFirst({
        where: { userId, kind: ApplicationKind.REGISTRATION, status: ApplicationStatus.NEEDS_FIX },
        select: { id: true },
      });

      const app = toFix
        ? await tx.application.update({
            where: { id: toFix.id },
            data: { payload, status: ApplicationStatus.PENDING, reason: null },
          })
        : await tx.application.create({
            data: { kind: ApplicationKind.REGISTRATION, userId, payload },
          });

      await this.audit.record(tx, {
        actorType: AuditActorType.DRIVER,
        actorId: userId,
        action: AuditAction.DRIVER_REGISTERED,
        entityType: 'Application',
        entityId: app.id,
        summary: `Заявка в парк: ${input.lastName} ${input.firstName}, ${maskPhone(phone)}`,
      });
    });

    return this.buildSessionUser(userId);
  }

  private catalogCache: { at: number; value: Array<{ brand: string; models: string[] }> } | null = null;

  /**
   * Марки и модели для анкеты. Пары из машин парка записаны так, как их
   * хранит Fleet, поэтому новая модель в парке появится в списке сама.
   * Держим 10 минут: список меняется редко, а анкету открывают часто.
   */
  async carCatalog(): Promise<Array<{ brand: string; models: string[] }>> {
    if (this.catalogCache && Date.now() - this.catalogCache.at < 10 * 60_000) return this.catalogCache.value;
    const pairs = await this.prisma.car.groupBy({ by: ['brand', 'model'] });
    const value = mergeCarCatalog(CAR_CATALOG, pairs);
    this.catalogCache = { at: Date.now(), value };
    return value;
  }

  /**
   * Подписываемся на подтверждённые контакты из бота. Регистрация здесь,
   * а не внедрение бота в эту службу, — чтобы не было кольца зависимостей.
   */
  onModuleInit(): void {
    this.bot.onVerifiedContact(async (telegramId, phone) => {
      const user = await this.prisma.user.findUnique({
        where: { telegramId },
        select: { id: true },
      });
      if (!user) return 'Сначала откройте приложение из бота.';

      try {
        const session = await this.linkByVerifiedPhone(user.id, phone);
        switch (session.entry) {
          case 'DRIVER_HOME':
            return 'Номер подтверждён. Можно работать.';
          case 'CAR_OWNER_HOME':
            return 'Номер подтверждён. Открылся кабинет владельца машины.';
          default:
            return 'Номер подтверждён.';
        }
      } catch (e) {
        if (e instanceof DomainError && e.code === ErrorCode.DRIVER_NOT_FOUND_IN_FLEET) {
          return (
            'Такого номера нет в системе парка. Откройте приложение и укажите номер, ' +
            'на который вы зарегистрированы, — оператор позвонит и подтвердит.'
          );
        }
        if (e instanceof DomainError) return e.message;
        this.logger.error(`Ошибка привязки по контакту: ${(e as Error).message}`);
        return 'Не получилось привязать номер. Попробуйте позже.';
      }
    });
  }

  /** Просит бота прислать кнопку «Поделиться номером». */
  async requestPhoneViaBot(userId: string): Promise<{ sent: boolean }> {
    const user = await this.prisma.user.findUniqueOrThrow({
      where: { id: userId },
      select: { telegramId: true },
    });
    return { sent: await this.bot.requestPhone(user.telegramId) };
  }

  async setLocale(userId: string, locale: Locale): Promise<void> {
    await this.prisma.user.update({ where: { id: userId }, data: { locale } });
  }

  // ── Внутреннее ─────────────────────────────────────────────────────────────

  /**
   * Тихая привязка по подтверждённому номеру. Молчаливая намеренно: это
   * не действие человека, а следствие того, что его завели во Fleet.
   * Ошибку глотаем — вход важнее, а профиль подхватится при следующем входе.
   */
  /** То же для входа с сайта: телефон берётся из подтверждённого профиля. */
  async attachByPhoneIfPossible(userId: string): Promise<void> {
    const user = await this.prisma.user.findUnique({
      where: { id: userId },
      select: { phone: true, driver: { select: { id: true } } },
    });
    if (user?.phone && !user.driver) await this.tryAttachByPhone(userId, user.phone);
  }

  /**
   * Свободный профиль водителя для этого номера. Сначала — «номер для входа»,
   * который оператор задал после звонка. По номеру из Fleet — только если
   * номер для входа не задан: раз оператор его задал, вход открыт только с него.
   */
  private async findFreeDriverByPhone(phoneHash: string): Promise<{ id: string } | null> {
    const base = { userId: null, status: { not: DriverStatus.FIRED } };
    return (
      (await this.prisma.driver.findFirst({ where: { ...base, loginPhoneHash: phoneHash }, select: { id: true } })) ??
      (await this.prisma.driver.findFirst({ where: { ...base, phoneHash, loginPhoneHash: null }, select: { id: true } }))
    );
  }

  private async tryAttachByPhone(userId: string, phone: string): Promise<void> {
    const phoneHash = this.crypto.blindIndex(phone);
    const driver = await this.findFreeDriverByPhone(phoneHash);

    try {
      if (driver) {
        await this.attachDriverToUser(driver.id, userId, 'phone-match-on-login');
        return;
      }
      // В нашей базе нет — возможно, его только что завели во Fleet и
      // фоновая сверка ещё не прошла. Спрашиваем Fleet сразу: человек
      // открыл приложение и не должен видеть «вы ещё не в парке».
      await this.attachFromFleet(userId, phone, phoneHash);
    } catch (e) {
      this.logger.warn(`Не удалось привязать профиль при входе: ${(e as Error).message}`);
    }
  }

  private async attachDriverToUser(driverId: string, userId: string, how: string): Promise<void> {
    const taken = await this.prisma.driver.findFirst({ where: { userId } });
    if (taken && taken.id !== driverId) {
      throw new DomainError(ErrorCode.TELEGRAM_ALREADY_LINKED, 'Этот Telegram уже привязан к водителю');
    }

    await this.prisma.$transaction(async (tx) => {
      await tx.driver.update({ where: { id: driverId }, data: { userId } });
      await tx.userRole.upsert({
        where: { userId_role: { userId, role: 'DRIVER' } },
        create: { userId, role: 'DRIVER' },
        update: {},
      });
      await this.audit.record(tx, {
        actorType: AuditActorType.SYSTEM,
        actorId: userId,
        action: AuditAction.TELEGRAM_LINK_APPROVED,
        entityType: 'Driver',
        entityId: driverId,
        summary: `Telegram привязан автоматически (${how})`,
      });
    });

    // После подключения во Fleet профиль связывается с пригласившим (пункт 6.2).
    await this.referrals.linkFriend(driverId);
  }

  private async claimReferralCode(telegramId: bigint, code: string): Promise<void> {
    const normalized = code.trim().toUpperCase().slice(0, 32);
    if (!normalized) return;
    const existing = await this.prisma.referralCodeClaim.findUnique({ where: { telegramId } });
    // Сменить код можно только до первого заказа — после этого claim заблокирован.
    if (existing?.lockedAt) return;
    await this.prisma.referralCodeClaim.upsert({
      where: { telegramId },
      create: { telegramId, code: normalized },
      update: { code: normalized },
    });
  }

  private async generateReferralCode(): Promise<string> {
    for (let i = 0; i < 10; i++) {
      const code = randomBytes(4).toString('hex').toUpperCase().slice(0, 6);
      const taken = await this.prisma.driver.findUnique({ where: { referralCode: code } });
      if (!taken) return code;
    }
    throw new DomainError(ErrorCode.INTERNAL, 'Не удалось выдать реферальный код');
  }
}

function pickLocale(languageCode: string | null): Locale {
  const code = (languageCode ?? '').slice(0, 2).toLowerCase();
  return (LOCALES as string[]).includes(code) ? (code as Locale) : 'hy';
}

/** В журнале и логах телефон хранится замаскированным. */
function maskPhone(phone: string): string {
  return phone.length <= 4 ? '••••' : `••••${phone.slice(-4)}`;
}
