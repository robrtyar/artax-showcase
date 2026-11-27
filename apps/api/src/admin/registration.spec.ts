import { CAR_CATALOG, carTariffs, mergeCarCatalog, registrationSchema } from '@artax/shared';

import { AdminService } from './admin.service';

/**
 * Анкета нового водителя. Проверяем две вещи: что форма не пропускает
 * мусор, который потом не примет Fleet, и что подключение по номеру из анкеты
 * не цепляет чужой профиль — за ним чужие деньги.
 */

const valid = {
  firstName: 'Арам',
  lastName: 'Акопян',
  phone: '+374 77 123456',
  license: { number: 'ab 123456', country: 'ARM', issuedAt: '2018-05-01', expiresAt: '2032-05-01' },
  car: {
    brand: 'Toyota',
    model: 'Prius',
    year: 2015,
    color: 'white',
    plate: '34 ss 123',
    vin: 'jtdkn3du0f0123456',
    sts: '12 АБ 345678',
  },
};

describe('анкета: что принимаем', () => {
  it('правильная анкета проходит, номера приводятся к одному виду', () => {
    const r = registrationSchema.parse(valid);
    expect(r.phone).toBe('37477123456');
    expect(r.license.number).toBe('AB123456');
    expect(r.car.plate).toBe('34SS123');
    expect(r.car.vin).toBe('JTDKN3DU0F0123456');
  });

  it('номер не армянский — отказ', () => {
    expect(registrationSchema.safeParse({ ...valid, phone: '+7 900 1234567' }).success).toBe(false);
  });

  it('просроченное ВУ — отказ', () => {
    const bad = { ...valid, license: { ...valid.license, expiresAt: '2020-01-01' } };
    expect(registrationSchema.safeParse(bad).success).toBe(false);
  });

  it('VIN с буквой O или не той длины — отказ', () => {
    expect(registrationSchema.safeParse({ ...valid, car: { ...valid.car, vin: 'JTDKN3DU0F012345O' } }).success).toBe(false);
    expect(registrationSchema.safeParse({ ...valid, car: { ...valid.car, vin: 'JTDKN3DU0F' } }).success).toBe(false);
  });

  it('VIN можно не указывать', () => {
    const { vin: _vin, ...car } = valid.car;
    expect(registrationSchema.safeParse({ ...valid, car }).success).toBe(true);
    expect(registrationSchema.safeParse({ ...valid, car: { ...car, vin: '' } }).success).toBe(true);
  });

  it('цвет не из списка Fleet — отказ', () => {
    expect(registrationSchema.safeParse({ ...valid, car: { ...valid.car, color: 'хаки' } }).success).toBe(false);
  });

  it('без машины анкету не отправить', () => {
    const { car: _car, ...noCar } = valid;
    expect(registrationSchema.safeParse(noCar).success).toBe(false);
  });
});

