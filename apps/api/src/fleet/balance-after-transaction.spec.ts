import { FleetService } from './fleet.service';

/**
 * После списания или начисления сохранённый баланс обновляется сразу:
 * иначе водитель пару минут видит, будто выплаченные деньги вернулись.
 */
function setup(opts: { cached: number; fresh: number | null; failFresh?: boolean }) {
  const update = jest.fn();
  const prisma = {
    driver: {
      findUnique: jest.fn().mockResolvedValue({ id: 'd1', lastBalance: opts.cached }),
      update,
    },
  };
  const provider = {
    chargeDriver: jest.fn().mockResolvedValue({ fleetTxId: 'tx1' }),
    creditDriver: jest.fn().mockResolvedValue({ fleetTxId: 'tx2' }),
    getBalances: opts.failFresh
      ? jest.fn().mockRejectedValue(new Error('Fleet молчит'))
      : jest.fn().mockResolvedValue(
          opts.fresh === null ? [] : [{ fleetDriverId: 'f1', balance: opts.fresh, fetchedAt: new Date() }],
        ),
  };
  const service = new FleetService(provider as never, prisma as never, {} as never, {} as never);
  return { service, update, provider };
}

const op = { fleetDriverId: 'f1', amount: 1_000, externalRef: 'p1', description: 'ARTAX payout p1' };
const savedBalance = (update: jest.Mock) => update.mock.calls[0][0].data.lastBalance;

describe('баланс после операции во Fleet', () => {
  it('Fleet уже учёл списание — берём свежий баланс', async () => {
    const s = setup({ cached: 1_000, fresh: 0 });
    await s.service.charge(op);
    expect(savedBalance(s.update)).toBe(0);
  });

  it('Fleet ещё не учёл — вычитаем сами', async () => {
    const s = setup({ cached: 1_000, fresh: 1_000 });
    await s.service.charge(op);
    expect(savedBalance(s.update)).toBe(0);
  });

  it('Fleet не ответил — вычитаем сами, выплата не ломается', async () => {
    const s = setup({ cached: 5_000, fresh: null, failFresh: true });
    await expect(s.service.charge(op)).resolves.toEqual({ fleetTxId: 'tx1' });
    expect(savedBalance(s.update)).toBe(4_000);
  });

  it('возврат списания прибавляет', async () => {
    const s = setup({ cached: 0, fresh: 0 });
    await s.service.credit(op);
    expect(savedBalance(s.update)).toBe(1_000);
  });
});
