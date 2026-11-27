import { Inject, Injectable, Logger } from '@nestjs/common';
import { DomainError, ErrorCode, formatDram } from '@artax/shared';
import {
  AuditActorType,
  LedgerEntryType,
  PayoutMethod,
  PayoutSource,
  PayoutStatus,
  Prisma,
  WalletKind,
} from '@prisma/client';

import { AuditAction, AuditService } from '../common/audit.service';
import { ENV, type AppEnv } from '../common/env';
import { CryptoService } from '../common/crypto.service';
import { PrismaService } from '../common/prisma.service';
import { IdramProvider } from './idram.provider';
import { FleetService } from '../fleet/fleet.service';
import { MoneyService, startOfYerevanDay } from '../money/money.service';
import { NotificationsService } from '../notifications/notifications.service';
import { SettingsService } from '../settings/settings.service';

/**
 * Выплаты (раздел 4 ТЗ).
 *
 * Главное требование: «Одна выплата никогда не должна списаться дважды, даже
 * при повторном нажатии или обрыве связи». Как это обеспечивается:
 *
 *  1. Заявку создаёт клиент с idempotencyKey — уникальный индекс не даст
 *     создать вторую заявку при двойном нажатии.
 *  2. Перед списанием заявка атомарно переводится в «В работе»: только один
 *     процесс получит право её выплатить.
 *  3. В Fleet уходит externalRef = id заявки, то есть списание идемпотентно
 *     и на стороне платформы.
 *  4. Результат записывается с уникальным fleetTxId и уникальным ключом
 *     записи в журнале — повторная попытка ничего не задвоит.
 */
@Injectable()
export class PayoutsService {
  private readonly logger = new Logger(PayoutsService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly money: MoneyService,
    private readonly fleet: FleetService,
    private readonly settings: SettingsService,
    private readonly audit: AuditService,
    private readonly notifications: NotificationsService,
    private readonly crypto: CryptoService,
    private readonly idram: IdramProvider,
    @Inject(ENV) private readonly env: AppEnv,
  ) {}

  // ── Водитель ───────────────────────────────────────────────────────────────

