import { DriversService } from './drivers.service';
import type { FleetDriverProfile } from '../fleet/fleet.types';

/**
 * Сверка водителей с Fleet: новичок заводится сам, изменения доходят,
 * а неизменившиеся профили не перезаписываются каждые 5 минут.
 */

const HIRED = new Date('2026-11-01T00:00:00Z');

function profile(extra: Partial<FleetDriverProfile> = {}): FleetDriverProfile {
  return {
    fleetDriverId: 'f1',
    firstName: 'Арам',
    lastName: 'Акопян',
    middleName: null,
    phone: '37477000001',
    licenseNumber: null,
    isActive: true,
    hiredAt: HIRED,
    firedAt: null,
    workRuleId: null,
    isCourier: false,
    idramAccount: null,
    car: null,
    ...extra,
  } as FleetDriverProfile;
}

function setup(existing: Array<Record<string, unknown>> = []) {
  const prisma = {
    driver: {
      findMany: jest.fn().mockResolvedValue(existing),
      findUnique: jest.fn().mockResolvedValue(null),
      create: jest.fn(),
      update: jest.fn(),
    },
    workRule: { findMany: jest.fn().mockResolvedValue([]) },
    car: { upsert: jest.fn().mockResolvedValue({ id: 'car1' }) },
  };
  const crypto = { blindIndex: (v: string) => `h:${v}`, encrypt: (v: string) => `enc:${v}` };
  const service = new DriversService(prisma as never, crypto as never, {} as never);
  return { service, prisma };
}

/** Как профиль выглядит у нас после прошлой сверки. */
const stored = {
  id: 'd1',
  fleetDriverId: 'f1',
  firstName: 'Арам',
  lastName: 'Акопян',
  middleName: null,
  phoneHash: 'h:37477000001',
  licenseHash: null,
  status: 'ACTIVE',
  hiredAt: HIRED,
  firedAt: null,
  workRuleId: null,
  car: null,
};

describe('сверка водителей с Fleet', () => {
  it('новичка во Fleet заводит у нас', async () => {
    const s = setup();
    const r = await s.service.syncDriversFromFleet([profile()]);
    expect(r.created).toBe(1);
    expect(s.prisma.driver.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ fleetDriverId: 'f1', phoneHash: 'h:37477000001', status: 'ACTIVE' }),
      }),
    );
  });

  it('ничего не поменялось — ничего не пишет', async () => {
    const s = setup([stored]);
    const r = await s.service.syncDriversFromFleet([profile()]);
    expect(r).toEqual({ created: 0, updated: 0 });
    expect(s.prisma.driver.update).not.toHaveBeenCalled();
  });

  it('уволили во Fleet — у нас статус «уволен»', async () => {
    const s = setup([stored]);
    const fired = new Date('2026-11-17T00:00:00Z');
    await s.service.syncDriversFromFleet([profile({ firedAt: fired })]);
    expect(s.prisma.driver.update).toHaveBeenCalledWith(
      expect.objectContaining({ data: expect.objectContaining({ status: 'FIRED', firedAt: fired }) }),
    );
  });

  it('сменился телефон — обновляет и номер, и хэш для входа', async () => {
    const s = setup([stored]);
    await s.service.syncDriversFromFleet([profile({ phone: '37491000002' })]);
    expect(s.prisma.driver.update).toHaveBeenCalledWith(
      expect.objectContaining({ data: expect.objectContaining({ phoneHash: 'h:37491000002' }) }),
    );
  });

  it('курьеров не заводит', async () => {
    const s = setup();
    const r = await s.service.syncDriversFromFleet([profile({ isCourier: true })]);
    expect(r.created).toBe(0);
    expect(s.prisma.driver.create).not.toHaveBeenCalled();
  });

  it('привязку к Telegram не трогает', async () => {
    const s = setup([stored]);
    await s.service.syncDriversFromFleet([profile({ lastName: 'Акопян-Новый' })]);
    const data = s.prisma.driver.update.mock.calls[0][0].data;
    expect(data).not.toHaveProperty('userId');
  });
});
