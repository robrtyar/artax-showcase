import { DomainError, ErrorCode } from '@artax/shared';

import { CarChangeService } from '../drivers/car-change.service';
import { FleetService } from '../fleet/fleet.service';
import { YandexFleetProvider } from '../fleet/yandex-fleet.provider';
import { AdminService } from './admin.service';

/**
 * «Подключить» заводит водителя во Fleet сам, а водитель сам меняет машину.
 * Проверяем, что во Fleet уходит то, что он примет, повтор не плодит дублей,
 * а отказ Fleet доходит до оператора его же словами.
 */

const fullPayload = {
  firstName: 'Арам',
  lastName: 'Акопян',
  middleName: null,
  phone: '37477123456',
  telegramPhone: '37477123456',
  referralCode: null,
  licenseNumber: 'enc:AB123456',
  licenseCountry: 'ARM',
  licenseIssuedAt: '2018-05-01',
  licenseExpiresAt: '2032-05-01',
  car: {
    brand: 'Toyota',
    model: 'Prius',
    year: 2015,
    color: 'white',
    plate: '34SS123',
    vin: 'JTDKN3DU0F0123456',
    sts: '12AB345678',
  },
};

function setupApprove(opts: { payload?: Record<string, unknown>; fleetFails?: boolean } = {}) {
  const app = { id: 'app1', kind: 'REGISTRATION', status: 'PENDING', userId: 'u-new', payload: opts.payload ?? fullPayload };
  const tx = {
    car: { upsert: jest.fn().mockResolvedValue({ id: 'car1' }) },
    driver: { create: jest.fn().mockResolvedValue({ id: 'd-new' }), update: jest.fn(), findUnique: jest.fn().mockResolvedValue(null) },
    payoutAccount: { create: jest.fn() },
    application: { update: jest.fn() },
    userRole: { upsert: jest.fn() },
  };
  const prisma = {
    application: { findUniqueOrThrow: jest.fn().mockResolvedValue(app) },
    driver: {
      findUnique: jest.fn().mockResolvedValue(null),
      findFirst: jest.fn().mockResolvedValue(null),
      groupBy: jest.fn().mockResolvedValue([{ workRuleId: 'wr-local' }]),
    },
    workRule: {
      findUnique: jest.fn().mockImplementation(async ({ where }: { where: { id?: string; fleetWorkRuleId?: string } }) =>
        where.id ? { fleetWorkRuleId: 'wr-fleet' } : { id: 'wr-local' },
      ),
    },
    $transaction: jest.fn(async (fn: (t: typeof tx) => unknown) => fn(tx)),
  };
  const fleetError = new DomainError(ErrorCode.FLEET_UNAVAILABLE, 'Fleet ответил 400', {
    status: 400,
    body: JSON.stringify({ code: 'invalid', message: 'Неверный номер водительского удостоверения' }),
  });
  const fleet = {
    listDrivers: jest.fn().mockResolvedValue([]),
    canCreateProfiles: () => true,
    findOrCreateCar: jest.fn().mockResolvedValue({ fleetCarId: 'fc1', created: true }),
    createDriver: opts.fleetFails
      ? jest.fn().mockRejectedValue(fleetError)
      : jest.fn().mockResolvedValue({ fleetDriverId: 'fd1' }),
  };
  const settings = {
    get: jest.fn().mockResolvedValue(''),
    getNumber: jest.fn().mockResolvedValue(5),
    getBool: jest.fn().mockResolvedValue(true),
  };
  const crypto = { blindIndex: (v: string) => `h:${v}`, decrypt: (v: string) => v.replace('enc:', '') };
  const service = new AdminService(
    prisma as never,
    crypto as never,
    { record: jest.fn() } as never,
    fleet as never,
    { notifyDriver: jest.fn() } as never,
    { linkFriend: jest.fn() } as never,
    settings as never,
  );
  return { service, fleet, tx, actor: { id: 'admin', name: 'Оператор' } };
}