  async createRequest(params: {
    driverId: string;
    amount: number;
    idempotencyKey: string;
    ip?: string;
    /**
     * Выплату отправляет оператор из админки: заявка создаётся от его
     * имени и сразу проводится — как если бы он нажал «Подтвердить».
     */
    admin?: { id: string; name: string };
  }): Promise<{ id: string; amount: number; status: PayoutStatus }> {
    const { driverId, amount, idempotencyKey, admin } = params;

    // Повтор того же запроса — отдаём ту же заявку, ничего не создаём.
    const existing = await this.prisma.payout.findUnique({ where: { idempotencyKey } });
    if (existing) {
      if (existing.driverId !== driverId) {
        throw new DomainError(ErrorCode.CONFLICT, 'Ключ занят другой заявкой');
      }
      return { id: existing.id, amount: existing.amount, status: existing.status };
    }

    const driver = await this.prisma.driver.findUnique({
      where: { id: driverId },
      include: { payoutAccounts: { where: { isActive: true }, take: 1 } },
    });
    if (!driver) throw new DomainError(ErrorCode.NOT_FOUND, 'Водитель не найден');

    // Без кошелька Idram выплата через приложение невозможна: наличные
    // расчёты парк сворачивает, и подставлять их обратно в код нельзя.
    // Реквизиты вносит оператор по звонку.
    const account = driver.payoutAccounts[0];
    if (!account) {
      throw new DomainError(ErrorCode.PAYOUT_NO_ACCOUNT, 'Не заданы реквизиты для выплат');
    }

    // Быстрая проверка до тяжёлого запроса во Fleet; настоящая — ниже,
    // под блокировкой строки водителя.
    const oneActiveOnly = await this.settings.getBool('payout.one_active_request');
    if (oneActiveOnly) {
      const active = await this.prisma.payout.findFirst({
        where: { driverId, status: { in: [PayoutStatus.NEW, PayoutStatus.IN_PROGRESS] } },
      });
      if (active) {
        throw new DomainError(
          ErrorCode.PAYOUT_ACTIVE_REQUEST_EXISTS,
          admin
            ? 'У водителя уже есть открытая заявка — подтвердите или отклоните её в «Выплатах»'
            : 'У вас уже есть активная заявка',
        );
      }
    }

    // Перед созданием заявки сервер заново проверяет баланс во Fleet (пункт 4.2).
    const availability = await this.money.getAvailability(driverId, { forceRefresh: true });

    const failureMode = await this.settings.getBool('failure.enabled');
    const source = failureMode ? PayoutSource.PARK_FUNDS : PayoutSource.FLEET_BALANCE;

    await this.assertCanWithdraw({ driverId, amount, availability, failureMode, driverHiredAt: driver.hiredAt });

    const payout = await this.prisma.$transaction(async (tx) => {
      // Блокируем строку водителя на время проверки и вставки. Без этого
      // два одновременных запроса видят одно и то же «ноль активных заявок»
      // и создают две заявки на всю доступную сумму — оператор выплатит обе.
      await tx.$queryRawUnsafe('select id from drivers where id = $1 for update', driverId);

      const active = await tx.payout.aggregate({
        where: { driverId, status: { in: [PayoutStatus.NEW, PayoutStatus.IN_PROGRESS] } },
        _sum: { amount: true },
        _count: true,
      });
      if (oneActiveOnly && active._count > 0) {
        throw new DomainError(ErrorCode.PAYOUT_ACTIVE_REQUEST_EXISTS, 'У вас уже есть активная заявка');
      }
      // Пересчитываем занятое под блокировкой: снимок, сделанный до неё,
      // мог устареть ровно на сумму параллельной заявки.
      const takenNow = active._sum.amount ?? 0;
      const freeNow = availability.available + availability.breakdown.pendingPayouts - takenNow;
      if (amount > freeNow) {
        throw new DomainError(
          ErrorCode.PAYOUT_AMOUNT_EXCEEDS_AVAILABLE,
          `Доступно к выводу ${formatDram(Math.max(0, freeNow))}`,
        );
      }

      // Остаток дневного лимита — тоже под блокировкой: иначе две заявки
      // по 15 000, поданные одновременно, обе увидели бы «осталось 20 000».
      // Не помещается в остаток — заявка целиком уходит оператору.
      // Выплата из админки — не автовыплата: её проводит оператор, и в
      // дневной лимит автовыплат она не входит.
      const autoApproved =
        !admin && source === PayoutSource.FLEET_BALANCE && amount <= (await this.money.instantAllowance(driverId, tx));

      const created = await tx.payout.create({
        data: {
          driverId,
          amount,
          status: PayoutStatus.NEW,
          source,
          method: this.env.PAYOUT_PROVIDER === 'idram' ? PayoutMethod.IDRAM_API : PayoutMethod.MANUAL_IDRAM,
          payoutAccountId: account.id,
          idempotencyKey,
          autoApproved,
          availabilitySnapshot: {
            ...availability.breakdown,
            available: availability.available,
            balanceUpdatedAt: availability.fleetBalanceUpdatedAt.toISOString(),
            balanceIsStale: availability.fleetBalanceIsStale,
          } as Prisma.InputJsonValue,
        },
      });

      await this.audit.record(tx, {
        actorType: admin ? AuditActorType.ADMIN : AuditActorType.DRIVER,
        actorId: admin?.id ?? driverId,
        actorName: admin?.name ?? null,
        action: AuditAction.PAYOUT_REQUESTED,
        entityType: 'Payout',
        entityId: created.id,
        summary: `${admin ? 'Выплата из админки' : 'Заявка на выплату'} ${formatDram(amount)}${
          source === PayoutSource.PARK_FUNDS ? ' (режим сбоя, из средств парка)' : ''
        }${autoApproved ? ' — автовыплата' : ''}`,
        after: { amount, source, autoApproved, available: availability.available } as Prisma.InputJsonValue,
        ip: params.ip ?? null,
      });

      return created;
    });

    if (payout.autoApproved) {
      return this.payAutomatically(payout.id, payout.amount, driverId, params.ip);
    }

    if (admin) {
      // Сразу проводим — тем же путём, что и кнопка «Подтвердить»: списание
      // во Fleet, один перевод в Idram, все защиты от двойной выплаты.
      try {
        const paid = await this.markPaid(payout.id, admin, { ip: params.ip });
        return { id: payout.id, amount: payout.amount, status: paid.status };
      } catch (e) {
        throw new DomainError(
          ErrorCode.CONFLICT,
          `Перевод не прошёл: ${(e as Error).message}. Заявка осталась в «Выплатах» — разберитесь с ней там`,
        );
      }
    }

    await this.notifications.notifyDriver(driverId, 'MONEY', 'notifications.payoutAccepted', {
      amount: formatDram(amount),
    });
    await this.notifications.notifyOperators('Новая заявка на выплату', {
      payoutId: payout.id,
      amount,
    });

    return { id: payout.id, amount: payout.amount, status: payout.status };
  }

