import { Injectable, Logger } from '@nestjs/common';
import { DomainError, ErrorCode, FLEET_COLOR_NAMES, maskAccount } from '@artax/shared';
import {
  ApplicationKind,
  ApplicationStatus,
  AuditActorType,
  DriverStatus,
  Prisma,
} from '@prisma/client';
import { randomBytes } from 'node:crypto';

import { AuditAction, AuditService } from '../common/audit.service';
import { CryptoService, normalizePhone, normalizePlate } from '../common/crypto.service';
import { PrismaService } from '../common/prisma.service';
import { FleetService } from '../fleet/fleet.service';
import { NotificationsService } from '../notifications/notifications.service';
import { ReferralsService } from '../referrals/referrals.service';
import { SettingsService } from '../settings/settings.service';

interface AdminActor {
  id: string;
  name: string;
  ip?: string;
}

/** Данные анкеты, как их сохранил мини-апп (поля зашифрованы). */
/**
 * Что лежит в заявке.
 *
 * Обязательны только имя, фамилия и подтверждённый номер — остальное
 * оператор выясняет при звонке. Старые заявки, поданные по длинной анкете,
 * могут содержать и права, и машину, и реквизиты, поэтому поля остаются,
 * но необязательными: читать архив всё равно нужно.
 */
interface RegistrationPayload {
  firstName: string;
  lastName: string;
  middleName: string | null;
  /** Номер, который водитель ввёл в анкете. */
  phone: string;
  /** Номер, подтверждённый Telegram (в старых заявках его нет — там phone и есть он). */
  telegramPhone?: string | null;
  referralCode: string | null;
  licenseNumber?: string | null;
  licenseCountry?: string;
  licenseIssuedAt?: string;
  licenseExpiresAt?: string;
  licensePhotoIds?: string[];
  wantsRental?: boolean;
  car?: {
    brand: string;
    model: string;
    year: number;
    plate: string;
    color?: string;
    transmission?: 'automatic' | 'mechanical' | 'robotic' | 'variator';
    fuel?: 'petrol' | 'propane' | 'methane' | 'electricity';
    vin?: string;
    sts?: string;
    custom?: boolean;
    registrationPhotoIds?: string[];
  } | null;
  idramAccount?: string | null;
}

/**
 * Сколько профиль во Fleet считается «только что заведённым». К такому
 * анкету можно прицепить; к давно работающему — нет: совпадение номера
 * с ним значит, что в анкете чужой номер, а за профилем чужие деньги.
 */
const FRESH_PROFILE_MS = 14 * 86_400_000;

/**
 * Разделы админки «Регистрации и привязки» и «Водители» (раздел 9 ТЗ).
 * Все действия пишутся в журнал и сопровождаются уведомлением водителю.
 */
@Injectable()
export class AdminService {
  private readonly logger = new Logger(AdminService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly crypto: CryptoService,
    private readonly audit: AuditService,
    private readonly fleet: FleetService,
    private readonly notifications: NotificationsService,
    private readonly referrals: ReferralsService,
    private readonly settings: SettingsService,
  ) {}

  // ── Очередь анкет и привязок ───────────────────────────────────────────────

  async listApplications(status: ApplicationStatus = ApplicationStatus.PENDING) {
    const apps = await this.prisma.application.findMany({
      where: { status },
      orderBy: { createdAt: 'asc' },
      take: 200,
      include: { user: { select: { id: true, firstName: true, lastName: true, telegramUsername: true } } },
    });

    // Номер из анкеты уже есть у водителя парка — оператор должен видеть
    // это до звонка: либо человек уже работает, либо вписал чужой номер.
    const phoneMatches = new Map<string, { name: string; linked: boolean; since: string | null }>();
    for (const a of apps) {
      if (a.kind !== ApplicationKind.REGISTRATION) continue;
      const phone = (a.payload as { phone?: string } | null)?.phone;
      if (!phone) continue;
      const match = await this.prisma.driver.findFirst({
        where: { phoneHash: this.crypto.blindIndex(normalizePhone(phone)) },
        select: { firstName: true, lastName: true, userId: true, hiredAt: true },
      });
      if (match) {
        phoneMatches.set(a.id, {
          name: `${match.lastName} ${match.firstName}`,
          linked: Boolean(match.userId),
          since: match.hiredAt?.toISOString() ?? null,
        });
      }
    }

    // Реквизиты и номер ВУ операторам показываем расшифрованными: по ТЗ
    // именно они проверяют, что кошелёк принадлежит водителю.
    return apps.map((a) => ({
      id: a.id,
      kind: a.kind,
      status: a.status,
      createdAt: a.createdAt.toISOString(),
      user: a.user,
      claimedPhone: a.claimedPhone,
      claimedPlate: a.claimedPlate,
      reason: a.reason,
      callConfirmedAt: a.callConfirmedAt?.toISOString() ?? null,
      payload: a.kind === ApplicationKind.REGISTRATION ? this.decryptPayload(a.payload) : a.payload,
      phoneMatch: phoneMatches.get(a.id) ?? null,
    }));
  }