describe('«Подключить» заводит водителя во Fleet', () => {
  it('сначала машина, потом водитель с ней; данные — в виде, который ждёт Fleet', async () => {
    const s = setupApprove();
    await expect(s.service.approveRegistration('app1', s.actor)).resolves.toEqual({ driverId: 'd-new' });

    expect(s.fleet.findOrCreateCar).toHaveBeenCalledWith(
      expect.objectContaining({ idempotencyKey: 'app1', color: 'Белый', plate: '34SS123' }),
    );
    expect(s.fleet.createDriver).toHaveBeenCalledWith(
      expect.objectContaining({
        idempotencyKey: 'app1',
        phone: '+37477123456',
        license: expect.objectContaining({ number: 'AB123456', country: 'arm' }),
        workRuleId: 'wr-fleet',
        balanceLimit: 5,
        blockOrdersBelowLimit: true,
        fleetCarId: 'fc1',
      }),
    );
    expect(s.tx.driver.create).toHaveBeenCalledWith(
      expect.objectContaining({ data: expect.objectContaining({ fleetDriverId: 'fd1', status: 'ACTIVE', workRuleId: 'wr-local' }) }),
    );
  });

  it('оператор выбрал условия работы — берём их', async () => {
    const s = setupApprove();
    await s.service.approveRegistration('app1', s.actor, { workRuleId: 'wr-chosen' });
    expect(s.fleet.createDriver).toHaveBeenCalledWith(expect.objectContaining({ workRuleId: 'wr-chosen' }));
  });

  it('Fleet отказал — оператор видит причину словами Fleet, у нас ничего не создаётся', async () => {
    const s = setupApprove({ fleetFails: true });
    await expect(s.service.approveRegistration('app1', s.actor)).rejects.toThrow(
      'Fleet не принял анкету: Неверный номер водительского удостоверения',
    );
    expect(s.tx.driver.create).not.toHaveBeenCalled();
  });

  it('оператор вписал ID из кабинета — во Fleet ничего не заводим', async () => {
    const s = setupApprove();
    await s.service.approveRegistration('app1', s.actor, { fleetDriverId: 'manual-1' });
    expect(s.fleet.createDriver).not.toHaveBeenCalled();
  });

  it('анкета без VIN — всё равно заводим, VIN во Fleet не уходит', async () => {
    const { car, ...rest } = fullPayload;
    const s = setupApprove({ payload: { ...rest, car: { ...car, vin: undefined } } });
    await s.service.approveRegistration('app1', s.actor);
    expect(s.fleet.findOrCreateCar).toHaveBeenCalledWith(expect.objectContaining({ vin: null }));
  });

  it('страна ВУ «другая» — во Fleet не заводим, оператор делает вручную', async () => {
    const s = setupApprove({ payload: { ...fullPayload, licenseCountry: 'OTHER' } });
    await s.service.approveRegistration('app1', s.actor);
    expect(s.fleet.findOrCreateCar).not.toHaveBeenCalled();
  });
});

