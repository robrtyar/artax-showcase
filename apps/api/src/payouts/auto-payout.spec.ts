import { PayoutsService } from './payouts.service';

/**
 * Автовыплата: заявка в пределах дневного остатка проводится сервером сразу,
 * тем же путём, что кнопка оператора. Проверяем решение «сразу или
 * оператору» и то, что неудача не теряет заявку и не повторяет перевод.
 */

const AVAILABLE = 50_000;

function setup(opts: { allowance: number; failureMode?: boolean; markPaid?: jest.Mock }) {
  let created: Record<string, unknown> | null = null;

  const tx = {
    $queryRawUnsafe: jest.fn().mockResolvedValue([]),
    payout: {
      aggregate: jest.fn().mockResolvedValue({ _sum: { amount: null }, _count: 0 }),
      create: jest.fn().mockImplementation(async ({ data }) => {
        created = { id: 'p1', status: 'NEW', ...data };
        return created;
      }),
    },
  };

  const prisma = {
    payout: {
      findUnique: jest.fn().mockResolvedValue(null),
      findFirst: jest.fn().mockResolvedValue(null),
      aggregate: jest.fn().mockResolvedValue({ _sum: { amount: null }, _count: 0 }),
      findUniqueOrThrow: jest.fn().mockImplementation(async () => ({ status: 'IN_PROGRESS' })),
    },
    driver: {
      findUnique: jest.fn().mockResolvedValue({
        id: 'd1',
        hiredAt: null,
        payoutAccounts: [{ id: 'acc1' }],
      }),
    },
    $transaction: jest.fn().mockImplementation(async (fn: (t: typeof tx) => unknown) => fn(tx)),
  };

  const settings: Record<string, unknown> = {
    'payout.one_active_request': true,
    'failure.enabled': opts.failureMode ?? false,
    'payout.min_amount': 1_000,
    'payout.block_on_negative_balance': true,
    'rent.block_payout_on_debt': false,
    'payout.daily_limit_enabled': false,
  };

  const money = {
    getAvailability: jest.fn().mockResolvedValue({
      available: AVAILABLE,
      breakdown: { fleetBalance: AVAILABLE, pendingPayouts: 0, bonusesHeldInFleet: 0, rentReserve: 0 },
      fleetBalanceUpdatedAt: new Date(),
      fleetBalanceIsStale: false,
      rentDebt: 0,
    }),
    instantAllowance: jest.fn().mockResolvedValue(opts.allowance),
  };

  const audit = { record: jest.fn(), recordStandalone: jest.fn() };
  const notifications = { notifyDriver: jest.fn(), notifyOperators: jest.fn() };

  const service = new PayoutsService(
    prisma as never,
    money as never,
    {} as never,
    {
      getBool: async (k: string) => Boolean(settings[k]),
      getNumber: async (k: string) => Number(settings[k]),
    } as never,
    audit as never,
    notifications as never,
    {} as never,
    {} as never,
    { PAYOUT_PROVIDER: 'idram' } as never,
  );

  const markPaid = opts.markPaid ?? jest.fn().mockResolvedValue({ id: 'p1', status: 'PAID' });
  jest.spyOn(service, 'markPaid').mockImplementation(markPaid);

  return { service, markPaid, money, tx, audit, notifications, created: () => created };
}

const request = (amount: number) => ({ driverId: 'd1', amount, idempotencyKey: 'key-1' });

