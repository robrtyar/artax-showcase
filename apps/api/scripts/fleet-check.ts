/**
 * Проверка подключения к Yandex Fleet API — первый этап из раздела 12 ТЗ.
 *
 * Запуск:   npm run fleet:check
 *
 * Скрипт не трогает базу и ничего не меняет во Fleet: только читает и
 * печатает отчёт — какие методы отвечают и какие поля реально приходят.
 * Персональные данные в выводе маскируются: отчёт можно показывать и
 * пересылать, не раскрывая телефоны и номера ВУ водителей.
 */
import type { AppEnv } from '../src/common/env';
import { YandexFleetProvider } from '../src/fleet/yandex-fleet.provider';
import type { FleetDriverProfile, FleetOrder } from '../src/fleet/fleet.types';

function env(): AppEnv {
  const required = ['FLEET_PARK_ID', 'FLEET_API_KEY'] as const;
  const missing = required.filter((k) => !process.env[k]);
  if (missing.length > 0) {
    console.error(`Не заданы переменные: ${missing.join(', ')}`);
    console.error('Заполните их в .env и запустите снова.');
    process.exit(1);
  }

  return {
    FLEET_API_BASE_URL: process.env.FLEET_API_BASE_URL || 'https://fleet-api.taxi.yandex.net',
    FLEET_PARK_ID: process.env.FLEET_PARK_ID,
    FLEET_CLIENT_ID: process.env.FLEET_CLIENT_ID ?? '',
    FLEET_CLID: process.env.FLEET_CLID ?? '',
    FLEET_API_KEY: process.env.FLEET_API_KEY,
  } as AppEnv;
}

/** Телефон и номер ВУ показываем только хвостом. */
function mask(value: string | null | undefined): string {
  if (!value) return '—';
  return value.length <= 4 ? '••••' : `••••${value.slice(-4)}`;
}

/** Показывает только края идентификатора: 1234…cdef. */
function ends(value: string): string {
  return value.length <= 10 ? '••••' : `${value.slice(0, 4)}…${value.slice(-4)}`;
}

/** Сколько записей из выборки имеют непустое поле. */
function filled<T>(rows: T[], get: (row: T) => unknown): string {
  if (rows.length === 0) return '—';
  const n = rows.filter((r) => {
    const v = get(r);
    return v !== null && v !== undefined && v !== '' && v !== 0;
  }).length;
  return `${n} из ${rows.length}`;
}