  private decryptPayload(payload: Prisma.JsonValue): unknown {
    const p = payload as unknown as RegistrationPayload;
    try {
      return {
        ...p,
        licenseNumber: p.licenseNumber ? this.crypto.decrypt(p.licenseNumber) : null,
        idramAccount: p.idramAccount ? this.crypto.decrypt(p.idramAccount) : null,
      };
    } catch {
      return p;
    }
  }

  /** Отметка «позвонил, подтвердил» для заявки на привязку Telegram. */
  async markCallConfirmed(applicationId: string, actor: AdminActor): Promise<void> {
    await this.prisma.application.update({
      where: { id: applicationId },
      data: { callConfirmedAt: new Date() },
    });
    await this.audit.recordStandalone({
      actorType: AuditActorType.ADMIN,
      actorId: actor.id,
      actorName: actor.name,
      action: AuditAction.TELEGRAM_LINK_REQUESTED,
      entityType: 'Application',
      entityId: applicationId,
      summary: 'Оператор позвонил и подтвердил личность',
      ip: actor.ip ?? null,
    });
  }

  /**
   * Подтверждение анкеты нового водителя.
   *
   * Если во Fleet профиля с этим номером ещё нет, заводим его сами:
   * сначала машину, потом водителя с ней. Если Fleet откажет, оператор
   * видит причину, может завести водителя в кабинете Fleet вручную
   * и передать сюда его fleetDriverId.
   */
  async approveRegistration(
    applicationId: string,
    actor: AdminActor,
    opts: { fleetDriverId?: string; workRuleId?: string } = {},
  ): Promise<{ driverId: string }> {
    const app = await this.prisma.application.findUniqueOrThrow({
      where: { id: applicationId },
      include: { user: true },
    });
    if (app.kind !== ApplicationKind.REGISTRATION) {
      throw new DomainError(ErrorCode.CONFLICT, 'Это не анкета регистрации');
    }
    if (app.status === ApplicationStatus.APPROVED) {
      const existing = await this.prisma.driver.findUnique({ where: { userId: app.userId } });
      if (existing) return { driverId: existing.id };
    }

    const payload = app.payload as unknown as RegistrationPayload;
    const phone = normalizePhone(payload.phone);
    const phoneHash = this.crypto.blindIndex(phone);
    // Права и реквизиты в коротких заявках не приходят вовсе — оператор
    // получает их при звонке и вносит отдельно.
    const licensePlain = payload.licenseNumber ? this.crypto.decrypt(payload.licenseNumber) : null;
    const idramPlain = payload.idramAccount ? this.crypto.decrypt(payload.idramAccount) : null;

    let fleetDriverId = opts.fleetDriverId ?? null;
    if (!fleetDriverId) {
      try {
        const created = await this.fleet.listDrivers().then((list) =>
          list.find((d) => d.phone.replace(/\D/g, '') === phone),
        );
        fleetDriverId = created?.fleetDriverId ?? null;
      } catch {
        fleetDriverId = null;
      }
    }

    // Профиль с этим номером или ID Fleet уже есть у нас: обычно его только
    // что завёл оператор, и фоновая синхронизация успела его подтянуть.
    const existing = await this.prisma.driver.findFirst({
      where: { OR: [{ phoneHash }, ...(fleetDriverId ? [{ fleetDriverId }] : [])] },
      select: { id: true, userId: true, hiredAt: true, createdAt: true, fleetDriverId: true, carId: true },
    });
    if (existing && existing.userId && existing.userId !== app.userId) {
      throw new DomainError(
        ErrorCode.CONFLICT,
        'Этот профиль уже привязан к другому Telegram. Проверьте номер в анкете.',
      );
    }
    if (existing && !existing.userId) {
      const since = (existing.hiredAt ?? existing.createdAt).getTime();
      if (Date.now() - since > FRESH_PROFILE_MS) {
        throw new DomainError(
          ErrorCode.CONFLICT,
          'Водитель с этим номером давно работает в парке, это не новичок. Позвоните ему: если номер его, пусть отправит заявку «Привязать Telegram».',
        );
      }
    }

    // Во Fleet водителя нет — заводим сами. Ключ идемпотентности — id заявки:
    // повторное нажатие после ошибки не создаст второго водителя или машину.
    let fleetCreated: { fleetDriverId: string; fleetCarId: string; workRuleId: string } | null = null;
    if (!existing && !fleetDriverId && this.fleet.canCreateProfiles() && licensePlain && canCreateInFleet(payload)) {
      fleetCreated = await this.createInFleet(app.id, payload, phone, licensePlain, opts.workRuleId);
      fleetDriverId = fleetCreated.fleetDriverId;
    }
    const resolvedFleetId = existing?.fleetDriverId ?? fleetDriverId;
    const localWorkRule = fleetCreated
      ? await this.prisma.workRule.findUnique({ where: { fleetWorkRuleId: fleetCreated.workRuleId }, select: { id: true } })
      : null;

    const driver = await this.prisma.$transaction(async (tx) => {
      const car = payload.car
        ? await tx.car.upsert({
            where: { plate: normalizePlate(payload.car.plate) },
            create: {
              brand: payload.car.brand,
              model: payload.car.model,
              year: payload.car.year,
              plate: normalizePlate(payload.car.plate),
              fleetCarId: fleetCreated?.fleetCarId ?? null,
            },
            update: fleetCreated ? { fleetCarId: fleetCreated.fleetCarId } : {},
          })
        : null;

      const license = {
        licenseEncrypted: payload.licenseNumber ?? null,
        licenseHash: licensePlain ? this.crypto.blindIndex(licensePlain) : null,
      };
      const created = existing
        ? await tx.driver.update({
            where: { id: existing.id },
            data: {
              userId: app.userId,
              fleetDriverId: resolvedFleetId,
              status: resolvedFleetId ? DriverStatus.ACTIVE : DriverStatus.PENDING_REVIEW,
              ...(licensePlain ? license : {}),
              carId: existing.carId ?? car?.id ?? null,
            },
          })
        : await tx.driver.create({
            data: {
              userId: app.userId,
              fleetDriverId: resolvedFleetId,
              status: resolvedFleetId ? DriverStatus.ACTIVE : DriverStatus.PENDING_REVIEW,
              firstName: payload.firstName,
              lastName: payload.lastName,
              middleName: payload.middleName,
              phone,
              phoneHash,
              ...license,
              hiredAt: resolvedFleetId ? new Date() : null,
              carId: car?.id ?? null,
              workRuleId: localWorkRule?.id ?? null,
              referralCode: await generateUniqueCode(tx),
            },
          });

      // Реквизиты заводим, только если водитель их указывал: в короткой
      // заявке их нет, и пустая запись мешала бы — по ней нельзя платить.
      if (payload.idramAccount && idramPlain) {
        await tx.payoutAccount.create({
          data: {
            driverId: created.id,
            accountEncrypted: payload.idramAccount,
            accountHash: this.crypto.blindIndex(idramPlain),
            accountMasked: maskAccount(idramPlain),
            comment: 'Введено водителем при регистрации, проверено оператором',
            createdByAdminId: actor.id,
          },
        });
      }

      await tx.application.update({
        where: { id: app.id },
        data: {
          status: ApplicationStatus.APPROVED,
          reviewedByAdminId: actor.id,
          reviewedAt: new Date(),
          matchedDriverId: created.id,
        },
      });

      await tx.userRole.upsert({
        where: { userId_role: { userId: app.userId, role: 'DRIVER' } },
        create: { userId: app.userId, role: 'DRIVER' },
        update: {},
      });

      await this.audit.record(tx, {
        actorType: AuditActorType.ADMIN,
        actorId: actor.id,
        actorName: actor.name,
        action: AuditAction.DRIVER_APPROVED,
        entityType: 'Driver',
        entityId: created.id,
        summary: `Водитель подключён: ${payload.lastName} ${payload.firstName}`,
        after: {
          fleetDriverId: resolvedFleetId,
          attachedToExisting: Boolean(existing),
          createdInFleet: Boolean(fleetCreated),
          account: idramPlain ? maskAccount(idramPlain) : null,
        } as Prisma.InputJsonValue,
        ip: actor.ip ?? null,
      });

      return created;
    });

    await this.notifications.notifyDriver(driver.id, 'SYSTEM', 'notifications.registrationApproved');
    // Профиль связывается с пригласившим только после подключения (пункт 6.2).
    await this.referrals.linkFriend(driver.id);
    return { driverId: driver.id };
  }

