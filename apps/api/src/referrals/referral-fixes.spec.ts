import { FleetService } from '../fleet/fleet.service';
import { ReferralsService, nextYerevanMonthStart, yerevanMonth } from './referrals.service';

/**
 * Починка приглашений: связка только для новичка и в любой момент, а не
 * только при первом входе; нулевой бонус не теряется молча; заказы
 * из Fleet действительно доходят до базы.
 */

function setupReferrals(friend: { hiredAt: Date | null }) {
  const created: unknown[] = [];
  const tx = {
    referral: { create: jest.fn(async ({ data }) => (created.push(data), { id: 'r1', ...data })) },
    driver: { update: jest.fn() },
    referralCodeClaim: { updateMany: jest.fn() },
  };
  const prisma = {
    driver: {
      findUnique: jest.fn(async ({ where }: { where: { id?: string; referralCode?: string } }) =>
        where.id
          ? {
              id: 'friend',
              firstName: 'Гор',
              lastName: 'Петросян',
              phoneHash: 'p-friend',
              licenseHash: null,
              hiredAt: friend.hiredAt,
              user: { telegramId: 42n },
              car: null,
              payoutAccounts: [],
            }
          : { id: 'ref', referralCode: 'AB12CD', phoneHash: 'p-ref', licenseHash: null, car: null, payoutAccounts: [] },
      ),
      findFirst: jest.fn().mockResolvedValue(null),
    },
    referral: { findUnique: jest.fn().mockResolvedValue(null) },
    referralCodeClaim: { findUnique: jest.fn().mockResolvedValue({ code: 'AB12CD' }) },
    bonus: {
      findFirst: jest.fn().mockResolvedValue(null),
      create: jest.fn(async ({ data }) => ({ id: 'b1', ...data })),
    },
    $transaction: jest.fn(async (fn: (t: typeof tx) => unknown) => fn(tx)),
  };
  const settings = {
    getNumber: jest.fn(
      async (key: string) =>
        ({ 'referral.link_window_days': 30, 'referral.friend_orders_target': 100, 'referral.expire_days': 90, 'bonus.newcomer_gift_amount': 2000 })[key] ?? 0,
    ),
  };
  const notifications = { notifyDriver: jest.fn(), notifyOperators: jest.fn() };
  const bonuses = { grant: jest.fn(), transferIfPossible: jest.fn().mockResolvedValue(true) };
  const service = new ReferralsService(
    prisma as never,
    settings as never,
    bonuses as never,
    { record: jest.fn(), recordStandalone: jest.fn() } as never,
    notifications as never,
    {} as never,
    {} as never,
  );
  return { service, created, notifications, prisma, bonuses };
}

describe('связка с пригласившим', () => {
  it('новичок, пришедший по ссылке, — связка появляется', async () => {
    const s = setupReferrals({ hiredAt: new Date(Date.now() - 2 * 86_400_000) });
    await s.service.linkFriend('friend');
    expect(s.created).toHaveLength(1);
  });

  it('водитель, давно работающий в парке, — не новичок, связки нет', async () => {
    const s = setupReferrals({ hiredAt: new Date('2025-01-01') });
    await s.service.linkFriend('friend');
    expect(s.created).toHaveLength(0);
  });

  it('друг сразу при подключении получает 2000 ֏ — бонусом «на комиссию», сразу во Fleet', async () => {
    const s = setupReferrals({ hiredAt: new Date() });
    await s.service.linkFriend('friend');
    expect(s.prisma.bonus.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ driverId: 'friend', type: 'NEWCOMER_GIFT', usage: 'COMMISSION_ONLY', amount: 2000 }),
      }),
    );
    expect(s.bonuses.grant).toHaveBeenCalledWith(expect.objectContaining({ needsReview: false }));
    expect(s.bonuses.transferIfPossible).toHaveBeenCalledWith('b1');
  });

  it('подозрительная связка — подарка нет, пока оператор не проверит', async () => {
    const s = setupReferrals({ hiredAt: new Date() });
    s.prisma.driver.findFirst.mockResolvedValue({ id: 'other' }); // телефон совпал с другим водителем
    await s.service.linkFriend('friend');
    expect(s.created).toHaveLength(1);
    expect(s.prisma.bonus.create).not.toHaveBeenCalled();
  });
});

