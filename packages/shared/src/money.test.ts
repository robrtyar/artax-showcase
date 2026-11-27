import { test } from 'node:test';
import assert from 'node:assert/strict';
import { availableForPayout, applyBasisPoints, formatDram, maskAccount } from './money.ts';

test('пример из ТЗ: 12 000 на балансе, 1 000 из них — подарочный бонус', () => {
  const { available } = availableForPayout({
    fleetBalance: 12_000,
    pendingPayouts: 0,
    bonusesHeldInFleet: 1_000,
    rentReserve: 0,
  });
  assert.equal(available, 11_000);
});

test('результат никогда не отрицательный', () => {
  const { available } = availableForPayout({
    fleetBalance: -5_000,
    pendingPayouts: 0,
    bonusesHeldInFleet: 0,
    rentReserve: 0,
  });
  assert.equal(available, 0);
});

test('активная заявка и резерв на аренду вычитаются', () => {
  const { available } = availableForPayout({
    fleetBalance: 50_000,
    pendingPayouts: 10_000,
    bonusesHeldInFleet: 1_000,
    rentReserve: 15_000,
  });
  assert.equal(available, 24_000);
});

test('комиссия парка 3,5% округляется вниз', () => {
  assert.equal(applyBasisPoints(1_000, 350), 35);
  assert.equal(applyBasisPoints(999, 350), 34);
});

test('формат сумм', () => {
  assert.equal(formatDram(11000), '11\u00A0000\u00A0֏');
  assert.equal(formatDram(-500), '−500\u00A0֏');
});

test('реквизиты маскируются', () => {
  assert.equal(maskAccount('37477123456'), '•••• 3456');
});