  /**
   * Заводит машину и водителя во Fleet по анкете. Ошибку Fleet отдаёт
   * оператору словами Fleet: чаще всего это опечатка в номере ВУ или VIN.
   */
  private async createInFleet(
    applicationId: string,
    p: RegistrationPayload,
    phone: string,
    licenseNumber: string,
    workRuleOverride?: string,
  ): Promise<{ fleetDriverId: string; fleetCarId: string; workRuleId: string }> {
    const car = p.car!;
    const [ruleSetting, balanceLimit, blockOrdersBelowLimit] = await Promise.all([
      this.settings.get<string>('fleet.new_driver_work_rule_id'),
      this.settings.getNumber('fleet.new_driver_balance_limit'),
      this.settings.getBool('fleet.new_driver_block_orders_below_limit'),
    ]);
    const workRuleId = workRuleOverride || ruleSetting || (await this.mostCommonWorkRule());
    if (!workRuleId) {
      throw new DomainError(ErrorCode.CONFLICT, 'Выберите условия работы для водителя');
    }

    try {
      const { fleetCarId } = await this.fleet.findOrCreateCar({
        idempotencyKey: applicationId,
        brand: car.brand,
        model: car.model,
        year: car.year,
        color: FLEET_COLOR_NAMES[car.color as keyof typeof FLEET_COLOR_NAMES],
        // В старых заявках коробка и топливо есть — передаём, в новых — Fleet получит значения по умолчанию.
        transmission: car.transmission,
        fuelType: car.fuel,
        plate: normalizePlate(car.plate),
        vin: car.vin ?? null,
        registrationCertificate: car.sts ?? null,
      });
      const { fleetDriverId } = await this.fleet.createDriver({
        idempotencyKey: applicationId,
        firstName: p.firstName,
        lastName: p.lastName,
        middleName: p.middleName,
        phone: `+${phone}`,
        license: {
          number: licenseNumber,
          country: p.licenseCountry!.toLowerCase(),
          issuedAt: p.licenseIssuedAt!,
          expiresAt: p.licenseExpiresAt!,
        },
        hireDate: new Date(Date.now() + 4 * 3_600_000).toISOString().slice(0, 10),
        workRuleId,
        balanceLimit,
        blockOrdersBelowLimit,
        fleetCarId,
      });
      return { fleetDriverId, fleetCarId, workRuleId };
    } catch (e) {
      throw new DomainError(ErrorCode.FLEET_UNAVAILABLE, `Fleet не принял анкету: ${fleetErrorText(e)}`);
    }
  }

