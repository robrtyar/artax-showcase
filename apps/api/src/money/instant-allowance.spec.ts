import { MoneyService, startOfYerevanDay } from './money.service';

/**
 * Сколько водитель может вывести сразу, без оператора. Ошибка в большую
 * сторону — деньги уходят без проверки человеком, поэтому каждое условие,
 * при котором автовыплата обязана выключиться, проверяем отдельно.
 */

type Settings = Record<string, unknown>;

const ON: Settings = {
  'payout.auto_enabled': true,
  'payout.idram_test_mode': false,
  'failure.enabled': false,
  'payout.auto_daily_limit': 20_000,
};

function service(opts: { provider?: string; settings?: Settings; paidToday?: number | null } = {}) {
  const settings = { ...ON, ...opts.settings };
  const aggregate = jest.fn().mockResolvedValue({ _sum: { amount: opts.paidToday ?? null } });
  const prisma = { payout: { aggregate } };
  const settingsService = {
    getBool: async (k: string) => Boolean(settings[k]),
    getNumber: async (k: string) => Number(settings[k]),
  };
  const money = new MoneyService(
    prisma as never,
    {} as never,
    settingsService as never,
    { PAYOUT_PROVIDER: opts.provider ?? 'idram' } as never,
  );
  return { money, aggregate };
}

describe('instantAllowance', () => {
  it('весь лимит, если сегодня выплат не было', async () => {
    const { money } = service();
    expect(await money.instantAllowance('d1')).toBe(20_000);
  });

  it('вычитает всё, что уже выведено за день', async () => {
    const { money } = service({ paidToday: 15_000 });
    expect(await money.instantAllowance('d1')).toBe(5_000);
  });

  it('не уходит в минус, если через оператора вывели больше лимита', async () => {
    const { money } = service({ paidToday: 50_000 });
    expect(await money.instantAllowance('d1')).toBe(0);
  });

  it('ноль, пока владелец не включил автовыплаты', async () => {
    const { money, aggregate } = service({ settings: { 'payout.auto_enabled': false } });
    expect(await money.instantAllowance('d1')).toBe(0);
    expect(aggregate).not.toHaveBeenCalled();
  });

  it('ноль в тестовом режиме Idram: с баланса спишется, а денег водитель не получит', async () => {
    const { money } = service({ settings: { 'payout.idram_test_mode': true } });
    expect(await money.instantAllowance('d1')).toBe(0);
  });

  it('ноль в режиме сбоя: платит парк, решает человек', async () => {
    const { money } = service({ settings: { 'failure.enabled': true } });
    expect(await money.instantAllowance('d1')).toBe(0);
  });

  it('ноль, пока Idram не подключён', async () => {
    const { money } = service({ provider: 'manual' });
    expect(await money.instantAllowance('d1')).toBe(0);
  });

  it('считает выплаты с полуночи по Еревану и не учитывает отклонённые', async () => {
    const { money, aggregate } = service();
    await money.instantAllowance('d1');
    const where = aggregate.mock.calls[0][0].where;
    expect(where.createdAt.gte).toEqual(startOfYerevanDay());
    expect(where.status.in).toEqual(['NEW', 'IN_PROGRESS', 'PAID']);
  });
});

describe('startOfYerevanDay', () => {
  it('в 02:00 по Еревану день уже начался в полночь по Еревану', () => {
    // 2026-11-14 02:00 Ереван = 2026-11-13 22:00 UTC
    const now = new Date('2026-11-13T22:00:00Z');
    expect(startOfYerevanDay(now).toISOString()).toBe('2026-11-13T20:00:00.000Z');
  });

  it('в 23:59 по Еревану — тот же день', () => {
    const now = new Date('2026-11-14T19:59:00Z');
    expect(startOfYerevanDay(now).toISOString()).toBe('2026-11-13T20:00:00.000Z');
  });

  it('ровно в полночь начинается новый день', () => {
    const now = new Date('2026-11-14T20:00:00Z');
    expect(startOfYerevanDay(now).toISOString()).toBe('2026-11-14T20:00:00.000Z');
  });
});
