import { League, RatingNomination } from '@prisma/client';

/**
 * Чистая часть рейтинга (раздел 7 ТЗ): границы недели, деление на лиги,
 * расстановка мест и правила наград.
 *
 * Вынесено из сервиса намеренно: правил много, они взаимодействуют
 * (минимум заказов, оценка, жалобы, лига), и ошибка здесь тихо раздаёт
 * или не раздаёт деньги. Здесь всё проверяется тестами без базы.
 *
 * Время считается в часовом поясе парка: процесс запускается с TZ=Asia/Yerevan.
 */

export interface WeekBounds {
  start: Date;
  end: Date;
}

/**
 * Начало и конец недели, в которую попадает дата.
 * weekStartDay: 1 — понедельник, 0 — воскресенье.
 */
export function weekBounds(date: Date, weekStartDay = 1): WeekBounds {
  const start = new Date(date.getFullYear(), date.getMonth(), date.getDate());
  const shift = (start.getDay() - weekStartDay + 7) % 7;
  start.setDate(start.getDate() - shift);

  const end = new Date(start);
  end.setDate(end.getDate() + 7);
  return { start, end };
}

/** Границы календарного месяца, в который попадает дата. */
export function monthBounds(date: Date): WeekBounds {
  const start = new Date(date.getFullYear(), date.getMonth(), 1);
  const end = new Date(date.getFullYear(), date.getMonth() + 1, 1);
  return { start, end };
}

/** Предыдущий месяц относительно переданного. */
export function previousMonth(bounds: WeekBounds): WeekBounds {
  const start = new Date(bounds.start.getFullYear(), bounds.start.getMonth() - 1, 1);
  return { start, end: new Date(bounds.start) };
}

/** Предыдущая неделя относительно переданной. */
export function previousWeek(bounds: WeekBounds): WeekBounds {
  const start = new Date(bounds.start);
  start.setDate(start.getDate() - 7);
  const end = new Date(bounds.start);
  return { start, end };
}

/** Статистика водителя за неделю — всё, что нужно всем номинациям. */
export interface DriverWeekStat {
  driverId: string;
  name: string;
  orders: number;
  avgRating: number | null;
  complaints: number;
  onlineMinutes: number;
  /** Заказов за прошлую неделю — для лиги и номинации «Рост». */
  previousOrders: number;
  /** Сколько дней водитель в парке — для номинации «Новичок». */
  tenureDays: number;
  /** Друзей, добравшихся до цели, — для «Рекрутера месяца». */
  recruited: number;
}

/**
 * Лига определяется по прошлой неделе (раздел 7 ТЗ). Граница — настройка.
 * Позже сюда же добавятся лиги по тарифам: функция принимает статистику
 * целиком, а не одно число, чтобы это не ломало вызовы.
 */
export function assignLeague(stat: DriverWeekStat, boundaryOrders: number): League {
  return stat.previousOrders >= boundaryOrders ? League.FULL_DAY : League.PART_TIME;
}

export interface NominationRules {
  /** Минимум заказов для номинации «Лучшая оценка». */
  bestRatingMinOrders: number;
  /** Минимум заказов прошлой недели для номинации «Рост». */
  growthMinPreviousOrders: number;
  /** До скольких дней водитель считается новичком. */
  newbieDays: number;
}

/** Попадает ли водитель в номинацию вообще. */
export function isEligibleForNomination(
  stat: DriverWeekStat,
  nomination: RatingNomination,
  rules: NominationRules,
): boolean {
  switch (nomination) {
    case RatingNomination.MOST_ORDERS:
      return stat.orders > 0;
    case RatingNomination.BEST_RATING:
      return stat.orders >= rules.bestRatingMinOrders && stat.avgRating !== null;
    case RatingNomination.NEWCOMER:
      return stat.tenureDays < rules.newbieDays && stat.orders > 0;
    case RatingNomination.GROWTH:
      return stat.previousOrders >= rules.growthMinPreviousOrders && stat.orders > 0;
    case RatingNomination.RECRUITER_OF_MONTH:
      return stat.recruited > 0;
    default:
      return false;
  }
}