  /** Условия работы, которые чаще всего ставят новичкам последних трёх месяцев. */
  private async mostCommonWorkRule(): Promise<string | null> {
    const since = new Date(Date.now() - 90 * 86_400_000);
    for (const where of [{ hiredAt: { gte: since } }, {}]) {
      const top = await this.prisma.driver.groupBy({
        by: ['workRuleId'],
        where: { ...where, workRuleId: { not: null }, status: DriverStatus.ACTIVE },
        _count: { workRuleId: true },
        orderBy: { _count: { workRuleId: 'desc' } },
        take: 1,
      });
      const id = top[0]?.workRuleId;
      if (id) {
        const rule = await this.prisma.workRule.findUnique({ where: { id }, select: { fleetWorkRuleId: true } });
        if (rule) return rule.fleetWorkRuleId;
      }
    }
    return null;
  }

  /** Вернуть анкету на исправление — причина видна водителю. */
  async requestFix(applicationId: string, reason: string, actor: AdminActor): Promise<void> {
    const app = await this.prisma.application.update({
      where: { id: applicationId },
      data: {
        status: ApplicationStatus.NEEDS_FIX,
        reason,
        reviewedByAdminId: actor.id,
        reviewedAt: new Date(),
      },
    });

    await this.audit.recordStandalone({
      actorType: AuditActorType.ADMIN,
      actorId: actor.id,
      actorName: actor.name,
      action: AuditAction.DRIVER_NEEDS_FIX,
      entityType: 'Application',
      entityId: applicationId,
      summary: 'Анкета возвращена на исправление',
      reason,
      ip: actor.ip ?? null,
    });

    await this.notifications.notifyUser(app.userId, 'SYSTEM', 'notifications.registrationNeedsFix', {
      reason,
    });
  }

