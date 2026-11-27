import { Body, Controller, Get, Post } from '@nestjs/common';
import {
  createCarOwnerSchema,
  createCarSchema,
  createRentContractSchema,
  payOwnerSchema,
  type CreateCar,
  type CreateCarOwner,
  type CreateRentContract,
  type PayOwner,
} from '@artax/shared';
import { RentPeriod } from '@prisma/client';

import { ClientIp, CurrentUser, Roles, type RequestUser } from '../auth/auth.types';
import { CryptoService, normalizePhone } from '../common/crypto.service';
import { IdempotencyService } from '../common/idempotency.service';
import { PrismaService } from '../common/prisma.service';
import { zodBody } from '../common/zod.pipe';
import { RentService } from './rent.service';

/** Раздел «Аренда» в админке: машины и владельцы, договоры, долги, выплаты. */
@Controller('admin/rent')
@Roles('OPERATOR', 'PARK_OWNER')
export class AdminRentController {
  constructor(
    private readonly rent: RentService,
    private readonly prisma: PrismaService,
    private readonly crypto: CryptoService,
    private readonly idempotency: IdempotencyService,
  ) {}

  private actor(user: RequestUser, ip?: string) {
    return { id: user.sub, name: user.name ?? user.sub, ip };
  }

  // ── Владельцы и машины ─────────────────────────────────────────────────────

  @Get('owners')
  async owners() {
    const owners = await this.prisma.carOwner.findMany({
      orderBy: { createdAt: 'desc' },
      include: { cars: true, user: { select: { telegramUsername: true } } },
    });

    return Promise.all(
      owners.map(async (o) => ({
        id: o.id,
        fullName: o.fullName,
        phone: o.phone,
        note: o.note,
        // Привязан ли Telegram: до первого входа по номеру его нет.
        linked: o.userId !== null,
        telegramUsername: o.user?.telegramUsername ?? null,
        cars: o.cars.map((c) => ({ id: c.id, plate: c.plate, brand: c.brand, model: c.model })),
        pendingPayout: await this.rent.pendingOwnerAmount(o.id),
      })),
    );
  }

  /**
   * Оператор заводит владельца заранее. Вход владелец получит сам, поделившись
   * тем же номером в боте, — роль выдаётся по совпадению телефона.
   */
  @Post('owners')
  async createOwner(@Body(zodBody(createCarOwnerSchema)) body: CreateCarOwner) {
    const phone = normalizePhone(body.phone);
    return this.prisma.carOwner.create({
      data: {
        fullName: body.fullName,
        phone,
        phoneHash: this.crypto.blindIndex(phone),
        note: body.note ?? null,
      },
    });
  }

  @Get('cars')
  async cars() {
    return this.prisma.car.findMany({
      orderBy: { createdAt: 'desc' },
      include: {
        owner: { select: { id: true, fullName: true } },
        rentContracts: { where: { status: 'ACTIVE' }, select: { id: true } },
      },
    });
  }

  @Post('cars')
  async createCar(@Body(zodBody(createCarSchema)) body: CreateCar) {
    return this.prisma.car.upsert({
      where: { plate: body.plate },
      create: {
        brand: body.brand,
        model: body.model,
        year: body.year,
        plate: body.plate,
        ownerId: body.ownerId ?? null,
      },
      update: { ownerId: body.ownerId ?? undefined },
    });
  }

  // ── Договоры ───────────────────────────────────────────────────────────────

  @Get('contracts')
  async contracts() {
    return this.rent.listContracts();
  }

  @Post('contracts')
  async createContract(
    @CurrentUser() user: RequestUser,
    @Body(zodBody(createRentContractSchema)) body: CreateRentContract,
    @ClientIp() ip?: string,
  ) {
    return this.rent.createContract(
      {
        driverId: body.driverId,
        ownerId: body.ownerId,
        carId: body.carId,
        amount: body.amount,
        period: body.period === 'WEEK' ? RentPeriod.WEEK : RentPeriod.DAY,
        dueHours: body.dueHours,
        startsAt: new Date(body.startsAt),
        endsAt: body.endsAt ? new Date(body.endsAt) : undefined,
        parkPercentBp: body.parkPercentBp,
      },
      this.actor(user, ip),
    );
  }

  // ── Долги и выплаты владельцам ─────────────────────────────────────────────

  @Get('debts')
  async debts() {
    return this.rent.listDebts();
  }

  /**
   * «Выплачено владельцу». Ключ идемпотентности обязателен: повторное нажатие
   * не должно создать вторую выплату за те же оплаты аренды.
   */
  @Post('owner-payout')
  async payOwner(
    @CurrentUser() user: RequestUser,
    @Body(zodBody(payOwnerSchema)) body: PayOwner,
    @ClientIp() ip?: string,
  ) {
    return this.idempotency.run({
      scope: 'admin.rent.ownerPayout',
      key: body.idempotencyKey,
      request: { ownerId: body.ownerId },
      handler: () => this.rent.payOwner(body.ownerId, this.actor(user, ip), body.note),
    });
  }
}
