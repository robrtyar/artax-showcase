import { referralAccrual, referralPeriodEnd } from './referrals.service';

/**
 * Пригласившему — процент от суммы всех заказов друга в течение срока
 * (по умолчанию год) после подключения. Без ограничения по числу заказов.
 */

describe('процент пригласившему', () => {
  it('1% от суммы заказов друга', () => {
    expect(referralAccrual(250_000, 100)).toBe(2_500);
  });

  it('число заказов не ограничивает: за год 3000 поездок по 1000 ֏ — 30 000 ֏', () => {
    expect(referralAccrual(3_000 * 1_000, 100)).toBe(30_000);
  });

  it('процент из настроек: 2% — вдвое больше', () => {
    expect(referralAccrual(5_000, 200)).toBe(100);
  });

  it('округление вниз, а не в пользу водителя', () => {
    expect(referralAccrual(999, 100)).toBe(9);
  });

  it('нет заказов — нет бонуса', () => {
    expect(referralAccrual(0, 100)).toBe(0);
  });
});

describe('срок процента', () => {
  it('год после подключения друга', () => {
    const start = new Date('2026-11-23T10:00:00Z');
    expect(referralPeriodEnd(start, 365).toISOString()).toBe('2027-11-23T10:00:00.000Z');
  });
});