  /**
   * Подтверждение привязки Telegram после звонка: связываем аккаунт
   * с профилем во Fleet. Старая привязка при этом отменяется (раздел 2 ТЗ).
   */
  async approveTelegramLink(
    applicationId: string,
    driverId: string,
    actor: AdminActor,
  ): Promise<void> {
    const app = await this.prisma.application.findUniqueOrThrow({ where: { id: applicationId } });
    if (app.kind !== ApplicationKind.TELEGRAM_LINK) {
      throw new DomainError(ErrorCode.CONFLICT, 'Это не заявка на привязку');
    }

    await this.prisma.$transaction(async (tx) => {
      const driver = await tx.driver.findUniqueOrThrow({ where: { id: driverId } });
      const previousUserId = driver.userId;

      if (previousUserId && previousUserId !== app.userId) {
        await this.audit.record(tx, {
          actorType: AuditActorType.ADMIN,
          actorId: actor.id,
          actorName: actor.name,
          action: AuditAction.TELEGRAM_UNLINKED,
          entityType: 'Driver',
          entityId: driverId,
          summary: 'Прежняя привязка Telegram отменена',
          before: { userId: previousUserId },
        });
      }

      await tx.driver.update({
        where: { id: driverId },
        data: { userId: app.userId, status: DriverStatus.ACTIVE },
      });
      await tx.userRole.upsert({
        where: { userId_role: { userId: app.userId, role: 'DRIVER' } },
        create: { userId: app.userId, role: 'DRIVER' },
        update: {},
      });
      await tx.application.update({
        where: { id: applicationId },
        data: {
          status: ApplicationStatus.APPROVED,
          reviewedByAdminId: actor.id,
          reviewedAt: new Date(),
          matchedDriverId: driverId,
        },
      });

      await this.audit.record(tx, {
        actorType: AuditActorType.ADMIN,
        actorId: actor.id,
        actorName: actor.name,
        action: AuditAction.TELEGRAM_LINK_APPROVED,
        entityType: 'Driver',
        entityId: driverId,
        summary: 'Telegram привязан оператором после звонка',
        ip: actor.ip ?? null,
      });
    });

    await this.notifications.notifyDriver(driverId, 'SYSTEM', 'notifications.linkApproved');
  }

  // ── Водители ───────────────────────────────────────────────────────────────

  /**
   * Поиск водителей в админке: по фамилии и имени (можно кириллицей —
   * во Fleet имена латиницей, переводим), по телефону или его части,
   * по госномеру. Несколько слов — должны совпасть все («Sargsyan Vahe»).
   *
   * Телефон сравниваем, только если в запросе есть цифры: у части водителей
   * во Fleet телефон пустой, и раньше они выпадали на любой запрос по имени.
   */
  async searchDrivers(query: string, limit = 50) {
    const q = query.trim();
    const digits = q.replace(/\D/g, '');
    const words = q.split(/\s+/).filter((w) => w.length > 0);

    const nameWord = (w: string): Prisma.DriverWhereInput => {
      const variants = [...new Set([w, transliterate(w)])];
      return {
        OR: variants.flatMap((v) => [
          { firstName: { contains: v, mode: 'insensitive' as const } },
          { lastName: { contains: v, mode: 'insensitive' as const } },
          { middleName: { contains: v, mode: 'insensitive' as const } },
        ]),
      };
    };

    const or: Prisma.DriverWhereInput[] = [];
    if (words.length > 0 && /[^\d\s+()-]/.test(q)) or.push({ AND: words.map(nameWord) });
    if (digits.length >= 4) {
      // Телефоны храним цифрами: 374XXXXXXXX. Ищем по хвосту — так находит
      // и «077 123456», и «+374 77 123456», и просто «123456».
      const tail = digits.replace(/^(374|0)/, '');
      or.push({ phone: { contains: tail } }, { loginPhone: { contains: tail } });
    }
    if (/\d/.test(q) && q.replace(/[\s-]/g, '').length >= 3) {
      or.push({ car: { plate: { contains: normalizePlate(q) } } });
    }

    const where: Prisma.DriverWhereInput = q ? { OR: or.length ? or : [{ id: '__nothing__' }] } : {};

    return this.prisma.driver.findMany({
      where,
      orderBy: { createdAt: 'desc' },
      take: limit,
      include: {
        car: true,
        payoutAccounts: { where: { isActive: true }, take: 1 },
        user: { select: { telegramUsername: true, firstName: true, phone: true } },
      },
    });
  }

