import { Injectable, Logger } from '@nestjs/common';
import {
  DomainError,
  ErrorCode,
  applyBasisPoints,
  formatDram,
  type RentScreen,
} from '@artax/shared';
import {
  AuditActorType,
  LedgerEntryType,
  Prisma,
  RentContractStatus,
  RentInvoiceStatus,
  RentPeriod,
  WalletKind,
} from '@prisma/client';

import { AuditAction, AuditService } from '../common/audit.service';
import { PrismaService } from '../common/prisma.service';
import { FleetService } from '../fleet/fleet.service';
import { NotificationsService } from '../notifications/notifications.service';
import { SettingsService } from '../settings/settings.service';

/** Сколько периодов максимум начисляем за один проход — защита от разгона. */
const MAX_PERIODS_PER_RUN = 60;

/**
 * Аренда машин (раздел 8 ТЗ).
 *
 * Парк не участвует в договоре между водителем и владельцем: он ведёт учёт
 * и принимает оплату с баланса водителя. Автосписания нет — водитель платит
 * кнопкой, поэтому вся логика крутится вокруг двух чисел: сколько начислено
 * за период и сколько из этого оплачено.
 */
@Injectable()
export class RentService {
  private readonly logger = new Logger(RentService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly fleet: FleetService,
    private readonly settings: SettingsService,
    private readonly audit: AuditService,
    private readonly notifications: NotificationsService,
  ) {}

  // ── Начисление периодов ────────────────────────────────────────────────────

  /**
   * Создаёт недостающие начисления по активным договорам.
   * Период привязан к дате начала договора, а не к календарю: договор с
   * понедельника считается понедельничными неделями.
   */
  async ensureInvoices(now = new Date()): Promise<{ created: number }> {
    const contracts = await this.prisma.rentContract.findMany({
      where: {
        status: RentContractStatus.ACTIVE,
        startsAt: { lte: now },
        OR: [{ endsAt: null }, { endsAt: { gt: now } }],
      },
      include: { invoices: { orderBy: { periodStart: 'desc' }, take: 1 } },
    });

    let created = 0;
    for (const contract of contracts) {
      const last = contract.invoices[0];
      let periodStart = last ? last.periodEnd : contract.startsAt;

      for (let i = 0; i < MAX_PERIODS_PER_RUN && periodStart <= now; i++) {
        const periodEnd = addPeriod(periodStart, contract.period);
        if (contract.endsAt && periodStart >= contract.endsAt) break;

        await this.prisma.rentInvoice.create({
          data: {
            contractId: contract.id,
            periodStart,
            periodEnd,
            amountDue: contract.amount,
            dueAt: new Date(periodStart.getTime() + contract.dueHours * 3600_000),
          },
        }).catch((e) => {
          // Уникальный индекс (contractId, periodStart) — параллельный проход
          // не создаст второе начисление за тот же период.
          if (!(e instanceof Prisma.PrismaClientKnownRequestError && e.code === 'P2002')) throw e;
        });

        created += 1;
        periodStart = periodEnd;
      }
    }

    if (created > 0) this.logger.log(`Начислено периодов аренды: ${created}`);
    return { created };
  }

  // ── Экран водителя ─────────────────────────────────────────────────────────

