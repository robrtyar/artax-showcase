import { PayoutsService } from './payouts.service';

/**
 * Отклонение заявки, по которой с баланса во Fleet уже списано, и разбор
 * перевода, на который Idram не ответил. Обе ошибки стоят денег: одна
 * оставляет водителя без денег, другая платит ему дважды.
 */

type Row = {
  id: string;
  amount: number;
  status: string;
  source: string;
  fleetTxId: string | null;
  externalTxId: string | null;
  transferStartedAt: Date | null;
  driverId: string;
  driver: { fleetDriverId: string | null };
};

function setup(row: Partial<Row>) {
  const payout: Row = {
    id: 'p1',
    amount: 10_000,
    status: 'IN_PROGRESS',
    source: 'FLEET_BALANCE',
    fleetTxId: null,
    externalTxId: null,
    transferStartedAt: null,
    driverId: 'd1',
    driver: { fleetDriverId: 'fleet-1' },
    ...row,
  };

  const prisma = {
    payout: {
      findUnique: jest.fn().mockResolvedValue(payout),
      findUniqueOrThrow: jest.fn().mockResolvedValue(payout),
      updateMany: jest.fn().mockResolvedValue({ count: 1 }),
    },
  };
  const fleet = { credit: jest.fn().mockResolvedValue({ fleetTxId: 'refund-tx' }) };
  const audit = { record: jest.fn(), recordStandalone: jest.fn() };
  const notifications = { notifyDriver: jest.fn(), notifyOperators: jest.fn() };

  const service = new PayoutsService(
    prisma as never,
    {} as never,
    fleet as never,
    {} as never,
    audit as never,
    notifications as never,
    {} as never,
    {} as never,
    { PAYOUT_PROVIDER: 'idram' } as never,
  );
  return { service, prisma, fleet, audit };
}

const admin = { id: 'a1', name: 'Оператор' };

describe('отклонение заявки', () => {
  it('списано во Fleet, перевода не было — возвращает деньги на баланс', async () => {
    const s = setup({ fleetTxId: 'charge-tx' });
    await s.service.reject('p1', 'Idram отказал', admin);

    expect(s.fleet.credit).toHaveBeenCalledWith(
      expect.objectContaining({ fleetDriverId: 'fleet-1', amount: 10_000, externalRef: 'refund:p1' }),
    );
    expect(s.audit.recordStandalone).toHaveBeenCalledWith(
      expect.objectContaining({ after: { refundTxId: 'refund-tx' } }),
    );
  });

  it('списания не было — ничего не возвращает', async () => {
    const s = setup({ fleetTxId: null });
    await s.service.reject('p1', 'Не тот кошелёк', admin);
    expect(s.fleet.credit).not.toHaveBeenCalled();
  });

  it('из средств парка — во Fleet не списывали, возвращать нечего', async () => {
    const s = setup({ fleetTxId: 'settle-tx', source: 'PARK_FUNDS' });
    await s.service.reject('p1', 'причина', admin);
    expect(s.fleet.credit).not.toHaveBeenCalled();
  });

  it('Idram не ответил — отклонять нельзя, пока оператор не сверится', async () => {
    const s = setup({ fleetTxId: 'charge-tx', transferStartedAt: new Date() });
    await expect(s.service.reject('p1', 'причина', admin)).rejects.toThrow('проверьте кабинет Idram');
    expect(s.fleet.credit).not.toHaveBeenCalled();
    expect(s.prisma.payout.updateMany).not.toHaveBeenCalled();
  });

  it('возврат не прошёл — заявка остаётся открытой', async () => {
    const s = setup({ fleetTxId: 'charge-tx' });
    s.fleet.credit.mockRejectedValue(new Error('Fleet недоступен'));
    await expect(s.service.reject('p1', 'причина', admin)).rejects.toThrow('Fleet недоступен');
    expect(s.prisma.payout.updateMany).not.toHaveBeenCalled();
  });
});

describe('перевод без ответа: «Не дошли»', () => {
  it('снимает отметку только с открытой заявки без номера операции', async () => {
    const s = setup({ transferStartedAt: new Date() });
    await s.service.transferNotSent('p1', admin);

    const where = s.prisma.payout.updateMany.mock.calls[0][0].where;
    expect(where).toEqual(
      expect.objectContaining({ transferStartedAt: { not: null }, externalTxId: null }),
    );
    expect(s.prisma.payout.updateMany.mock.calls[0][0].data.transferStartedAt).toBeNull();
    expect(s.audit.recordStandalone).toHaveBeenCalledWith(
      expect.objectContaining({ action: 'PAYOUT_TRANSFER_NOT_SENT' }),
    );
  });

  it('если отметки нет — ошибка, ничего не меняется', async () => {
    const s = setup({});
    s.prisma.payout.updateMany.mockResolvedValue({ count: 0 });
    await expect(s.service.transferNotSent('p1', admin)).rejects.toThrow();
    expect(s.audit.recordStandalone).not.toHaveBeenCalled();
  });
});