describe('заказы из Fleet доходят до базы', () => {
  it('первая загрузка — за прошлые недели, заказы чужих водителей пропускаются, дубли не пишутся', async () => {
    const createMany = jest.fn(async ({ data }: { data: unknown[] }) => ({ count: data.length }));
    const upsert = jest.fn();
    const prisma = {
      fleetSyncState: { findUnique: jest.fn().mockResolvedValue(null), upsert },
      driver: { findMany: jest.fn().mockResolvedValue([{ id: 'd1', fleetDriverId: 'f1' }]) },
      car: { findMany: jest.fn().mockResolvedValue([]) },
      order: { createMany },
    };
    let calls = 0;
    const provider = {
      listOrders: jest.fn(async () => {
        calls += 1;
        return calls === 1
          ? [
              { fleetOrderId: 'o1', fleetDriverId: 'f1', status: 'complete', completedAt: new Date(), price: 800, parkCommission: 0, isFixedCommission: false, hasComplaint: false, isCancelled: false },
              { fleetOrderId: 'o2', fleetDriverId: 'чужой', status: 'complete', completedAt: new Date(), price: 500, parkCommission: 0, isFixedCommission: false, hasComplaint: false, isCancelled: false },
            ]
          : [];
      }),
    };
    const fleet = new FleetService(provider as never, prisma as never, {} as never, {} as never);
    const res = await fleet.syncOrders();

    expect(res.saved).toBe(1);
    // 35 дней сутками — 35 или 36 запросов, в зависимости от времени суток.
    expect(provider.listOrders.mock.calls.length).toBeGreaterThanOrEqual(35);
    expect(createMany).toHaveBeenCalledWith(expect.objectContaining({ skipDuplicates: true }));
    expect(upsert).toHaveBeenCalled();
  });
});

describe('процент за друзей — деньгами, раз в месяц 1-го числа', () => {
  function setupMonthly(opts: {
    doneThisMonth?: boolean;
    accrued: Array<{ id: string; accruedBonus: number }>;
    paid?: Array<{ referralId: string; amount: number }>;
  }) {
    const createdBonuses: Array<{ amount: number; referralId: string; usage: string }> = [];
    const tx = {
      $queryRawUnsafe: jest.fn(),
      referral: { findMany: jest.fn().mockResolvedValue(opts.accrued) },
      bonus: {
        groupBy: jest.fn().mockResolvedValue((opts.paid ?? []).map((x) => ({ referralId: x.referralId, _sum: { amount: x.amount } }))),
        create: jest.fn(async ({ data }) => {
          createdBonuses.push(data);
          return { id: `b${createdBonuses.length}`, ...data };
        }),
      },
    };
    const upsert = jest.fn();
    const prisma = {
      fleetSyncState: {
        findUnique: jest.fn().mockResolvedValue(opts.doneThisMonth ? { lastSuccessAt: new Date() } : null),
        upsert,
      },
      referral: { findMany: jest.fn().mockResolvedValue([{ referrerId: 'ref' }]) },
      $transaction: jest.fn(async (fn: (t: typeof tx) => unknown) => fn(tx)),
    };
    const settings = { getNumber: jest.fn(async () => 100) };
    const bonuses = { grant: jest.fn(), transferIfPossible: jest.fn().mockResolvedValue(true) };
    const service = new ReferralsService(
      prisma as never,
      settings as never,
      bonuses as never,
      { record: jest.fn() } as never,
      {} as never,
      {} as never,
      {} as never,
    );
    return { service, createdBonuses, bonuses, tx, upsert };
  }

  it('1-го числа всё накопленное уходит на баланс — деньгами, которые можно вывести', async () => {
    const s = setupMonthly({
      accrued: [
        { id: 'r1', accruedBonus: 1_200 },
        { id: 'r2', accruedBonus: 300 },
      ],
      paid: [{ referralId: 'r1', amount: 500 }],
    });
    await expect(s.service.monthlyPayoutIfDue(new Date('2026-12-01T08:00:00Z'))).resolves.toEqual({ paid: 1_000, drivers: 1 });
    expect(s.createdBonuses).toEqual([
      expect.objectContaining({ referralId: 'r1', amount: 700, usage: 'WITHDRAWABLE' }),
      expect.objectContaining({ referralId: 'r2', amount: 300, usage: 'WITHDRAWABLE' }),
    ]);
    expect(s.bonuses.transferIfPossible).toHaveBeenCalledTimes(2);
    expect(s.upsert).toHaveBeenCalledWith(expect.objectContaining({ where: { key: 'referral-payout:2026-12' } }));
  });

  it('в этом месяце уже переводили — второй раз не переводим', async () => {
    const s = setupMonthly({ doneThisMonth: true, accrued: [{ id: 'r1', accruedBonus: 1_200 }] });
    await expect(s.service.monthlyPayoutIfDue()).resolves.toBeNull();
    expect(s.createdBonuses).toHaveLength(0);
  });

  it('строка водителя блокируется — параллельный запуск не переведёт дважды', async () => {
    const s = setupMonthly({ accrued: [{ id: 'r1', accruedBonus: 800 }] });
    await s.service.monthlyPayoutIfDue();
    expect(s.tx.$queryRawUnsafe).toHaveBeenCalledWith(expect.stringContaining('for update'), 'ref');
  });
});

describe('месяц по Еревану', () => {
  it('в ночь на 1-е по Еревану это уже новый месяц', () => {
    // 30 ноября 21:00 UTC = 1 декабря 01:00 в Ереване.
    expect(yerevanMonth(new Date('2026-11-30T21:00:00Z'))).toBe('2026-12');
  });

  it('следующий перевод — 1-е число следующего месяца, 00:00 по Еревану', () => {
    expect(nextYerevanMonthStart(new Date('2026-11-24T10:00:00Z')).toISOString()).toBe('2026-11-30T20:00:00.000Z');
  });
});