describe('автовыплата', () => {
  it('в пределах остатка — проводится сразу, от имени системы', async () => {
    const s = setup({ allowance: 20_000 });
    const result = await s.service.createRequest(request(15_000));

    expect(result.status).toBe('PAID');
    expect(s.created()?.autoApproved).toBe(true);
    expect(s.markPaid).toHaveBeenCalledWith('p1', null, expect.anything());
    // Остаток считается внутри транзакции, под блокировкой водителя.
    expect(s.money.instantAllowance).toHaveBeenCalledWith('d1', s.tx);
    // «Заявка принята» не шлём: водитель сразу получает «отправлено».
    expect(s.notifications.notifyDriver).not.toHaveBeenCalledWith(
      'd1',
      'MONEY',
      'notifications.payoutAccepted',
      expect.anything(),
    );
  });

  it('ровно на остаток — тоже сразу', async () => {
    const s = setup({ allowance: 20_000 });
    expect((await s.service.createRequest(request(20_000))).status).toBe('PAID');
  });

  it('больше остатка — целиком оператору, без перевода', async () => {
    const s = setup({ allowance: 20_000 });
    const result = await s.service.createRequest(request(20_001));

    expect(result.status).toBe('NEW');
    expect(s.created()?.autoApproved).toBe(false);
    expect(s.markPaid).not.toHaveBeenCalled();
    expect(s.notifications.notifyOperators).toHaveBeenCalled();
  });

  it('остаток ноль (выключено, тестовый режим, лимит исчерпан) — оператору', async () => {
    const s = setup({ allowance: 0 });
    const result = await s.service.createRequest(request(5_000));
    expect(result.status).toBe('NEW');
    expect(s.markPaid).not.toHaveBeenCalled();
  });

  it('в режиме сбоя деньги парка — только через оператора', async () => {
    const s = setup({ allowance: 20_000, failureMode: true });
    // Режим сбоя проверяет стаж и лимиты; нам важно лишь решение об автомате.
    jest.spyOn(s.service as never, 'assertCanWithdraw').mockResolvedValue(undefined as never);
    const result = await s.service.createRequest(request(5_000));
    expect(s.created()?.autoApproved).toBe(false);
    expect(result.status).toBe('NEW');
    expect(s.markPaid).not.toHaveBeenCalled();
  });

  it('не прошла — заявка остаётся оператору, повтора нет, в журнале причина', async () => {
    const s = setup({
      allowance: 20_000,
      markPaid: jest.fn().mockRejectedValue(new Error('Idram не ответил')),
    });
    const result = await s.service.createRequest(request(10_000));

    expect(result.status).toBe('IN_PROGRESS');
    expect(s.markPaid).toHaveBeenCalledTimes(1);
    expect(s.audit.recordStandalone).toHaveBeenCalledWith(
      expect.objectContaining({ action: 'PAYOUT_AUTO_FAILED' }),
    );
    expect(s.notifications.notifyOperators).toHaveBeenCalledWith(
      expect.stringContaining('Автовыплата не прошла'),
      expect.objectContaining({ payoutId: 'p1', reason: 'Idram не ответил' }),
    );
    expect(s.notifications.notifyDriver).toHaveBeenCalledWith(
      'd1',
      'MONEY',
      'notifications.payoutAccepted',
      expect.anything(),
    );
  });
});

describe('перевод водителю из админки', () => {
  const admin = { id: 'admin1', name: 'Оператор' };

  it('проводится сразу от имени оператора и не считается автовыплатой', async () => {
    const s = setup({ allowance: 20_000 });
    const res = await s.service.createRequest({ ...request(5_000), admin });
    expect(res.status).toBe('PAID');
    expect(s.markPaid).toHaveBeenCalledWith('p1', admin, expect.anything());
    expect(s.created()).toEqual(expect.objectContaining({ autoApproved: false }));
    expect(s.audit.record).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({ actorType: 'ADMIN', actorId: 'admin1', summary: expect.stringContaining('из админки') }),
    );
  });

  it('больше, чем доступно к выводу, — отказ, ничего не создаётся', async () => {
    const s = setup({ allowance: 20_000 });
    await expect(s.service.createRequest({ ...request(AVAILABLE + 1), admin })).rejects.toThrow('Доступно');
    expect(s.tx.payout.create).not.toHaveBeenCalled();
  });

  it('перевод не прошёл — оператор видит причину, заявка остаётся в «Выплатах»', async () => {
    const s = setup({ allowance: 20_000, markPaid: jest.fn().mockRejectedValue(new Error('Idram отказал')) });
    await expect(s.service.createRequest({ ...request(5_000), admin })).rejects.toThrow('Idram отказал');
    expect(s.tx.payout.create).toHaveBeenCalled();
  });
});