  async getRentScreen(driverId: string): Promise<RentScreen | null> {
    const contract = await this.prisma.rentContract.findFirst({
      where: { driverId, status: RentContractStatus.ACTIVE },
      include: { car: true, owner: true },
      orderBy: { startsAt: 'desc' },
    });
    if (!contract) return null;

    await this.ensureInvoices();

    const invoices = await this.prisma.rentInvoice.findMany({
      where: { contractId: contract.id },
      orderBy: { periodStart: 'desc' },
      take: 30,
    });

    const now = new Date();
    const current = invoices.find((i) => i.periodStart <= now && i.periodEnd > now) ?? invoices[0] ?? null;

    // Долг — всё неоплаченное по уже закончившимся периодам.
    const debt = invoices
      .filter((i) => i.id !== current?.id && i.status !== RentInvoiceStatus.WRITTEN_OFF)
      .reduce((sum, i) => sum + Math.max(0, i.amountDue - i.amountPaid), 0);

    const balance = await this.fleet.getBalance(driverId);
    const currentRemaining = current ? Math.max(0, current.amountDue - current.amountPaid) : 0;
    const payableNow = Math.max(0, Math.min(currentRemaining + debt, balance.balance));

    const payments = await this.prisma.rentPayment.findMany({
      where: { driverId, paidAt: { not: null } },
      orderBy: { paidAt: 'desc' },
      take: 20,
      include: { invoice: { select: { periodStart: true } } },
    });

    const earned = current
      ? await this.earnedInPeriod(driverId, current.periodStart, min(current.periodEnd, now))
      : 0;

    return {
      contract: {
        id: contract.id,
        car: {
          brand: contract.car.brand,
          model: contract.car.model,
          year: contract.car.year,
          plate: contract.car.plate,
        },
        ownerName: contract.owner.fullName,
        amount: contract.amount,
        period: contract.period,
        startsAt: contract.startsAt.toISOString(),
        endsAt: contract.endsAt?.toISOString() ?? null,
      },
      current: current
        ? {
            invoiceId: current.id,
            periodStart: current.periodStart.toISOString(),
            periodEnd: current.periodEnd.toISOString(),
            dueAt: current.dueAt.toISOString(),
            amountDue: current.amountDue,
            amountPaid: current.amountPaid,
            earned,
            // «Хватает на аренду»: заработка за период уже достаточно.
            enough: earned >= current.amountDue,
            isOverdue: current.dueAt < now && current.amountPaid < current.amountDue,
          }
        : null,
      debt,
      payableNow,
      payments: payments.map((p) => ({
        id: p.id,
        amount: p.amount,
        paidAt: p.paidAt?.toISOString() ?? null,
        periodStart: p.invoice.periodStart.toISOString(),
      })),
    };
  }

  /**
   * Заработок водителя за период — вторая шкала на экране.
   * Считаем то, что остаётся водителю: стоимость заказов минус комиссия парка.
   */
  private async earnedInPeriod(driverId: string, from: Date, to: Date): Promise<number> {
    const agg = await this.prisma.order.aggregate({
      where: { driverId, isCancelled: false, completedAt: { gte: from, lte: to } },
      _sum: { price: true, parkCommission: true },
    });
    return Math.max(0, (agg._sum.price ?? 0) - (agg._sum.parkCommission ?? 0));
  }

  // ── Оплата ─────────────────────────────────────────────────────────────────