  /**
   * Автовыплата: тот же путь, что у кнопки оператора «Выплачено», —
   * списание во Fleet, один перевод в Idram, запись в журнал. Отдельной
   * «быстрой» дороги нет намеренно: все защиты от двойной выплаты живут
   * в markPaid, и обходить их ради скорости нельзя.
   *
   * Не вышло — заявка не пропадает и не повторяется сама. Она остаётся
   * оператору ровно в том состоянии, в котором застряла: если Idram
   * не ответил, повторный перевод закрыт до сверки с кабинетом.
   */
  private async payAutomatically(
    payoutId: string,
    amount: number,
    driverId: string,
    ip?: string,
  ): Promise<{ id: string; amount: number; status: PayoutStatus }> {
    try {
      const paid = await this.markPaid(payoutId, null, { ip });
      return { id: payoutId, amount, status: paid.status };
    } catch (e) {
      const reason = (e as Error).message;
      this.logger.warn(`Автовыплата ${payoutId} не прошла: ${reason}`);

      await this.audit.recordStandalone({
        actorType: AuditActorType.SYSTEM,
        action: AuditAction.PAYOUT_AUTO_FAILED,
        entityType: 'Payout',
        entityId: payoutId,
        summary: `Автовыплата ${formatDram(amount)} не прошла, заявка передана оператору: ${reason}`,
        ip: ip ?? null,
      });
      await this.notifications.notifyDriver(driverId, 'MONEY', 'notifications.payoutAccepted', {
        amount: formatDram(amount),
      });
      await this.notifications.notifyOperators('Автовыплата не прошла — нужна проверка', {
        payoutId,
        amount,
        reason,
      });

      const now = await this.prisma.payout.findUniqueOrThrow({
        where: { id: payoutId },
        select: { status: true },
      });
      return { id: payoutId, amount, status: now.status };
    }
  }

  /**
   * Проверки заявки собраны в одном месте: в ТЗ сказано, что дневные лимиты
   * появятся позже, поэтому их легко включить настройкой, не трогая остальное.
   */
  private async assertCanWithdraw(p: {
    driverId: string;
    amount: number;
    availability: Awaited<ReturnType<MoneyService['getAvailability']>>;
    failureMode: boolean;
    driverHiredAt: Date | null;
  }): Promise<void> {
    const minAmount = await this.settings.getNumber('payout.min_amount');
    if (p.amount < minAmount) {
      throw new DomainError(ErrorCode.PAYOUT_AMOUNT_TOO_SMALL, `Минимальная сумма — ${formatDram(minAmount)}`);
    }

    if (await this.settings.getBool('payout.block_on_negative_balance')) {
      if (p.availability.breakdown.fleetBalance < 0) {
        throw new DomainError(ErrorCode.PAYOUT_NEGATIVE_BALANCE, 'Вывод недоступен: отрицательный баланс');
      }
    }

    if (await this.settings.getBool('rent.block_payout_on_debt')) {
      if (p.availability.rentDebt > 0) {
        throw new DomainError(ErrorCode.PAYOUT_BLOCKED_BY_RENT_DEBT, 'Вывод недоступен: долг по аренде');
      }
    }

    // Fleet не ответил, и баланс взят из кэша. Выплачивать по нему нельзя:
    // водитель мог потратить деньги минуту назад, а мы об этом не знаем.
    if (p.availability.fleetBalanceIsStale) {
      throw new DomainError(
        ErrorCode.FLEET_BALANCE_STALE,
        'Платформа не отвечает, баланс мог устареть. Попробуйте через несколько минут',
      );
    }

    if (p.amount > p.availability.available) {
      throw new DomainError(
        ErrorCode.PAYOUT_AMOUNT_EXCEEDS_AVAILABLE,
        `Доступно к выводу ${formatDram(p.availability.available)}`,
      );
    }

    if (await this.settings.getBool('payout.daily_limit_enabled')) {
      await this.assertDailyLimit(p.driverId, p.amount);
    }

    if (p.failureMode) {
      await this.assertParkFundsEligible(p.driverId, p.amount, p.driverHiredAt);
    }
  }

