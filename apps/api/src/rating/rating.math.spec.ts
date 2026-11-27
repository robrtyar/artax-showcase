import { League, RatingNomination } from '@prisma/client';

import {
  assignLeague,
  awardEligibility,
  awardForPlace,
  buildStandings,
  hintToPlace,
  metricFor,
  monthBounds,
  previousMonth,
  previousWeek,
  weekBounds,
  type DriverWeekStat,
} from './rating.math';

function stat(partial: Partial<DriverWeekStat> & { driverId: string }): DriverWeekStat {
  return {
    name: partial.driverId,
    orders: 0,
    avgRating: 5,
    complaints: 0,
    onlineMinutes: 0,
    previousOrders: 0,
    tenureDays: 365,
    recruited: 0,
    ...partial,
  };
}

const RULES = {
  bestRatingMinOrders: 20,
  growthMinPreviousOrders: 20,
  newbieDays: 30,
  minRatingForAward: 4.8,
};

describe('границы недели', () => {
  it('неделя начинается с понедельника', () => {
    // Среда 14 октября 2026.
    const { start, end } = weekBounds(new Date(2026, 9, 14, 15, 30), 1);
    expect(start.getDay()).toBe(1);
    expect(start.getDate()).toBe(12);
    expect(end.getDate()).toBe(19);
  });

  it('воскресенье относится к уходящей неделе, а не к следующей', () => {
    const { start } = weekBounds(new Date(2026, 9, 18, 23, 0), 1);
    expect(start.getDate()).toBe(12);
  });

  it('месяц — с первого числа по первое следующего', () => {
    const { start, end } = monthBounds(new Date(2026, 9, 14, 12, 0));
    expect(start.getDate()).toBe(1);
    expect(start.getMonth()).toBe(9);
    expect(end.getMonth()).toBe(10);
    expect(end.getDate()).toBe(1);
  });

  it('предыдущий месяц примыкает к текущему', () => {
    const current = monthBounds(new Date(2026, 0, 20));
    const prev = previousMonth(current);
    // Январь → декабрь прошлого года.
    expect(prev.start.getMonth()).toBe(11);
    expect(prev.start.getFullYear()).toBe(2025);
    expect(prev.end.getTime()).toBe(current.start.getTime());
  });

  it('предыдущая неделя примыкает к текущей', () => {
    const current = weekBounds(new Date(2026, 9, 14), 1);
    const prev = previousWeek(current);
    expect(prev.end.getTime()).toBe(current.start.getTime());
    expect(prev.start.getDate()).toBe(5);
  });
});

describe('лиги', () => {
  it('делятся по заказам прошлой недели', () => {
    expect(assignLeague(stat({ driverId: 'a', previousOrders: 55 }), 40)).toBe(League.FULL_DAY);
    expect(assignLeague(stat({ driverId: 'b', previousOrders: 12 }), 40)).toBe(League.PART_TIME);
  });

  it('ровно на границе — полный день', () => {
    expect(assignLeague(stat({ driverId: 'c', previousOrders: 40 }), 40)).toBe(League.FULL_DAY);
  });
});

