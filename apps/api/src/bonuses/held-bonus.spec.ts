import { BonusesService, isTripFee } from './bonuses.service';

/**
 * Бонус «на комиссию» лежит на балансе Яндекс Про. Fleet списывает комиссии
 * как обычно, а мы считаем, что они в первую очередь съедают бонус: его
 * остаток уменьшается, и на столько же растёт «Доступно к выводу».
 */

const HOUR = 3_600_000;

function setup(bonuses: Array<{ id: string; transferredAt: Date; fleetHeldRemaining: number }>, txs: unknown[]) {
  const updates: Record<string, number> = {};
  const tx = {
    bonus: { update: jest.fn(async ({ where, data }) => (updates[where.id] = data.fleetHeldRemaining)) },
    fleetSyncState: { upsert: jest.fn() },
  };
  const prisma = {
    bonus: {
      findMany: jest.fn().mockResolvedValue(
        bonuses.map((b) => ({ ...b, driverId: 'd1', driver: { fleetDriverId: 'f1' } })),
      ),
    },
    fleetSyncState: { findUnique: jest.fn().mockResolvedValue(null) },
    $transaction: jest.fn(async (fn: (t: typeof tx) => unknown) => fn(tx)),
  };
  let served = false;
  const fleet = {
    // Отдаём транзакции один раз — в первое окно, где они лежат.
    listTransactions: jest.fn(async ({ from, to }: { from: Date; to: Date }) => {
      if (served) return [];
      const inWindow = (txs as Array<{ happenedAt: Date }>).filter((t) => t.happenedAt >= from && t.happenedAt < to);
      if (inWindow.length) served = true;
      return inWindow;
    }),
  };
  const service = new BonusesService(prisma as never, fleet as never, { record: jest.fn() } as never, {} as never);
  return { service, updates, tx };
}

describe('комиссии в первую очередь съедают бонус', () => {
  const t0 = new Date(Date.now() - 5 * HOUR);
  const fee = (h: number, amount: number, category = 'platform_ride_fee') => ({
    fleetTxId: `t${h}${amount}`,
    fleetDriverId: 'f1',
    amount: -amount,
    category,
    happenedAt: new Date(t0.getTime() + h * HOUR),
  });

  it('комиссии за поездки уменьшают остаток бонуса', async () => {
    const s = setup([{ id: 'gift', transferredAt: t0, fleetHeldRemaining: 2000 }], [fee(1, 300), fee(2, 50, 'partner_ride_fee')]);
    await s.service.consumeHeldBonuses();
    expect(s.updates.gift).toBe(1650);
  });

  it('выплата водителю (ручное списание парка) бонус не трогает', async () => {
    const s = setup([{ id: 'gift', transferredAt: t0, fleetHeldRemaining: 2000 }], [fee(1, 5000, 'partner_service_manual')]);
    await s.service.consumeHeldBonuses();
    expect(s.updates.gift).toBeUndefined();
  });

  it('бонус не уходит в минус: комиссий больше, чем бонуса, — остаток 0', async () => {
    const s = setup([{ id: 'gift', transferredAt: t0, fleetHeldRemaining: 100 }], [fee(1, 300)]);
    await s.service.consumeHeldBonuses();
    expect(s.updates.gift).toBe(0);
  });

  it('сначала съедается старый бонус, комиссия до зачисления нового его не трогает', async () => {
    const s = setup(
      [
        { id: 'old', transferredAt: t0, fleetHeldRemaining: 200 },
        { id: 'new', transferredAt: new Date(t0.getTime() + 2 * HOUR), fleetHeldRemaining: 500 },
      ],
      [fee(1, 300), fee(3, 100)],
    );
    await s.service.consumeHeldBonuses();
    // Первая комиссия (до нового бонуса) съела старый целиком, 100 ֏ сверху — деньги водителя.
    // Вторая — уже после зачисления нового — съела из него 100.
    expect(s.updates.old).toBe(0);
    expect(s.updates.new).toBe(400);
  });

  it('запоминаем, до какого момента комиссии учтены', async () => {
    const s = setup([{ id: 'gift', transferredAt: t0, fleetHeldRemaining: 2000 }], [fee(1, 300)]);
    await s.service.consumeHeldBonuses();
    expect(s.tx.fleetSyncState.upsert).toHaveBeenCalledWith(expect.objectContaining({ where: { key: 'bonus-fees:d1' } }));
  });
});

describe('что считается комиссией за поездку', () => {
  it.each([
    ['platform_ride_fee', true],
    ['platform_ride_vat', true],
    ['partner_ride_fee', true],
    ['state_duty', true],
    ['partner_service_manual', false],
    ['cash_collected', false],
    ['card', false],
    ['tip', false],
  ])('%s → %s', (category, expected) => {
    expect(isTripFee(category)).toBe(expected);
  });
});