  private async assertDailyLimit(driverId: string, amount: number): Promise<void> {
    const [limitAmount, limitCount] = await Promise.all([
      this.settings.getNumber('payout.daily_limit_amount'),
      this.settings.getNumber('payout.daily_limit_count'),
    ]);

    const since = startOfYerevanDay();
    const todays = await this.prisma.payout.aggregate({
      where: {
        driverId,
        createdAt: { gte: since },
        status: { in: [PayoutStatus.NEW, PayoutStatus.IN_PROGRESS, PayoutStatus.PAID] },
      },
      _sum: { amount: true },
      _count: true,
    });

    if ((todays._count ?? 0) >= limitCount) {
      throw new DomainError(ErrorCode.PAYOUT_DAILY_LIMIT_REACHED, 'Достигнут дневной лимит по числу выплат');
    }
    if ((todays._sum.amount ?? 0) + amount > limitAmount) {
      throw new DomainError(ErrorCode.PAYOUT_DAILY_LIMIT_REACHED, 'Достигнут дневной лимит по сумме');
    }
  }

  /** Режим сбоя: платим из средств парка, но не всем и не любые суммы. */
  private async assertParkFundsEligible(
    driverId: string,
    amount: number,
    hiredAt: Date | null,
  ): Promise<void> {
    const [minTenureDays, maxAmount, maxTotal] = await Promise.all([
      this.settings.getNumber('failure.min_tenure_days'),
      this.settings.getNumber('failure.max_payout_amount'),
      this.settings.getNumber('failure.max_total_per_driver'),
    ]);

    const tenureDays = hiredAt ? Math.floor((Date.now() - hiredAt.getTime()) / 86_400_000) : 0;
    if (tenureDays < minTenureDays) {
      throw new DomainError(
        ErrorCode.PAYOUT_PARK_FUNDS_NOT_ELIGIBLE,
        `Выплаты из средств парка — со стажем от ${minTenureDays} дней`,
      );
    }
    if (amount > maxAmount) {
      throw new DomainError(
        ErrorCode.PAYOUT_PARK_FUNDS_NOT_ELIGIBLE,
        `Сейчас одна выплата не больше ${formatDram(maxAmount)}`,
      );
    }

    const already = await this.prisma.payout.aggregate({
      where: {
        driverId,
        source: PayoutSource.PARK_FUNDS,
        status: { in: [PayoutStatus.NEW, PayoutStatus.IN_PROGRESS, PayoutStatus.PAID] },
        parkFundsSettledAt: null,
      },
      _sum: { amount: true },
    });
    if ((already._sum.amount ?? 0) + amount > maxTotal) {
      throw new DomainError(
        ErrorCode.PAYOUT_PARK_FUNDS_NOT_ELIGIBLE,
        'Достигнут лимит невозмещённых выплат из средств парка',
      );
    }
  }

  async listForDriver(driverId: string, limit = 20) {
    return this.prisma.payout.findMany({
      where: { driverId },
      orderBy: { createdAt: 'desc' },
      take: limit,
      include: { payoutAccount: { select: { accountMasked: true } } },
    });
  }

  // ── Оператор ───────────────────────────────────────────────────────────────

  /** «В работе»: оператор взял заявку. */
  async take(payoutId: string, admin: { id: string; name: string }, ip?: string): Promise<void> {
    const updated = await this.prisma.payout.updateMany({
      where: { id: payoutId, status: PayoutStatus.NEW },
      data: { status: PayoutStatus.IN_PROGRESS, takenAt: new Date(), operatorId: admin.id },
    });
    if (updated.count === 0) {
      throw new DomainError(ErrorCode.PAYOUT_WRONG_STATUS, 'Заявка уже обработана');
    }

    const payout = await this.prisma.payout.findUniqueOrThrow({ where: { id: payoutId } });
    await this.audit.recordStandalone({
      actorType: AuditActorType.ADMIN,
      actorId: admin.id,
      actorName: admin.name,
      action: AuditAction.PAYOUT_TAKEN,
      entityType: 'Payout',
      entityId: payoutId,
      summary: `Заявка ${formatDram(payout.amount)} взята в работу`,
      ip: ip ?? null,
    });

    await this.notifications.notifyDriver(payout.driverId, 'MONEY', 'notifications.payoutInProgress', {
      amount: formatDram(payout.amount),
    });
  }