describe('номинации', () => {
  it('«Больше заказов» сортирует по заказам', () => {
    const rows = buildStandings(
      [
        stat({ driverId: 'a', orders: 30 }),
        stat({ driverId: 'b', orders: 80 }),
        stat({ driverId: 'c', orders: 55 }),
      ],
      { ...RULES, nomination: RatingNomination.MOST_ORDERS },
    );
    expect(rows.map((r) => r.driverId)).toEqual(['b', 'c', 'a']);
    expect(rows[0]?.place).toBe(1);
  });

  it('«Лучшая оценка» не берёт тех, у кого мало заказов', () => {
    const rows = buildStandings(
      [
        stat({ driverId: 'few', orders: 5, avgRating: 5 }),
        stat({ driverId: 'many', orders: 40, avgRating: 4.9 }),
      ],
      { ...RULES, nomination: RatingNomination.BEST_RATING },
    );
    expect(rows.map((r) => r.driverId)).toEqual(['many']);
  });

  it('«Новичок» — только те, кто в парке меньше 30 дней', () => {
    const rows = buildStandings(
      [
        stat({ driverId: 'new', orders: 20, tenureDays: 10 }),
        stat({ driverId: 'old', orders: 90, tenureDays: 200 }),
      ],
      { ...RULES, nomination: RatingNomination.NEWCOMER },
    );
    expect(rows.map((r) => r.driverId)).toEqual(['new']);
  });

  it('«Рост» считает прирост в процентах и требует базу прошлой недели', () => {
    const rows = buildStandings(
      [
        stat({ driverId: 'grew', orders: 60, previousOrders: 40 }),
        stat({ driverId: 'tiny', orders: 10, previousOrders: 2 }),
      ],
      { ...RULES, nomination: RatingNomination.GROWTH },
    );
    // tiny вырос на 400%, но базы в 20 заказов у него нет.
    expect(rows.map((r) => r.driverId)).toEqual(['grew']);
    expect(Math.round(rows[0]?.metric ?? 0)).toBe(50);
  });

  it('при равенстве метрики выше тот, у кого больше заказов', () => {
    const rows = buildStandings(
      [
        stat({ driverId: 'a', orders: 40, avgRating: 4.9 }),
        stat({ driverId: 'b', orders: 60, avgRating: 4.9 }),
      ],
      { ...RULES, nomination: RatingNomination.BEST_RATING },
    );
    expect(rows.map((r) => r.driverId)).toEqual(['b', 'a']);
  });
});

describe('право на награду', () => {
  it('жалоба за неделю лишает награды даже в топе', () => {
    const rows = buildStandings([stat({ driverId: 'a', orders: 90, complaints: 1 })], {
      ...RULES,
      nomination: RatingNomination.MOST_ORDERS,
    });
    expect(rows[0]?.place).toBe(1);
    expect(rows[0]?.awardEligible).toBe(false);
    expect(rows[0]?.skipReason).toBe('Жалоба за неделю');
  });

  it('оценка ниже порога лишает награды', () => {
    const { eligible, reason } = awardEligibility(
      stat({ driverId: 'a', orders: 90, avgRating: 4.7 }),
      4.8,
    );
    expect(eligible).toBe(false);
    expect(reason).toBe('Оценка ниже 4.8');
  });

  it('ровно на пороге оценки награда остаётся', () => {
    expect(awardEligibility(stat({ driverId: 'a', avgRating: 4.8 }), 4.8).eligible).toBe(true);
  });

  it('награда есть только у топ-3', () => {
    const rewards = { first: 15_000, second: 10_000, third: 5_000 };
    expect(awardForPlace(1, rewards)).toBe(15_000);
    expect(awardForPlace(3, rewards)).toBe(5_000);
    expect(awardForPlace(4, rewards)).toBe(0);
  });
});

describe('подсказка до места', () => {
  it('считает, сколько заказов не хватает', () => {
    const rows = buildStandings(
      [
        stat({ driverId: 'top', orders: 50 }),
        stat({ driverId: 'tenth', orders: 30 }),
        stat({ driverId: 'me', orders: 25 }),
      ],
      { ...RULES, nomination: RatingNomination.MOST_ORDERS },
    );
    const hint = hintToPlace(rows, 'me', 2, RatingNomination.MOST_ORDERS);
    expect(hint).toEqual({ targetPlace: 2, ordersNeeded: 6 });
  });

  it('не подсказывает тем, кто уже выше цели', () => {
    const rows = buildStandings([stat({ driverId: 'me', orders: 50 })], {
      ...RULES,
      nomination: RatingNomination.MOST_ORDERS,
    });
    expect(hintToPlace(rows, 'me', 10, RatingNomination.MOST_ORDERS)).toBeNull();
  });

  it('в номинации по оценке подсказки нет', () => {
    const rows = buildStandings(
      [stat({ driverId: 'a', orders: 40 }), stat({ driverId: 'me', orders: 30 })],
      { ...RULES, nomination: RatingNomination.BEST_RATING },
    );
    expect(hintToPlace(rows, 'me', 1, RatingNomination.BEST_RATING)).toBeNull();
  });
});

describe('метрики', () => {
  it('рост без прошлой недели не уходит в бесконечность', () => {
    expect(metricFor(stat({ driverId: 'a', orders: 10, previousOrders: 0 }), RatingNomination.GROWTH)).toBe(0);
  });
});