describe('водитель сам меняет машину', () => {
  function setupChange(opts: { knownCar?: { fleetCarId: string | null } | null; fleetDriverId?: string | null } = {}) {
    const driver = {
      id: 'd1',
      userId: 'u1',
      firstName: 'Арам',
      lastName: 'Акопян',
      fleetDriverId: opts.fleetDriverId === undefined ? 'fd1' : opts.fleetDriverId,
      car: { brand: 'Opel', model: 'Astra', plate: '11AA111' },
    };
    const tx = {
      car: { upsert: jest.fn().mockResolvedValue({ id: 'car2' }) },
      driver: { update: jest.fn() },
    };
    const prisma = {
      driver: { findUniqueOrThrow: jest.fn().mockResolvedValue(driver) },
      car: { findUnique: jest.fn().mockResolvedValue(opts.knownCar ? { id: 'car-k', ...opts.knownCar } : null) },
      $transaction: jest.fn(async (fn: (t: typeof tx) => unknown) => fn(tx)),
    };
    const fleet = {
      findOrCreateCar: jest.fn().mockResolvedValue({ fleetCarId: 'fc-new', created: true }),
      bindCar: jest.fn().mockResolvedValue(undefined),
    };
    const notifications = { notifyOperators: jest.fn() };
    const service = new CarChangeService(prisma as never, fleet as never, { record: jest.fn() } as never, notifications as never);
    return { service, fleet, tx, notifications };
  }
  const car = {
    brand: 'Kia',
    model: 'K5',
    year: 2021,
    color: 'black' as const,
    plate: '35 ab 777',
    vin: 'KNAGT41BBM5012345',
    sts: '12AB998877',
  };

  it('новая машина: заводим во Fleet, закрепляем за водителем, сообщаем операторам', async () => {
    const s = setupChange();
    await s.service.changeCar('d1', car);
    expect(s.fleet.findOrCreateCar).toHaveBeenCalledWith(expect.objectContaining({ plate: '35AB777', color: 'Черный' }));
    expect(s.fleet.bindCar).toHaveBeenCalledWith({ fleetDriverId: 'fd1', fleetCarId: 'fc-new' });
    expect(s.tx.driver.update).toHaveBeenCalledWith({ where: { id: 'd1' }, data: { carId: 'car2' } });
    expect(s.notifications.notifyOperators).toHaveBeenCalled();
  });

  it('машина с этим номером в парке уже есть — второй раз не создаём, только закрепляем', async () => {
    const s = setupChange({ knownCar: { fleetCarId: 'fc-old' } });
    await s.service.changeCar('d1', car);
    expect(s.fleet.findOrCreateCar).not.toHaveBeenCalled();
    expect(s.fleet.bindCar).toHaveBeenCalledWith({ fleetDriverId: 'fd1', fleetCarId: 'fc-old' });
  });

  it('водитель ещё не во Fleet — менять нечего, отказ', async () => {
    const s = setupChange({ fleetDriverId: null });
    await expect(s.service.changeCar('d1', car)).rejects.toThrow('оператор');
    expect(s.fleet.bindCar).not.toHaveBeenCalled();
  });
});

describe('ответы Fleet при смене машины', () => {
  const env = { FLEET_API_BASE_URL: 'https://fleet.test', FLEET_API_KEY: 'k', FLEET_PARK_ID: 'park', FLEET_CLIENT_ID: 'c' };
  afterEach(() => jest.restoreAllMocks());

  it('закрепление отвечает 200 с пустым телом — это успех, а не «платформа не отвечает»', async () => {
    jest.spyOn(global, 'fetch').mockResolvedValue(new Response('', { status: 200 }));
    const provider = new YandexFleetProvider(env as never);
    await expect(provider.bindCar({ fleetDriverId: 'fd1', fleetCarId: 'fc1' })).resolves.toBeUndefined();
  });

  it('машина с этим номером во Fleet уже есть — вторую не создаём', async () => {
    const provider = { findCarByPlate: jest.fn().mockResolvedValue('fc-existing'), createCar: jest.fn() };
    const fleet = new FleetService(provider as never, {} as never, {} as never, {} as never);
    const res = await fleet.findOrCreateCar({ idempotencyKey: 'k', brand: 'Jeep', model: 'Grand Cherokee', year: 2001, color: 'Бежевый', plate: '35XX123' });
    expect(res).toEqual({ fleetCarId: 'fc-existing', created: false });
    expect(provider.createCar).not.toHaveBeenCalled();
  });

  it('по номеру ищем точное совпадение, а не похожий номер', async () => {
    jest.spyOn(global, 'fetch').mockResolvedValue(
      new Response(JSON.stringify({ cars: [{ id: 'other', number: '35XX1230' }, { id: 'right', number: '35 XX 123' }] }), { status: 200 }),
    );
    const provider = new YandexFleetProvider(env as never);
    await expect(provider.findCarByPlate('35XX123')).resolves.toBe('right');
  });
});