  /**
   * «Выплачено». Списывает сумму с баланса водителя во Fleet, переводит
   * деньги через Idram (если он подключён) и закрывает заявку.
   *
   * `admin = null` — выплату проводит сам сервер (автовыплата в пределах
   * дневного лимита). В журнале она записывается от имени системы.
   */
  async markPaid(
    payoutId: string,
    admin: { id: string; name: string } | null,
    opts: {
      ip?: string;
      /**
       * Оператор сверился с кабинетом Idram: перевод, на который не пришёл
       * ответ, дошёл. Второй перевод не отправляем — только закрываем заявку.
       */
      transferConfirmed?: boolean;
    } = {},
  ): Promise<{ id: string; status: PayoutStatus }> {
    const operatorId = admin?.id ?? null;
    // Шаг 1. Атомарно забираем заявку себе: только один процесс пройдёт дальше.
    const claimed = await this.prisma.payout.updateMany({
      where: {
        id: payoutId,
        status: { in: [PayoutStatus.NEW, PayoutStatus.IN_PROGRESS] },
      },
      data: { status: PayoutStatus.IN_PROGRESS, operatorId, takenAt: new Date() },
    });

    const payout = await this.prisma.payout.findUnique({
      where: { id: payoutId },
      include: { driver: true, payoutAccount: true },
    });
    if (!payout) throw new DomainError(ErrorCode.NOT_FOUND, 'Заявка не найдена');

    // Уже выплачено: повтор нажатия не должен ничего делать и не должен падать.
    if (payout.status === PayoutStatus.PAID) {
      return { id: payout.id, status: payout.status };
    }
    if (claimed.count === 0 && payout.status === PayoutStatus.REJECTED) {
      throw new DomainError(ErrorCode.PAYOUT_WRONG_STATUS, 'Заявка отклонена');
    }

    // Шаг 2. Списание во Fleet. externalRef = id заявки, поэтому повторный
    // вызов после обрыва связи не спишет второй раз.
    let fleetTxId = payout.fleetTxId;
    const isParkFunds = payout.source === PayoutSource.PARK_FUNDS;

    if (!fleetTxId && !isParkFunds) {
      if (!payout.driver.fleetDriverId) {
        throw new DomainError(ErrorCode.DRIVER_NOT_FOUND_IN_FLEET, 'У водителя нет профиля во Fleet');
      }
      const charged = await this.fleet.charge({
        fleetDriverId: payout.driver.fleetDriverId,
        amount: payout.amount,
        externalRef: payout.id,
        description: `ARTAX payout ${payout.id}`,
      });
      fleetTxId = charged.fleetTxId;
      // Записываем сразу, отдельным шагом. Если дальше Idram откажет или
      // упадёт запись результата, факт списания не должен потеряться:
      // иначе оператор отклонит заявку, не зная, что деньги уже списаны
      // с баланса водителя.
      await this.prisma.payout.update({ where: { id: payout.id }, data: { fleetTxId } });
    }

    // Шаг 2б. Перевод в Idram, если включён автоматический режим.
    //
    // Порядок именно такой: сначала списание во Fleet, потом деньги. Обратный
    // порядок отправил бы средства раньше, чем мы узнаем, что списать их
    // не выходит.
    let externalTxId = payout.externalTxId;
    const confirmedByOperator = opts.transferConfirmed === true && payout.transferStartedAt !== null;
    if (!externalTxId && payout.method === PayoutMethod.IDRAM_API && !confirmedByOperator) {
      const account = payout.payoutAccount;
      if (!account) {
        throw new DomainError(ErrorCode.PAYOUT_NO_ACCOUNT, 'У заявки нет реквизитов');
      }
      // Реквизиты могли сменить уже после подачи заявки — например, водитель
      // позвонил и сказал, что кошелёк не тот. Перевод на отозванные значит
      // отправить деньги туда, откуда их не достать.
      if (!account.isActive) {
        throw new DomainError(
          ErrorCode.PAYOUT_NO_ACCOUNT,
          'Реквизиты по этой заявке отозваны. Отклоните её — водитель подаст новую с текущим кошельком',
        );
      }

      // Запускать перевод по этой заявке можно ровно один раз. Отметка
      // ставится атомарно: если её уже кто-то поставил — второй попытки
      // не будет, даже когда нажали одновременно из двух окон.
      //
      // Idram не отдаёт статус операции, а номер запроса обязан расти:
      // повтор — это всегда другой перевод. Поэтому после запуска отметка
      // держится, пока человек не сверится с кабинетом.
      const started = await this.prisma.payout.updateMany({
        // Статус в условии — на случай, если заявку отклонили, пока шло
        // списание: отклонённую переводить нельзя.
        where: { id: payout.id, transferStartedAt: null, status: PayoutStatus.IN_PROGRESS },
        data: { transferStartedAt: new Date() },
      });
      if (started.count === 0) {
        const current = await this.prisma.payout.findUnique({
          where: { id: payout.id },
          select: { status: true },
        });
        if (current?.status === PayoutStatus.REJECTED) {
          // Отклонили, пока шло списание, — отклонение возврата не сделало,
          // потому что списания тогда ещё не было. Возвращаем здесь.
          if (fleetTxId && !isParkFunds && payout.driver.fleetDriverId) {
            await this.fleet.credit({
              fleetDriverId: payout.driver.fleetDriverId,
              amount: payout.amount,
              externalRef: `refund:${payout.id}`,
              description: `ARTAX payout refund ${payout.id}`,
            });
          }
          throw new DomainError(ErrorCode.PAYOUT_WRONG_STATUS, 'Заявку отклонили во время выплаты — перевод не отправлен');
        }
        throw new DomainError(
          ErrorCode.PAYOUT_WRONG_STATUS,
          'Перевод по этой заявке уже запускался. Проверьте в кабинете Idram, прошёл ли он, прежде чем запускать снова',
        );
      }

      const testMode = await this.settings.getBool('payout.idram_test_mode');
      const result = await this.idram.transfer({
        destAccount: this.crypto.decrypt(account.accountEncrypted),
        amount: payout.amount,
        sourceNo: payout.id,
        memo: `ARTAX payout ${payout.id}`,
        testMode,
      });

      if (result.ok === 'unknown') {
        // Ответа нет — судьба перевода неизвестна, и повторять нельзя:
        // номер запроса обязан расти, значит повтор это другой перевод.
        // Заявка остаётся в работе, разбирается человек.
        await this.prisma.payout.update({
          where: { id: payout.id },
          data: { rejectionReason: 'Idram не ответил — проверьте перевод в кабинете вручную' },
        });
        throw new DomainError(
          ErrorCode.FLEET_UNAVAILABLE,
          'Idram не ответил. Перевод мог пройти — проверьте в кабинете Idram по номеру заявки, прежде чем повторять',
        );
      }
      if (!result.ok) {
        // Idram ответил отказом — значит перевода точно не было. Отметку
        // снимаем: после устранения причины оператор повторит без опаски.
        await this.prisma.payout.update({
          where: { id: payout.id },
          data: { rejectionReason: result.message, transferStartedAt: null },
        });
        throw new DomainError(ErrorCode.PAYOUT_WRONG_STATUS, result.message);
      }

      if (result.test) {
        // Деньги не ушли: Idram в тестовом режиме ничего не переводит.
        // Отметить заявку выплаченной здесь — худшее, что можно сделать:
        // с баланса водителя уже списано, он получит «выплачено»,
        // а денег не увидит. Останавливаемся, пока режим не выключат.
        await this.prisma.payout.update({
          where: { id: payout.id },
          data: {
            rejectionReason: 'Включён тестовый режим Idram — перевод не выполнялся',
            transferStartedAt: null,
          },
        });
        throw new DomainError(
          ErrorCode.PAYOUT_WRONG_STATUS,
          'Включён тестовый режим Idram: перевод не выполнен. Выключите настройку «Idram: тестовый режим» перед боевыми выплатами',
        );
      }
      externalTxId = result.transId;
    }

    // Шаг 3. Фиксируем результат. Уникальные ключи не дадут задвоить запись.
    const paidAt = new Date();
    await this.prisma.$transaction(async (tx) => {
      await tx.payout.update({
        where: { id: payout.id },
        data: {
          status: PayoutStatus.PAID,
          paidAt,
          fleetTxId,
          externalTxId,
          rejectionReason: null,
          operatorId,
        },
      });

      await tx.ledgerEntry.create({
        data: {
          wallet: WalletKind.MONEY,
          type: isParkFunds ? LedgerEntryType.PARK_FUNDS_ADVANCE : LedgerEntryType.PAYOUT,
          amount: -payout.amount,
          driverId: payout.driverId,
          payoutId: payout.id,
          idempotencyKey: `payout:${payout.id}:paid`,
          comment: isParkFunds ? 'Выплата из средств парка' : admin ? null : 'Автовыплата',
          createdByAdminId: operatorId,
        },
      });

      await this.audit.record(tx, {
        actorType: admin ? AuditActorType.ADMIN : AuditActorType.SYSTEM,
        actorId: operatorId,
        actorName: admin?.name ?? null,
        action: AuditAction.PAYOUT_PAID,
        entityType: 'Payout',
        entityId: payout.id,
        summary: `Выплачено ${formatDram(payout.amount)}${isParkFunds ? ' из средств парка' : ''}${
          admin ? '' : ' автоматически'
        }${confirmedByOperator ? ' (перевод сверен с кабинетом Idram)' : ''}`,
        after: {
          fleetTxId,
          externalTxId,
          paidAt: paidAt.toISOString(),
          source: payout.source,
        } as Prisma.InputJsonValue,
        ip: opts.ip ?? null,
      });
    });

    await this.notifications.notifyDriver(payout.driverId, 'MONEY', 'notifications.payoutPaid', {
      amount: formatDram(payout.amount),
    });

    return { id: payout.id, status: PayoutStatus.PAID };
  }