/** Значение, по которому сравниваются водители в номинации. */
export function metricFor(stat: DriverWeekStat, nomination: RatingNomination): number {
  switch (nomination) {
    case RatingNomination.MOST_ORDERS:
    case RatingNomination.NEWCOMER:
      return stat.orders;
    case RatingNomination.BEST_RATING:
      return stat.avgRating ?? 0;
    case RatingNomination.GROWTH:
      // Прирост заказов к прошлой неделе, в процентах.
      return stat.previousOrders > 0
        ? ((stat.orders - stat.previousOrders) / stat.previousOrders) * 100
        : 0;
    case RatingNomination.RECRUITER_OF_MONTH:
      return stat.recruited;
    default:
      return 0;
  }
}

export interface StandingRow {
  driverId: string;
  name: string;
  place: number;
  metric: number;
  orders: number;
  avgRating: number | null;
  complaints: number;
  /** Награда положена только если нет жалоб и оценка не ниже порога. */
  awardEligible: boolean;
  /** Почему награды не будет, если место призовое. */
  skipReason: string | null;
}

export interface StandingsOptions extends NominationRules {
  nomination: RatingNomination;
  /** Оценка ниже этой — без награды, даже в топе. */
  minRatingForAward: number;
}

/**
 * Расставляет места в номинации.
 *
 * Сортировка — по метрике, при равенстве выше тот, у кого больше заказов,
 * потом — у кого выше оценка. Без этого места прыгали бы между прогонами.
 */
export function buildStandings(stats: DriverWeekStat[], opts: StandingsOptions): StandingRow[] {
  const eligible = stats.filter((s) => isEligibleForNomination(s, opts.nomination, opts));

  const sorted = [...eligible].sort((a, b) => {
    const diff = metricFor(b, opts.nomination) - metricFor(a, opts.nomination);
    if (diff !== 0) return diff;
    if (b.orders !== a.orders) return b.orders - a.orders;
    return (b.avgRating ?? 0) - (a.avgRating ?? 0);
  });

  return sorted.map((stat, index) => {
    const { eligible: awardEligible, reason } = awardEligibility(stat, opts.minRatingForAward);
    return {
      driverId: stat.driverId,
      name: stat.name,
      place: index + 1,
      metric: metricFor(stat, opts.nomination),
      orders: stat.orders,
      avgRating: stat.avgRating,
      complaints: stat.complaints,
      awardEligible,
      skipReason: reason,
    };
  });
}

/**
 * «С оценкой ниже 4,8 или жалобой за неделю — без награды, даже в топе»
 * (раздел 7 ТЗ). Место при этом сохраняется: водитель остаётся в списке.
 */
export function awardEligibility(
  stat: DriverWeekStat,
  minRating: number,
): { eligible: boolean; reason: string | null } {
  if (stat.complaints > 0) {
    return { eligible: false, reason: 'Жалоба за неделю' };
  }
  if (stat.avgRating !== null && stat.avgRating < minRating) {
    return { eligible: false, reason: `Оценка ниже ${minRating}` };
  }
  return { eligible: true, reason: null };
}

export interface RewardTable {
  first: number;
  second: number;
  third: number;
}

/** Награда за место. Топ-3, дальше — ноль. */
export function awardForPlace(place: number, rewards: RewardTable): number {
  if (place === 1) return rewards.first;
  if (place === 2) return rewards.second;
  if (place === 3) return rewards.third;
  return 0;
}

/**
 * Подсказка «До 10-го места — ещё 9 заказов» (раздел 7 ТЗ).
 * Считается только для номинаций, где метрика — заказы: в оценке и росте
 * такая подсказка смысла не имеет.
 */
export function hintToPlace(
  standings: StandingRow[],
  driverId: string,
  targetPlace: number,
  nomination: RatingNomination,
): { targetPlace: number; ordersNeeded: number } | null {
  if (nomination !== RatingNomination.MOST_ORDERS && nomination !== RatingNomination.NEWCOMER) {
    return null;
  }

  const me = standings.find((s) => s.driverId === driverId);
  if (!me || me.place <= targetPlace) return null;

  const target = standings[targetPlace - 1];
  if (!target) return null;

  // Чтобы занять место, нужно обойти того, кто на нём стоит.
  const ordersNeeded = Math.max(1, target.orders - me.orders + 1);
  return { targetPlace, ordersNeeded };
}