async function main(): Promise<void> {
  const config = env();
  const provider = new YandexFleetProvider(config);

  console.log('\n═══ Авторизация ═══\n');
  // Печатаем края идентификаторов: хватает, чтобы убедиться, что подставился
  // нужный парк, и при этом отчёт можно показывать кому угодно.
  console.log(`ID парка: ${ends(config.FLEET_PARK_ID)}`);
  console.log(`CLID:     ${config.FLEET_CLID ? ends(config.FLEET_CLID) : 'не задан'}`);
  console.log('Ключ:     задан (значение не печатаем)\n');

  const auth = await provider.detectAuth();
  if (auth) {
    console.log(`✓ Fleet принял X-Client-ID в формате: ${auth.label}`);
    console.log('  Впишите этот вариант в FLEET_CLIENT_ID, чтобы не подбирать');
    console.log('  его при каждом запуске.');
  } else {
    console.log('✗ Ни один формат X-Client-ID не принят.');
    console.log('  Значит дело не в формате, а в ключе или правах парка:');
    console.log('  проверьте FLEET_API_KEY и что парку открыт доступ к API.');
  }

  console.log('\n═══ Условия работы ═══\n');
  try {
    const rules = await provider.listWorkRules();
    console.log(`Условий в парке: ${rules.length}`);
    for (const r of rules) {
      console.log(`  ${r.fleetWorkRuleId}  ${r.name}${r.isEnabled ? '' : '  (выключено)'}`);
    }
    console.log('\nСтавки комиссии Fleet не отдаёт — они зашиты в названия.');
    console.log('Проставьте процент каждому условию в админке: от него');
    console.log('считается реферальный бонус для водителей на этом условии.');
  } catch (e) {
    console.log(`✗ Условия работы недоступны: ${(e as Error).message}`);
  }

  console.log('\n═══ Доступ к методам Fleet API ═══\n');
  const capabilities = await provider.probeCapabilities();
  for (const c of capabilities) {
    const mark = c.available === true ? '✓' : c.available === false ? '✗' : '?';
    const need = c.requirement === 'required' ? 'обязательно' : 'можно обойти';
    console.log(`${mark}  ${c.method.padEnd(26)} ${need.padEnd(14)} ${c.purpose}`);
    if (c.note) console.log(`   ${c.note}`);
  }

  console.log('\n═══ Водители ═══\n');
  let drivers: FleetDriverProfile[] = [];
  try {
    const all = await provider.listDrivers();
    const couriers = all.filter((d) => d.isCourier);
    // Курьеры в приложение не попадают — решение владельца парка.
    drivers = all.filter((d) => !d.isCourier);

    console.log(`Всего профилей: ${all.length}`);
    console.log(`Из них курьеров: ${couriers.length} (в приложение не попадут)`);
    console.log(`Водителей: ${drivers.length}, активных: ${drivers.filter((d) => d.isActive).length}`);
    console.log(`С заданными условиями работы: ${filled(drivers, (d) => d.workRuleId)}`);
    console.log('\nЗаполненность полей:');
    console.log(`  имя и фамилия     ${filled(drivers, (d) => d.firstName && d.lastName)}`);
    console.log(`  телефон           ${filled(drivers, (d) => d.phone)}`);
    console.log(`  номер ВУ          ${filled(drivers, (d) => d.licenseNumber)}`);
    console.log(`  дата подключения  ${filled(drivers, (d) => d.hiredAt)}`);
    console.log(`  привязанное авто  ${filled(drivers, (d) => d.car?.plate)}`);

    const sample = drivers.slice(0, 3);
    if (sample.length > 0) {
      console.log('\nПример (данные замаскированы):');
      for (const d of sample) {
        console.log(
          `  ${d.fleetDriverId}  ${d.firstName} ${d.lastName.slice(0, 1)}.  ` +
            `тел ${mask(d.phone)}  ВУ ${mask(d.licenseNumber)}  ` +
            `авто ${d.car?.plate ?? '—'}  ${d.isActive ? 'работает' : 'не работает'}`,
        );
      }
    }
  } catch (e) {
    console.log(`✗ Список водителей недоступен: ${(e as Error).message}`);
  }

  console.log('\n═══ Балансы ═══\n');
  try {
    const ids = drivers.slice(0, 5).map((d) => d.fleetDriverId);
    if (ids.length === 0) {
      console.log('Нечего проверять: водителей нет.');
    } else {
      const balances = await provider.getBalances(ids);
      console.log(`Получено балансов: ${balances.length} из ${ids.length} запрошенных`);
      for (const b of balances) {
        console.log(`  ${b.fleetDriverId}  ${b.balance} ֏`);
      }
    }
  } catch (e) {
    console.log(`✗ Балансы недоступны: ${(e as Error).message}`);
  }

  console.log('\n═══ Заказы за последние 7 дней ═══\n');
  let orders: FleetOrder[] = [];
  try {
    const to = new Date();
    const from = new Date(to.getTime() - 7 * 86_400_000);
    orders = await provider.listOrders({ from, to });
    const done = orders.filter((o) => !o.isCancelled);
    console.log(`Всего заказов: ${orders.length}`);
    console.log(`Завершённых: ${done.length}, отменённых: ${orders.length - done.length}`);
    console.log('\nЗаполненность полей по завершённым заказам:');
    console.log(`  привязка к водителю ${filled(done, (o) => o.fleetDriverId)}`);
    console.log(`  время окончания     ${filled(done, (o) => o.completedAt)}`);
    console.log(`  стоимость           ${filled(done, (o) => o.price)}`);
    console.log(`  тариф               ${filled(done, (o) => o.tariff)}`);
    console.log(`  привязка к авто     ${filled(done, (o) => o.fleetCarId)}`);

    console.log('\nЧего Fleet в заказах не отдаёт вообще:');
    console.log('  комиссия парка    — считаем сами от стоимости по ставке парка');
    console.log('  оценка пассажира  — номинация «Лучшая оценка» без неё не работает');
    console.log('  жалобы            — правило «без награды при жалобе» без них не работает');
  } catch (e) {
    console.log(`✗ Заказы недоступны: ${(e as Error).message}`);
  }

  console.log('\n═══ Время на линии ═══\n');
  try {
    const to = new Date();
    const from = new Date(to.getTime() - 7 * 86_400_000);
    const work = await provider.listWorkTime({ from, to });
    console.log(`Записей: ${work.length}`);
  } catch (e) {
    console.log(`? Недоступно: ${(e as Error).message}`);
    console.log('  Запасной путь по ТЗ: считаем смены по заказам, точные часы');
    console.log('  оператор загружает отчётом из кабинета Fleet.');
  }

  console.log('\n═══ Что проверить вручную ═══\n');
  console.log('Списание и начисление (chargeDriver / creditDriver) этот скрипт');
  console.log('не трогает: это движение денег. Инструкция на одну тестовую');
  console.log('транзакцию в 1 ֏ — в docs/fleet-api-check.md.\n');
}

main().catch((e) => {
  console.error('\nОшибка проверки:', (e as Error).message);
  process.exit(1);
});