  /**
   * Номер для входа: Telegram водителя на другом номере, чем профиль во Fleet.
   *
   * У водителя один Telegram. Если к профилю привязан Telegram с другим
   * номером — он отвязывается, иначе новый не смог бы войти. Если человек
   * с новым номером уже открывал бота — привязываем сразу, иначе он войдёт
   * сам, как только откроет приложение и поделится номером.
   * null — убрать номер для входа (вход снова по номеру из Fleet).
   */
  async setLoginPhone(
    driverId: string,
    rawPhone: string | null,
    comment: string,
    actor: AdminActor,
  ): Promise<{ attachedNow: boolean }> {
    const driver = await this.prisma.driver.findUniqueOrThrow({ where: { id: driverId } });

    if (!rawPhone) {
      await this.prisma.$transaction(async (tx) => {
        await tx.driver.update({ where: { id: driverId }, data: { loginPhone: null, loginPhoneHash: null } });
        await this.audit.record(tx, {
          actorType: AuditActorType.ADMIN,
          actorId: actor.id,
          actorName: actor.name,
          action: AuditAction.DRIVER_LOGIN_PHONE_CHANGED,
          entityType: 'Driver',
          entityId: driverId,
          summary: 'Номер для входа убран — вход по номеру из Fleet',
          reason: comment,
          ip: actor.ip ?? null,
        });
      });
      return { attachedNow: false };
    }

    const phone = normalizePhone(rawPhone);
    if (phone.replace(/\D/g, '').length < 8) {
      throw new DomainError(ErrorCode.VALIDATION_FAILED, 'Проверьте номер телефона');
    }
    const hash = this.crypto.blindIndex(phone);
    if (hash === driver.phoneHash) {
      throw new DomainError(ErrorCode.VALIDATION_FAILED, 'Это и так номер водителя во Fleet — по нему он входит без настройки');
    }

    const taken = await this.prisma.driver.findFirst({
      where: { id: { not: driverId }, OR: [{ phoneHash: hash }, { loginPhoneHash: hash }] },
      select: { firstName: true, lastName: true },
    });
    if (taken) {
      throw new DomainError(ErrorCode.CONFLICT, `Этот номер уже у водителя ${taken.lastName} ${taken.firstName}`);
    }

    // Человек с этим номером уже открывал бота и поделился номером?
    const user = await this.prisma.user.findFirst({
      where: { phoneHash: hash },
      orderBy: { updatedAt: 'desc' },
      include: { driver: { select: { id: true, firstName: true, lastName: true } } },
    });
    if (user?.driver && user.driver.id !== driverId) {
      throw new DomainError(
        ErrorCode.CONFLICT,
        `Telegram с этим номером уже привязан к водителю ${user.driver.lastName} ${user.driver.firstName}`,
      );
    }

    await this.prisma.$transaction(async (tx) => {
      const previousUserId = driver.userId;
      const newUserId = user?.id ?? null;

      if (previousUserId && previousUserId !== newUserId) {
        // Прежний Telegram отвязываем: у водителя может быть только один.
        await tx.userRole.deleteMany({ where: { userId: previousUserId, role: 'DRIVER' } });
        await this.audit.record(tx, {
          actorType: AuditActorType.ADMIN,
          actorId: actor.id,
          actorName: actor.name,
          action: AuditAction.TELEGRAM_UNLINKED,
          entityType: 'Driver',
          entityId: driverId,
          summary: 'Прежний Telegram отвязан: задан другой номер для входа',
          before: { userId: previousUserId } as Prisma.InputJsonValue,
          ip: actor.ip ?? null,
        });
      }

      await tx.driver.update({
        where: { id: driverId },
        data: {
          loginPhone: phone,
          loginPhoneHash: hash,
          // Новый Telegram — если он уже есть; прежний с другим номером отвязывается.
          userId: newUserId,
        },
      });
      if (newUserId) {
        await tx.userRole.upsert({
          where: { userId_role: { userId: newUserId, role: 'DRIVER' } },
          create: { userId: newUserId, role: 'DRIVER' },
          update: {},
        });
      }

      await this.audit.record(tx, {
        actorType: AuditActorType.ADMIN,
        actorId: actor.id,
        actorName: actor.name,
        action: AuditAction.DRIVER_LOGIN_PHONE_CHANGED,
        entityType: 'Driver',
        entityId: driverId,
        summary: `Номер для входа: +${phone.slice(0, 5)}•••${phone.slice(-2)}${newUserId ? ', Telegram привязан сразу' : ''}`,
        reason: comment,
        ip: actor.ip ?? null,
      });
    });

    if (user) await this.notifications.notifyDriver(driverId, 'SYSTEM', 'notifications.linkApproved');
    return { attachedNow: Boolean(user) };
  }