describe('подключение по анкете', () => {
  function setup(existing: { userId: string | null; hiredAt: Date | null } | null) {
    const app = {
      id: 'a1',
      kind: 'REGISTRATION',
      status: 'PENDING',
      userId: 'u-new',
      payload: { firstName: 'Арам', lastName: 'Акопян', middleName: null, phone: '37477123456', referralCode: null },
    };
    const tx = {
      car: { upsert: jest.fn() },
      driver: {
        create: jest.fn().mockResolvedValue({ id: 'd-new' }),
        update: jest.fn().mockResolvedValue({ id: 'd-old' }),
        findUnique: jest.fn().mockResolvedValue(null),
      },
      payoutAccount: { create: jest.fn() },
      application: { update: jest.fn() },
      userRole: { upsert: jest.fn() },
    };
    const prisma = {
      application: { findUniqueOrThrow: jest.fn().mockResolvedValue(app) },
      driver: {
        findUnique: jest.fn().mockResolvedValue(null),
        findFirst: jest.fn().mockResolvedValue(
          existing ? { id: 'd-old', fleetDriverId: 'f-old', carId: null, createdAt: new Date(), ...existing } : null,
        ),
      },
      $transaction: jest.fn(async (fn: (t: typeof tx) => unknown) => fn(tx)),
    };
    const crypto = { blindIndex: (v: string) => `h:${v}`, decrypt: (v: string) => v };
    const fleet = { listDrivers: jest.fn().mockResolvedValue([]), canCreateProfiles: () => false };
    const settings = { get: jest.fn().mockResolvedValue(''), getNumber: jest.fn().mockResolvedValue(5), getBool: jest.fn().mockResolvedValue(true) };
    const service = new AdminService(
      prisma as never,
      crypto as never,
      { record: jest.fn() } as never,
      fleet as never,
      { notifyDriver: jest.fn() } as never,
      { linkFriend: jest.fn() } as never,
      settings as never,
    );
    const actor = { id: 'admin', name: 'Оператор' };
    return { service, tx, actor };
  }

  it('номера нет в парке — заводим нового водителя', async () => {
    const s = setup(null);
    await expect(s.service.approveRegistration('a1', s.actor)).resolves.toEqual({ driverId: 'd-new' });
    expect(s.tx.driver.create).toHaveBeenCalled();
  });

  it('оператор только что завёл профиль во Fleet — анкета цепляется к нему', async () => {
    const s = setup({ userId: null, hiredAt: new Date() });
    await expect(s.service.approveRegistration('a1', s.actor)).resolves.toEqual({ driverId: 'd-old' });
    expect(s.tx.driver.update).toHaveBeenCalledWith(
      expect.objectContaining({ data: expect.objectContaining({ userId: 'u-new', fleetDriverId: 'f-old' }) }),
    );
    expect(s.tx.driver.create).not.toHaveBeenCalled();
  });

  it('номер принадлежит давнему водителю — отказ, его профиль не трогаем', async () => {
    const s = setup({ userId: null, hiredAt: new Date('2024-01-01') });
    await expect(s.service.approveRegistration('a1', s.actor)).rejects.toThrow('давно работает');
    expect(s.tx.driver.update).not.toHaveBeenCalled();
  });

  it('профиль с этим номером уже привязан к другому Telegram — отказ', async () => {
    const s = setup({ userId: 'u-other', hiredAt: new Date() });
    await expect(s.service.approveRegistration('a1', s.actor)).rejects.toThrow('другому Telegram');
  });
});

describe('список марок и моделей', () => {
  it('машины парка добавляются к каталогу без повторов', () => {
    const list = mergeCarCatalog(CAR_CATALOG, [
      { brand: 'Toyota', model: 'Camry' },
      { brand: 'Parkmobil', model: 'X1' },
      { brand: 'Toyota', model: 'Crown' },
    ]);
    const toyota = list.find((c) => c.brand === 'Toyota')!.models;
    expect(toyota.filter((m) => m === 'Camry')).toHaveLength(1);
    expect(toyota).toContain('Crown');
    expect(list.find((c) => c.brand === 'Parkmobil')).toEqual({ brand: 'Parkmobil', models: ['X1'] });
  });
});

describe('тарифы Яндекса для машины', () => {
  const ok = (brand: string, model: string, year: number | null) =>
    carTariffs(brand, model, year).tariffs.filter((x) => x.ok).map((x) => x.tariff);

  it('Camry 2016 — эконом и комфорт есть, до бизнеса не дотягивает', () => {
    expect(ok('Toyota', 'Camry', 2016)).toEqual(expect.arrayContaining(['start', 'comfort']));
    expect(ok('Toyota', 'Camry', 2016)).not.toContain('business');
  });

  it('регистр не важен: так Fleet и Яндекс пишут одну модель по-разному', () => {
    expect(carTariffs('hongqi', 'e-qm5', 2023).known).toBe(true);
  });

  it('старая машина не проходит никуда', () => {
    expect(ok('LADA (ВАЗ)', 'Priora', 2005)).toEqual([]);
  });

  it('без года — ни один тариф не подтверждаем', () => {
    expect(ok('Toyota', 'Camry', null)).toEqual([]);
  });

  it('модели нет в списке Яндекса — известно, что неизвестно', () => {
    expect(carTariffs('Toyota', 'Нет такой', 2020)).toEqual({ known: false, tariffs: [] });
  });
});