  /**
   * Оплата аренды с баланса во Fleet. Списать можно всю сумму или часть,
   * но не больше остатка по начислению и не больше того, что есть на балансе.
   *
   * Порядок шагов выбран так, чтобы обрыв связи не привёл к двойному списанию:
   * сначала запись с ключом идемпотентности, потом списание с externalRef,
   * равным её id, и только потом — зачёт оплаты.
   */
  async pay(params: {
    driverId: string;
    invoiceId: string;
    amount: number;
    idempotencyKey: string;
    ip?: string;
  }): Promise<{ id: string; amount: number; paid: boolean }> {
    const existing = await this.prisma.rentPayment.findUnique({
      where: { idempotencyKey: params.idempotencyKey },
    });
    if (existing) {
      if (existing.driverId !== params.driverId) {
        throw new DomainError(ErrorCode.CONFLICT, 'Ключ занят другой оплатой');
      }
      // Повтор после обрыва: доводим до конца ту же оплату, а не создаём новую.
      if (!existing.paidAt) await this.settlePayment(existing.id);
      const fresh = await this.prisma.rentPayment.findUniqueOrThrow({ where: { id: existing.id } });
      return { id: fresh.id, amount: fresh.amount, paid: fresh.paidAt !== null };
    }

    const invoice = await this.prisma.rentInvoice.findUnique({
      where: { id: params.invoiceId },
      include: { contract: true },
    });
    if (!invoice) throw new DomainError(ErrorCode.NOT_FOUND, 'Начисление не найдено');
    if (invoice.contract.driverId !== params.driverId) {
      throw new DomainError(ErrorCode.FORBIDDEN, 'Это начисление другого водителя');
    }

    const remaining = Math.max(0, invoice.amountDue - invoice.amountPaid);
    if (remaining === 0) throw new DomainError(ErrorCode.CONFLICT, 'Этот период уже оплачен');
    if (params.amount > remaining) {
      throw new DomainError(
        ErrorCode.VALIDATION_FAILED,
        `К оплате осталось ${formatDram(remaining)}`,
      );
    }

    // Баланс спрашиваем заново: списываем ровно то, что есть.
    const balance = await this.fleet.getBalance(params.driverId, { forceRefresh: true });
    if (params.amount > balance.balance) {
      throw new DomainError(
        ErrorCode.PAYOUT_AMOUNT_EXCEEDS_AVAILABLE,
        `На балансе ${formatDram(Math.max(0, balance.balance))}`,
      );
    }

    const parkPercentBp =
      invoice.contract.parkPercentBp ?? (await this.settings.getNumber('rent.park_percent_bp_default'));

    const payment = await this.prisma.rentPayment.create({
      data: {
        invoiceId: invoice.id,
        driverId: params.driverId,
        amount: params.amount,
        parkFee: applyBasisPoints(params.amount, parkPercentBp),
        idempotencyKey: params.idempotencyKey,
      },
    });

    await this.settlePayment(payment.id, params.ip);

    const fresh = await this.prisma.rentPayment.findUniqueOrThrow({ where: { id: payment.id } });
    return { id: fresh.id, amount: fresh.amount, paid: fresh.paidAt !== null };
  }

  /**
   * Доводит оплату до конца: списывает во Fleet и зачитывает её.
   * Вызывается и при обычной оплате, и фоновой задачей для зависших.
   */
  private async settlePayment(paymentId: string, ip?: string): Promise<void> {
    const payment = await this.prisma.rentPayment.findUniqueOrThrow({
      where: { id: paymentId },
      include: { driver: true, invoice: { include: { contract: { include: { owner: true } } } } },
    });
    if (payment.paidAt) return;

    if (!payment.driver.fleetDriverId) {
      throw new DomainError(ErrorCode.DRIVER_NOT_FOUND_IN_FLEET, 'У водителя нет профиля во Fleet');
    }

    let fleetTxId = payment.fleetTxId;
    if (!fleetTxId) {
      try {
        const charged = await this.fleet.charge({
          fleetDriverId: payment.driver.fleetDriverId,
          amount: payment.amount,
          // Тот же ключ при повторе — Fleet не спишет второй раз.
          externalRef: `rent:${payment.id}`,
          description: `ARTAX rent ${payment.id}`,
        });
        fleetTxId = charged.fleetTxId;
      } catch (e) {
        await this.prisma.rentPayment.update({
          where: { id: payment.id },
          data: { lastError: (e as Error).message.slice(0, 500) },
        });
        throw e;
      }
    }

    const paidAt = new Date();
    await this.prisma.$transaction(async (tx) => {
      await tx.rentPayment.update({
        where: { id: payment.id },
        data: { fleetTxId, paidAt, lastError: null },
      });

      const invoice = await tx.rentInvoice.findUniqueOrThrow({ where: { id: payment.invoiceId } });
      const amountPaid = invoice.amountPaid + payment.amount;
      await tx.rentInvoice.update({
        where: { id: invoice.id },
        data: {
          amountPaid,
          status:
            amountPaid >= invoice.amountDue
              ? RentInvoiceStatus.PAID
              : invoice.dueAt < paidAt
                ? RentInvoiceStatus.OVERDUE
                : RentInvoiceStatus.PARTIALLY_PAID,
        },
      });

      await tx.ledgerEntry.create({
        data: {
          wallet: WalletKind.MONEY,
          type: LedgerEntryType.RENT_PAYMENT,
          amount: -payment.amount,
          driverId: payment.driverId,
          rentPaymentId: payment.id,
          idempotencyKey: `rent:${payment.id}:paid`,
          comment: `Аренда ${payment.invoice.contract.id}`,
        },
      });

      await this.audit.record(tx, {
        actorType: AuditActorType.DRIVER,
        actorId: payment.driverId,
        action: AuditAction.RENT_PAID,
        entityType: 'RentPayment',
        entityId: payment.id,
        summary: `Оплачена аренда ${formatDram(payment.amount)}`,
        after: { fleetTxId, parkFee: payment.parkFee } as Prisma.InputJsonValue,
        ip: ip ?? null,
      });
    });

    await this.notifications.notifyDriver(payment.driverId, 'RENT', 'notifications.rentPaid', {
      amount: formatDram(payment.amount),
    });
    await this.notifyOwner(payment.invoice.contract.ownerId, 'notifications.ownerRentPaid', {
      driver: `${payment.driver.lastName} ${payment.driver.firstName}`,
      amount: formatDram(payment.amount),
    });
  }