  // ── Журнал ─────────────────────────────────────────────────────────────────

  async listAudit(params: { action?: string; entityId?: string; limit?: number }) {
    return this.prisma.auditLog.findMany({
      where: {
        ...(params.action ? { action: params.action } : {}),
        ...(params.entityId ? { entityId: params.entityId } : {}),
      },
      orderBy: { at: 'desc' },
      take: Math.min(params.limit ?? 100, 500),
    });
  }
}

/** Реферальный код — короткий и уникальный. */
async function generateUniqueCode(tx: Prisma.TransactionClient): Promise<string> {
  for (let i = 0; i < 10; i++) {
    const code = randomBytes(4).toString('hex').toUpperCase().slice(0, 6);
    const taken = await tx.driver.findUnique({ where: { referralCode: code } });
    if (!taken) return code;
  }
  throw new DomainError(ErrorCode.INTERNAL, 'Не удалось выдать реферальный код');
}

/** В анкете есть всё, без чего Fleet водителя и машину не заведёт. */
function canCreateInFleet(p: RegistrationPayload): boolean {
  const car = p.car;
  return Boolean(
    p.licenseCountry &&
      p.licenseCountry !== 'OTHER' &&
      p.licenseIssuedAt &&
      p.licenseExpiresAt &&
      car?.color &&
      car.color in FLEET_COLOR_NAMES,
  );
}

/** Человеческое объяснение отказа Fleet: его собственное сообщение, если оно есть. */
function fleetErrorText(e: unknown): string {
  const details = (e as DomainError)?.details as { status?: number; body?: string } | undefined;
  if (details?.body) {
    try {
      const parsed = JSON.parse(details.body) as { message?: string };
      if (parsed.message) return parsed.message;
    } catch {
      /* тело не JSON — покажем как есть */
    }
    return details.body.slice(0, 200);
  }
  if (details?.status === 403) return 'у ключа API нет прав на создание водителей';
  return (e as Error).message;
}

/**
 * Кириллица → латиница так, как Fleet пишет армянские имена:
 * «Саргсян» → «Sargsyan», «Хачатрян» → «Khachatryan».
 */
function transliterate(text: string): string {
  const map: Record<string, string> = {
    а: 'a', б: 'b', в: 'v', г: 'g', д: 'd', е: 'e', ё: 'yo', ж: 'zh', з: 'z', и: 'i', й: 'y',
    к: 'k', л: 'l', м: 'm', н: 'n', о: 'o', п: 'p', р: 'r', с: 's', т: 't', у: 'u', ф: 'f',
    х: 'kh', ц: 'ts', ч: 'ch', ш: 'sh', щ: 'sch', ъ: '', ы: 'y', ь: '', э: 'e', ю: 'yu', я: 'ya',
  };
  return [...text.toLowerCase()].map((ch) => map[ch] ?? ch).join('');
}