  /** Отклонение — только с причиной: водитель её увидит. */
  async reject(
    payoutId: string,
    reason: string,
    admin: { id: string; name: string },
    ip?: string,
  ): Promise<void> {
    const current = await this.prisma.payout.findUnique({
      where: { id: payoutId },
      include: { driver: { select: { fleetDriverId: true } } },
    });
    if (!current) throw new DomainError(ErrorCode.NOT_FOUND, 'Заявка не найдена');

    // Перевод запускался, а ответа не было: деньги могли уйти. Отклонить
    // такую заявку и вернуть списание — значит заплатить водителю дважды.
    if (current.transferStartedAt && !current.externalTxId) {
      throw new DomainError(
        ErrorCode.PAYOUT_WRONG_STATUS,
        'По заявке запускался перевод, и Idram не ответил. Сначала проверьте кабинет Idram и нажмите «Деньги дошли» или «Не дошли»',
      );
    }

    // С баланса во Fleet уже списано (автовыплата или «Выплачено», на котором
    // Idram отказал). Отклоняя, возвращаем деньги — иначе они пропадут
    // с баланса водителя, а на кошелёк так и не придут.
    let refundTxId: string | null = null;
    const open = current.status === PayoutStatus.NEW || current.status === PayoutStatus.IN_PROGRESS;
    if (open && current.fleetTxId && current.source === PayoutSource.FLEET_BALANCE) {
      if (!current.driver.fleetDriverId) {
        throw new DomainError(ErrorCode.DRIVER_NOT_FOUND_IN_FLEET, 'У водителя нет профиля во Fleet — вернуть списание нельзя');
      }
      // externalRef постоянный: повторное нажатие не вернёт деньги дважды.
      const refund = await this.fleet.credit({
        fleetDriverId: current.driver.fleetDriverId,
        amount: current.amount,
        externalRef: `refund:${current.id}`,
        description: `ARTAX payout refund ${current.id}`,
      });
      refundTxId = refund.fleetTxId;
    }

    const updated = await this.prisma.payout.updateMany({
      where: { id: payoutId, status: { in: [PayoutStatus.NEW, PayoutStatus.IN_PROGRESS] } },
      data: {
        status: PayoutStatus.REJECTED,
        rejectedAt: new Date(),
        rejectionReason: reason,
        operatorId: admin.id,
      },
    });
    if (updated.count === 0) {
      throw new DomainError(ErrorCode.PAYOUT_WRONG_STATUS, 'Заявка уже обработана');
    }

    const payout = await this.prisma.payout.findUniqueOrThrow({ where: { id: payoutId } });
    await this.audit.recordStandalone({
      actorType: AuditActorType.ADMIN,
      actorId: admin.id,
      actorName: admin.name,
      action: AuditAction.PAYOUT_REJECTED,
      entityType: 'Payout',
      entityId: payoutId,
      summary: `Заявка ${formatDram(payout.amount)} отклонена${
        refundTxId ? ', списание во Fleet возвращено' : ''
      }`,
      reason,
      after: refundTxId ? ({ refundTxId } as Prisma.InputJsonValue) : undefined,
      ip: ip ?? null,
    });

    await this.notifications.notifyDriver(payout.driverId, 'MONEY', 'notifications.payoutRejected', {
      reason,
    });
  }