  /** Повторяет оплаты, которые не дошли до конца из-за обрыва связи. */
  async settleUnfinishedPayments(): Promise<{ settled: number; failed: number }> {
    const stuck = await this.prisma.rentPayment.findMany({
      where: { paidAt: null, createdAt: { lt: new Date(Date.now() - 60_000) } },
      take: 50,
      select: { id: true },
    });

    let settled = 0;
    let failed = 0;
    for (const p of stuck) {
      try {
        await this.settlePayment(p.id);
        settled += 1;
      } catch {
        failed += 1;
      }
    }
    return { settled, failed };
  }

  // ── Просрочка и напоминания ────────────────────────────────────────────────

  /**
   * Срок прошёл — напоминание водителю, уведомление владельцу машины,
   * а через N дней и оператору (раздел 8 ТЗ, пункты 2 и 3).
   */
  async processDueDates(now = new Date()): Promise<void> {
    const reminderHours = await this.settings.getNumber('rent.due_reminder_hours');
    const operatorAfterDays = await this.settings.getNumber('rent.notify_operator_after_days');

    // Напоминание заранее.
    const soon = await this.prisma.rentInvoice.findMany({
      where: {
        reminderSentAt: null,
        status: { in: [RentInvoiceStatus.OPEN, RentInvoiceStatus.PARTIALLY_PAID] },
        dueAt: { gt: now, lte: new Date(now.getTime() + reminderHours * 3600_000) },
      },
      include: { contract: true },
      take: 200,
    });
    for (const inv of soon) {
      await this.notifications.notifyDriver(inv.contract.driverId, 'RENT', 'notifications.rentDueTomorrow', {
        amount: formatDram(inv.amountDue - inv.amountPaid),
      });
      await this.prisma.rentInvoice.update({
        where: { id: inv.id },
        data: { reminderSentAt: now },
      });
    }

    // Просрочка.
    const overdue = await this.prisma.rentInvoice.findMany({
      where: {
        status: { in: [RentInvoiceStatus.OPEN, RentInvoiceStatus.PARTIALLY_PAID] },
        dueAt: { lte: now },
      },
      include: { contract: { include: { owner: true, driver: true } } },
      take: 200,
    });

    for (const inv of overdue) {
      const left = inv.amountDue - inv.amountPaid;
      await this.prisma.rentInvoice.update({
        where: { id: inv.id },
        data: { status: RentInvoiceStatus.OVERDUE },
      });

      if (!inv.overdueNotifiedAt) {
        await this.notifications.notifyDriver(inv.contract.driverId, 'RENT', 'notifications.rentOverdue', {
          amount: formatDram(left),
        });
        await this.notifyOwner(inv.contract.ownerId, 'notifications.ownerRentOverdue', {
          driver: `${inv.contract.driver.lastName} ${inv.contract.driver.firstName}`,
          amount: formatDram(left),
        });
        await this.prisma.rentInvoice.update({
          where: { id: inv.id },
          data: { overdueNotifiedAt: now },
        });
      }

      const daysOverdue = Math.floor((now.getTime() - inv.dueAt.getTime()) / 86_400_000);
      if (daysOverdue >= operatorAfterDays && !inv.operatorNotifiedAt) {
        await this.notifications.notifyOperators('Долг по аренде', {
          contractId: inv.contractId,
          driverId: inv.contract.driverId,
          amount: left,
          daysOverdue,
        });
        await this.prisma.rentInvoice.update({
          where: { id: inv.id },
          data: { operatorNotifiedAt: now },
        });
      }
    }
  }

