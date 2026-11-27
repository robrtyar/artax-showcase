import { DriversService } from './drivers.service';

/**
 * Сверка кошельков с комментариями во Fleet. Ошибка здесь отправит деньги
 * не тому человеку, поэтому каждое правило — отдельной проверкой.
 */

type Active = { id: string; accountHash: string; accountMasked: string; createdByAdminId: string | null };

function setup(drivers: Array<{ id: string; fleetDriverId: string; active?: Active }>) {
  const tx = {
    payoutAccount: {
      update: jest.fn(),
      create: jest.fn().mockImplementation(async ({ data }) => ({ id: `new-${data.driverId}`, ...data })),
    },
  };
  const prisma = {
    driver: {
      findMany: jest.fn().mockResolvedValue(
        drivers.map((d) => ({ id: d.id, fleetDriverId: d.fleetDriverId, payoutAccounts: d.active ? [d.active] : [] })),
      ),
    },
    $transaction: jest.fn().mockImplementation(async (fn: (t: typeof tx) => unknown) => fn(tx)),
  };
  const crypto = { blindIndex: (v: string) => `h:${v}`, encrypt: (v: string) => `enc:${v}` };
  const audit = { record: jest.fn() };
  const service = new DriversService(prisma as never, crypto as never, audit as never);
  return { service, tx, audit };
}

const fromFleet = (wallet: string): Active => ({
  id: `acc-${wallet}`,
  accountHash: `h:${wallet}`,
  accountMasked: `•••• ${wallet.slice(-4)}`,
  createdByAdminId: null,
});

describe('сверка кошельков с Fleet', () => {
  it('новый кошелёк в комментарии — заводит', async () => {
    const s = setup([{ id: 'd1', fleetDriverId: 'f1' }]);
    const r = await s.service.syncWalletsFromFleet([{ fleetDriverId: 'f1', idramAccount: '880316203' }]);
    expect(r.added).toBe(1);
    expect(s.tx.payoutAccount.create).toHaveBeenCalledWith(
      expect.objectContaining({ data: expect.objectContaining({ driverId: 'd1', accountHash: 'h:880316203' }) }),
    );
    expect(s.audit.record).toHaveBeenCalledWith(
      s.tx,
      expect.objectContaining({ actorType: 'SYSTEM', action: 'PAYOUT_ACCOUNT_CHANGED' }),
    );
  });

  it('тот же кошелёк — ничего не делает', async () => {
    const s = setup([{ id: 'd1', fleetDriverId: 'f1', active: fromFleet('880316203') }]);
    const r = await s.service.syncWalletsFromFleet([{ fleetDriverId: 'f1', idramAccount: '880316203' }]);
    expect(r).toEqual({ added: 0, replaced: 0, revoked: 0, skippedRevokes: 0 });
    expect(s.tx.payoutAccount.create).not.toHaveBeenCalled();
  });

  it('кошелёк сменили во Fleet — старый отзывает, новый заводит', async () => {
    const s = setup([{ id: 'd1', fleetDriverId: 'f1', active: fromFleet('111115139') }]);
    const r = await s.service.syncWalletsFromFleet([{ fleetDriverId: 'f1', idramAccount: '222225332' }]);
    expect(r.replaced).toBe(1);
    expect(s.tx.payoutAccount.update).toHaveBeenCalledWith(
      expect.objectContaining({ where: { id: 'acc-111115139' }, data: expect.objectContaining({ isActive: false }) }),
    );
    expect(s.tx.payoutAccount.create).toHaveBeenCalled();
  });

  it('реквизиты, внесённые оператором, не трогает', async () => {
    const s = setup([{ id: 'd1', fleetDriverId: 'f1', active: { ...fromFleet('111115139'), createdByAdminId: 'a1' } }]);
    const r = await s.service.syncWalletsFromFleet([{ fleetDriverId: 'f1', idramAccount: '222225332' }]);
    expect(r.replaced).toBe(0);
    expect(s.tx.payoutAccount.update).not.toHaveBeenCalled();
    expect(s.tx.payoutAccount.create).not.toHaveBeenCalled();
  });

  it('комментарий стёрли — отзывает, выплаты становятся недоступны', async () => {
    const s = setup([{ id: 'd1', fleetDriverId: 'f1', active: fromFleet('880316203') }]);
    const r = await s.service.syncWalletsFromFleet([{ fleetDriverId: 'f1', idramAccount: null }]);
    expect(r.revoked).toBe(1);
    expect(s.tx.payoutAccount.update).toHaveBeenCalled();
    expect(s.tx.payoutAccount.create).not.toHaveBeenCalled();
  });

  it('водителя нет в ответе Fleet — не трогает', async () => {
    const s = setup([{ id: 'd1', fleetDriverId: 'f1', active: fromFleet('880316203') }]);
    const r = await s.service.syncWalletsFromFleet([{ fleetDriverId: 'other', idramAccount: null }]);
    expect(r.revoked).toBe(0);
    expect(s.tx.payoutAccount.update).not.toHaveBeenCalled();
  });

  it('пустой ответ Fleet — ничего не делает', async () => {
    const s = setup([{ id: 'd1', fleetDriverId: 'f1', active: fromFleet('880316203') }]);
    const r = await s.service.syncWalletsFromFleet([]);
    expect(r.revoked).toBe(0);
    expect(s.tx.payoutAccount.update).not.toHaveBeenCalled();
  });

  it('у многих разом пропали кошельки — похоже на сбой, отзыв не выполняет', async () => {
    const many = Array.from({ length: 11 }, (_, i) => ({
      id: `d${i}`,
      fleetDriverId: `f${i}`,
      active: fromFleet(`10000000${i}`.slice(0, 9)),
    }));
    const s = setup(many);
    const r = await s.service.syncWalletsFromFleet(many.map((d) => ({ fleetDriverId: d.fleetDriverId, idramAccount: null })));
    expect(r.revoked).toBe(0);
    expect(r.skippedRevokes).toBe(11);
    expect(s.tx.payoutAccount.update).not.toHaveBeenCalled();
  });
});