  /**
   * Оператор сверился с кабинетом Idram по заявке, на которую не пришёл
   * ответ, и перевода там нет. Снимаем отметку о запуске: дальше заявку
   * можно выплатить заново или отклонить с возвратом списания.
   */
  async transferNotSent(payoutId: string, admin: { id: string; name: string }, ip?: string): Promise<void> {
    const updated = await this.prisma.payout.updateMany({
      where: {
        id: payoutId,
        status: { in: [PayoutStatus.NEW, PayoutStatus.IN_PROGRESS] },
        transferStartedAt: { not: null },
        externalTxId: null,
      },
      data: { transferStartedAt: null, rejectionReason: 'Оператор проверил кабинет Idram: перевода нет' },
    });
    if (updated.count === 0) {
      throw new DomainError(ErrorCode.PAYOUT_WRONG_STATUS, 'По заявке нет перевода с неизвестным исходом');
    }
    const payout = await this.prisma.payout.findUniqueOrThrow({ where: { id: payoutId } });
    await this.audit.recordStandalone({
      actorType: AuditActorType.ADMIN,
      actorId: admin.id,
      actorName: admin.name,
      action: AuditAction.PAYOUT_TRANSFER_NOT_SENT,
      entityType: 'Payout',
      entityId: payoutId,
      summary: `Перевод ${formatDram(payout.amount)} не дошёл (сверено с кабинетом Idram)`,
      ip: ip ?? null,
    });
  }