  // ── Кабинет владельца машины ───────────────────────────────────────────────

  async getOwnerOverview(ownerId: string) {
    const [cars, payouts] = await Promise.all([
      this.prisma.car.findMany({
        where: { ownerId },
        include: {
          rentContracts: {
            where: { status: RentContractStatus.ACTIVE },
            include: { driver: true, invoices: true },
            take: 1,
          },
        },
      }),
      this.prisma.ownerPayout.findMany({
        where: { ownerId },
        orderBy: { createdAt: 'desc' },
        take: 20,
      }),
    ]);

    const since = new Date(Date.now() - 30 * 86_400_000);
    const today = startOfDay(new Date());

    const result = [];
    for (const car of cars) {
      const contract = car.rentContracts[0] ?? null;
      const driver = contract?.driver ?? null;

      let quality = { avgRating: null as number | null, complaints: 0, orders: 0 };
      let onLineToday = false;

      if (driver) {
        const orders = await this.prisma.order.aggregate({
          where: { driverId: driver.id, carId: car.id, completedAt: { gte: since }, isCancelled: false },
          _avg: { rating: true },
          _count: true,
        });
        const complaints = await this.prisma.order.count({
          where: { driverId: driver.id, carId: car.id, completedAt: { gte: since }, hasComplaint: true },
        });
        quality = {
          avgRating: orders._avg.rating ?? null,
          complaints,
          orders: orders._count ?? 0,
        };

        const day = await this.prisma.driverDay.findFirst({
          where: { driverId: driver.id, date: today },
        });
        onLineToday = (day?.onlineMinutes ?? 0) > 0 || (day?.ordersCount ?? 0) > 0;
      }

      const accrued = contract?.invoices.reduce((s, i) => s + i.amountDue, 0) ?? 0;
      const paid = contract?.invoices.reduce((s, i) => s + i.amountPaid, 0) ?? 0;
      const nextDue = contract?.invoices
        .filter((i) => i.amountPaid < i.amountDue)
        .sort((a, b) => a.dueAt.getTime() - b.dueAt.getTime())[0];

      result.push({
        carId: car.id,
        brand: car.brand,
        model: car.model,
        year: car.year,
        plate: car.plate,
        // Заработок водителя владельцу машины не показывается (раздел 8 ТЗ).
        driver: driver
          ? { id: driver.id, name: `${driver.lastName} ${driver.firstName}`, onLineToday }
          : null,
        contract: contract
          ? {
              id: contract.id,
              amount: contract.amount,
              period: contract.period,
              accrued,
              paid,
              debt: Math.max(0, accrued - paid),
              nextDueAt: nextDue?.dueAt.toISOString() ?? null,
            }
          : null,
        quality,
      });
    }

    return {
      cars: result,
      pendingPayout: await this.pendingOwnerAmount(ownerId),
      payouts: payouts.map((p) => ({
        id: p.id,
        amount: p.amount,
        parkFee: p.parkFee,
        status: p.status,
        paidAt: p.paidAt?.toISOString() ?? null,
        periodStart: p.periodStart.toISOString(),
        periodEnd: p.periodEnd.toISOString(),
      })),
    };
  }

