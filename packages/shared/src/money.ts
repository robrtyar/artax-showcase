/**
 * Деньги в ARTAX.
 *
 * Валюта — армянский драм (֏). Храним и считаем ТОЛЬКО целыми числами драмов:
 * дробных единиц у драма в обиходе нет, а float в деньгах недопустим.
 * Проценты (комиссия парка 3,5%) задаются в basis points — 350 bp = 3,5%.
 */

export const CURRENCY = 'AMD' as const;
export const CURRENCY_SYMBOL = '֏';

/** Сумма в драмах. Всегда целое число. */
export type Dram = number;

export function assertDram(value: number, field = 'amount'): asserts value is Dram {
  if (!Number.isInteger(value)) {
    throw new Error(`${field}: сумма в драмах должна быть целым числом, получено ${value}`);
  }
  if (!Number.isSafeInteger(value)) {
    throw new Error(`${field}: сумма вне безопасного диапазона: ${value}`);
  }
}

/** Проценты в basis points: 350 bp = 3,5%. */
export type BasisPoints = number;

/** Доля от суммы в basis points, округление вниз — в пользу парка не округляем. */
export function applyBasisPoints(amount: Dram, bp: BasisPoints): Dram {
  assertDram(amount);
  return Math.floor((amount * bp) / 10_000);
}

export function clampNonNegative(amount: number): Dram {
  return amount > 0 ? Math.floor(amount) : 0;
}

/**
 * Слагаемые формулы «Доступно к выводу» (раздел 3 ТЗ).
 * Все значения — положительные суммы в драмах.
 */
export interface AvailableForPayoutInput {
  /** Баланс водителя во Fleet (может быть отрицательным). */
  fleetBalance: number;
  /** Сумма заявок на выплату в статусах «Новая» и «В работе». */
  pendingPayouts: Dram;
  /**
   * Бонусы, которые парк уже положил на баланс Яндекс Про с пометкой
   * «не для вывода» (подарочная 1 000 ֏ и т.п.). Во Fleet они выглядят
   * как обычные деньги, поэтому вычитаем их здесь.
   */
  bonusesHeldInFleet: Dram;
  /**
   * Неоплаченная аренда за текущий период — только если в настройках парка
   * включён переключатель «Резерв на аренду» (раздел 8 ТЗ).
   */
  rentReserve: Dram;
}

export interface AvailableForPayoutResult {
  available: Dram;
  /** Разбивка для экрана и для журнала: почему получилась именно эта цифра. */
  breakdown: AvailableForPayoutInput;
}

/**
 * Доступно = Баланс Fleet − заявки в обработке − бонусы во Fleet − резерв на аренду,
 * но не меньше нуля.
 */
export function availableForPayout(input: AvailableForPayoutInput): AvailableForPayoutResult {
  const { fleetBalance, pendingPayouts, bonusesHeldInFleet, rentReserve } = input;
  const raw = fleetBalance - pendingPayouts - bonusesHeldInFleet - rentReserve;
  return { available: clampNonNegative(raw), breakdown: { ...input } };
}

/** Формат для интерфейса: 11 000 ֏ (неразрывный пробел между разрядами). */
export function formatDram(amount: number, opts: { withSymbol?: boolean } = {}): string {
  const { withSymbol = true } = opts;
  const sign = amount < 0 ? '−' : '';
  const digits = Math.abs(Math.trunc(amount))
    .toString()
    .replace(/\B(?=(\d{3})+(?!\d))/g, '\u00A0');
  return withSymbol ? `${sign}${digits}\u00A0${CURRENCY_SYMBOL}` : `${sign}${digits}`;
}

/** Маскирование реквизитов: водителю показываем только хвост (раздел 2 ТЗ). */
export function maskAccount(account: string): string {
  const clean = account.replace(/\s+/g, '');
  if (clean.length <= 4) return '••••';
  return `•••• ${clean.slice(-4)}`;
}