  /**
   * Возврат долга по выплатам из средств парка: когда Fleet снова доступен,
   * сумма списывается с баланса водителя (раздел 4 ТЗ, режим сбоя).
   */
  async settleParkFundsPayouts(): Promise<{ settled: number; failed: number }> {
    const pending = await this.prisma.payout.findMany({
      where: {
        source: PayoutSource.PARK_FUNDS,
        status: PayoutStatus.PAID,
        parkFundsSettledAt: null,
      },
      include: { driver: true },
      take: 100,
    });

    let settled = 0;
    let failed = 0;
    for (const payout of pending) {
      if (!payout.driver.fleetDriverId) continue;
      try {
        const charged = await this.fleet.charge({
          fleetDriverId: payout.driver.fleetDriverId,
          amount: payout.amount,
          externalRef: `settle:${payout.id}`,
          description: `ARTAX park funds settlement ${payout.id}`,
        });

        await this.prisma.$transaction(async (tx) => {
          await tx.payout.update({
            where: { id: payout.id },
            data: { parkFundsSettledAt: new Date(), fleetTxId: charged.fleetTxId },
          });
          await tx.ledgerEntry.create({
            data: {
              wallet: WalletKind.MONEY,
              type: LedgerEntryType.PARK_FUNDS_SETTLEMENT,
              amount: -payout.amount,
              driverId: payout.driverId,
              payoutId: payout.id,
              idempotencyKey: `payout:${payout.id}:settled`,
              comment: 'Списание во Fleet после восстановления платформы',
            },
          });
          await this.audit.record(tx, {
            actorType: AuditActorType.SYSTEM,
            action: AuditAction.PAYOUT_PARK_FUNDS_SETTLED,
            entityType: 'Payout',
            entityId: payout.id,
            summary: `Возмещено парку ${formatDram(payout.amount)} списанием во Fleet`,
          });
        });
        settled += 1;
      } catch (e) {
        failed += 1;
        this.logger.warn(`Не удалось закрыть выплату ${payout.id}: ${(e as Error).message}`);
      }
    }
    return { settled, failed };
  }
}