  async getOwnerCarDays(ownerId: string, carId: string, from: Date, to: Date) {
    const car = await this.prisma.car.findFirst({ where: { id: carId, ownerId } });
    if (!car) throw new DomainError(ErrorCode.FORBIDDEN, 'Это не ваша машина');

    const contract = await this.prisma.rentContract.findFirst({
      where: { carId, status: RentContractStatus.ACTIVE },
    });
    if (!contract) return { days: [] };

    const days = await this.prisma.driverDay.findMany({
      where: { driverId: contract.driverId, date: { gte: from, lte: to } },
      orderBy: { date: 'desc' },
    });

    return {
      days: days.map((d) => ({
        date: d.date.toISOString(),
        onLine: d.onlineMinutes > 0 || d.ordersCount > 0,
        onlineMinutes: d.onlineMinutes,
        ordersCount: d.ordersCount,
        avgRating: d.avgRating,
        // earnings сознательно не отдаём.
      })),
    };
  }

  /** Накоплено к выплате владельцу: оплаченная аренда минус процент парка. */
  async pendingOwnerAmount(ownerId: string): Promise<number> {
    const agg = await this.prisma.rentPayment.aggregate({
      where: {
        ownerPayoutId: null,
        paidAt: { not: null },
        invoice: { contract: { ownerId } },
      },
      _sum: { amount: true, parkFee: true },
    });
    return Math.max(0, (agg._sum.amount ?? 0) - (agg._sum.parkFee ?? 0));
  }

  // ── Договоры и выплаты владельцам (оператор) ───────────────────────────────

  async createContract(
    input: {
      driverId: string;
      ownerId: string;
      carId: string;
      amount: number;
      period: RentPeriod;
      dueHours: number;
      startsAt: Date;
      endsAt?: Date;
      parkPercentBp?: number;
    },
    admin: { id: string; name: string; ip?: string },
  ) {
    const active = await this.prisma.rentContract.findFirst({
      where: { carId: input.carId, status: RentContractStatus.ACTIVE },
    });
    if (active) {
      throw new DomainError(ErrorCode.CONFLICT, 'На этой машине уже есть действующий договор');
    }

    const contract = await this.prisma.$transaction(async (tx) => {
      const created = await tx.rentContract.create({
        data: {
          driverId: input.driverId,
          ownerId: input.ownerId,
          carId: input.carId,
          amount: input.amount,
          period: input.period,
          dueHours: input.dueHours,
          startsAt: input.startsAt,
          endsAt: input.endsAt ?? null,
          parkPercentBp: input.parkPercentBp ?? null,
          status: RentContractStatus.ACTIVE,
          createdByAdminId: admin.id,
        },
        include: { car: true, driver: true, owner: true },
      });

      // Машина закрепляется за водителем: по ней считается кабинет владельца.
      await tx.driver.update({ where: { id: input.driverId }, data: { carId: input.carId } });

      await this.audit.record(tx, {
        actorType: AuditActorType.ADMIN,
        actorId: admin.id,
        actorName: admin.name,
        action: AuditAction.RENT_CONTRACT_CREATED,
        entityType: 'RentContract',
        entityId: created.id,
        summary: `Договор аренды ${created.car.plate}: ${created.driver.lastName} ${created.driver.firstName}, ${formatDram(created.amount)} за ${input.period === RentPeriod.DAY ? 'день' : 'неделю'}`,
        after: {
          amount: created.amount,
          period: created.period,
          parkPercentBp: created.parkPercentBp,
        } as Prisma.InputJsonValue,
        ip: admin.ip ?? null,
      });

      return created;
    });

    await this.ensureInvoices();
    return contract;
  }

  async listContracts() {
    return this.prisma.rentContract.findMany({
      orderBy: { createdAt: 'desc' },
      take: 200,
      include: {
        car: true,
        owner: true,
        driver: { select: { id: true, firstName: true, lastName: true, phone: true } },
        invoices: { select: { amountDue: true, amountPaid: true, dueAt: true, status: true } },
      },
    });
  }

