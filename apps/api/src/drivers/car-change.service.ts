import { Injectable } from '@nestjs/common';
import { DomainError, ErrorCode, FLEET_COLOR_NAMES, type CarInput } from '@artax/shared';
import { AuditActorType, Prisma } from '@prisma/client';

import { AuditAction, AuditService } from '../common/audit.service';
import { normalizePlate } from '../common/crypto.service';
import { PrismaService } from '../common/prisma.service';
import { FleetService } from '../fleet/fleet.service';
import { NotificationsService } from '../notifications/notifications.service';

/**
 * Водитель сам меняет машину в профиле.
 *
 * Машину заводим во Fleet и закрепляем за водителем — тогда новая машина
 * сразу работает в Яндекс Про. Если машина с этим госномером в парке уже
 * есть, второй раз её не создаём, а просто закрепляем.
 *
 * Деньги и реквизиты это не трогает, поэтому звонка не требует, но
 * операторы получают уведомление, а смена пишется в журнал.
 */
@Injectable()
export class CarChangeService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly fleet: FleetService,
    private readonly audit: AuditService,
    private readonly notifications: NotificationsService,
  ) {}

  async changeCar(driverId: string, input: CarInput): Promise<{ ok: true }> {
    const driver = await this.prisma.driver.findUniqueOrThrow({
      where: { id: driverId },
      include: { car: true },
    });
    if (!driver.fleetDriverId) {
      throw new DomainError(ErrorCode.CONFLICT, 'Профиль ещё не подключён к Fleet — смену машины сделает оператор');
    }
    const plate = normalizePlate(input.plate);
    if (driver.car?.plate === plate) {
      throw new DomainError(ErrorCode.CONFLICT, 'Эта машина уже ваша');
    }

    const known = await this.prisma.car.findUnique({ where: { plate } });
    let fleetCarId = known?.fleetCarId ?? null;

    try {
      if (!fleetCarId) {
        // Ключ привязан к водителю и госномеру: повтор после обрыва связи
        // вернёт ту же машину, а не создаст вторую.
        ({ fleetCarId } = await this.fleet.findOrCreateCar({
          idempotencyKey: `${driverId}-${plate}`,
          brand: input.brand,
          model: input.model,
          year: input.year,
          color: FLEET_COLOR_NAMES[input.color],
          plate,
          vin: input.vin ?? null,
          registrationCertificate: input.sts,
        }));
      }
      await this.fleet.bindCar({ fleetDriverId: driver.fleetDriverId, fleetCarId: fleetCarId! });
    } catch (e) {
      const details = (e as DomainError)?.details as { body?: string } | undefined;
      let reason = (e as Error).message;
      try {
        reason = (JSON.parse(details?.body ?? '') as { message?: string }).message ?? reason;
      } catch {
        /* тело не JSON */
      }
      throw new DomainError(ErrorCode.FLEET_UNAVAILABLE, `Fleet не принял машину: ${reason}`);
    }

    await this.prisma.$transaction(async (tx) => {
      const car = await tx.car.upsert({
        where: { plate },
        create: { brand: input.brand, model: input.model, year: input.year, plate, fleetCarId },
        update: known?.fleetCarId ? {} : { fleetCarId },
      });
      await tx.driver.update({ where: { id: driverId }, data: { carId: car.id } });
      await this.audit.record(tx, {
        actorType: AuditActorType.DRIVER,
        actorId: driver.userId,
        action: AuditAction.DRIVER_CAR_CHANGED,
        entityType: 'Driver',
        entityId: driverId,
        summary: `Сменил машину: ${driver.car ? `${driver.car.brand} ${driver.car.model} ${driver.car.plate}` : 'не было'} → ${input.brand} ${input.model} ${plate}`,
        ...(driver.car ? { before: { plate: driver.car.plate } as Prisma.InputJsonValue } : {}),
        after: { plate, fleetCarId, vin: input.vin, sts: input.sts, custom: input.custom ?? false } as Prisma.InputJsonValue,
      });
    });

    await this.notifications.notifyOperators('Водитель сменил машину', {
      driver: `${driver.lastName} ${driver.firstName}`,
      car: `${input.brand} ${input.model} ${input.year}, ${plate}`,
      ...(input.custom ? { note: 'Марки или модели нет в списке Яндекса — проверьте' } : {}),
    });
    return { ok: true };
  }
}