  /** Список долгов для админки: кто, сколько и сколько дней просрочил. */
  async listDebts() {
    const overdue = await this.prisma.rentInvoice.findMany({
      where: {
        status: { in: [RentInvoiceStatus.OVERDUE, RentInvoiceStatus.OPEN, RentInvoiceStatus.PARTIALLY_PAID] },
        dueAt: { lt: new Date() },
      },
      include: {
        contract: {
          include: { car: true, owner: true, driver: { select: { firstName: true, lastName: true, phone: true } } },
        },
      },
      orderBy: { dueAt: 'asc' },
      take: 200,
    });

    return overdue
      .filter((i) => i.amountPaid < i.amountDue)
      .map((i) => ({
        invoiceId: i.id,
        contractId: i.contractId,
        plate: i.contract.car.plate,
        ownerName: i.contract.owner.fullName,
        driverName: `${i.contract.driver.lastName} ${i.contract.driver.firstName}`,
        driverPhone: i.contract.driver.phone,
        amountLeft: i.amountDue - i.amountPaid,
        dueAt: i.dueAt.toISOString(),
        daysOverdue: Math.floor((Date.now() - i.dueAt.getTime()) / 86_400_000),
      }));
  }

  /**
   * Выплата владельцу машины. Переводит оператор вне системы и отмечает здесь;
   * мы фиксируем, какие именно оплаты в неё вошли, чтобы не выплатить дважды.
   */
  async payOwner(
    ownerId: string,
    admin: { id: string; name: string; ip?: string },
    note?: string,
  ): Promise<{ id: string; amount: number }> {
    const payments = await this.prisma.rentPayment.findMany({
      where: { ownerPayoutId: null, paidAt: { not: null }, invoice: { contract: { ownerId } } },
      select: { id: true, amount: true, parkFee: true, paidAt: true },
      orderBy: { paidAt: 'asc' },
    });
    if (payments.length === 0) {
      throw new DomainError(ErrorCode.CONFLICT, 'Нечего выплачивать');
    }

    const gross = payments.reduce((s, p) => s + p.amount, 0);
    const parkFee = payments.reduce((s, p) => s + p.parkFee, 0);
    const amount = gross - parkFee;

    const periodStart = payments[0]?.paidAt ?? new Date();
    const periodEnd = payments[payments.length - 1]?.paidAt ?? new Date();

    const payout = await this.prisma.$transaction(async (tx) => {
      const created = await tx.ownerPayout.create({
        data: {
          ownerId,
          amount,
          parkFee,
          status: 'PAID',
          periodStart,
          periodEnd,
          note: note ?? null,
          paidByAdminId: admin.id,
          paidAt: new Date(),
        },
      });

      await tx.rentPayment.updateMany({
        where: { id: { in: payments.map((p) => p.id) } },
        data: { ownerPayoutId: created.id },
      });

      await tx.ledgerEntry.create({
        data: {
          wallet: WalletKind.MONEY,
          type: LedgerEntryType.OWNER_PAYOUT,
          amount: -amount,
          ownerId,
          idempotencyKey: `ownerPayout:${created.id}`,
          comment: note ?? null,
          createdByAdminId: admin.id,
        },
      });

      await this.audit.record(tx, {
        actorType: AuditActorType.ADMIN,
        actorId: admin.id,
        actorName: admin.name,
        action: AuditAction.OWNER_PAYOUT_PAID,
        entityType: 'OwnerPayout',
        entityId: created.id,
        summary: `Выплата владельцу ${formatDram(amount)} (процент парка ${formatDram(parkFee)})`,
        reason: note ?? null,
        ip: admin.ip ?? null,
      });

      return created;
    });

    await this.notifyOwner(ownerId, 'notifications.ownerPayout', { amount: formatDram(amount) });
    return { id: payout.id, amount: payout.amount };
  }

  private async notifyOwner(
    ownerId: string,
    templateKey: string,
    params: Record<string, string | number>,
  ): Promise<void> {
    const owner = await this.prisma.carOwner.findUnique({
      where: { id: ownerId },
      select: { userId: true },
    });
    if (!owner?.userId) return;
    await this.notifications.notifyUser(owner.userId, 'RENT', templateKey, params);
  }
}

function addPeriod(from: Date, period: RentPeriod): Date {
  const next = new Date(from);
  next.setDate(next.getDate() + (period === RentPeriod.WEEK ? 7 : 1));
  return next;
}

function startOfDay(date: Date): Date {
  return new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate()));
}

function min(a: Date, b: Date): Date {
  return a < b ? a : b;
}
