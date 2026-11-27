/**
 * Обновляет справочник «какая машина в какие тарифы Яндекса проходит»
 * со страницы Яндекс Про для Еревана и перезаписывает
 * packages/shared/src/yandex-cars.ts.
 *
 *   npx tsx apps/api/scripts/update-yandex-cars.ts
 *
 * Ничего не отправляет и ни к чему не подключается — только читает
 * публичную страницу. Запускать, когда Яндекс обновит список (дата
 * обновления видна вверху страницы).
 */
import { writeFileSync } from 'node:fs';
import { resolve } from 'node:path';

const URL = 'https://pro.yandex.com/am-hy/erevan/knowledge-base/taxi/tariffs/auto-list?section=business';
const OUT = resolve(__dirname, '../../../packages/shared/src/yandex-cars.ts');

/** Заголовки разделов на странице → наши ключи тарифов. Порядок важен: по нему кодируются годы. */
const TARIFF_TITLES: Record<string, string> = {
  Start: 'start',
  Intercity: 'intercity',
  Comfort: 'comfort',
  'Comfort+': 'comfort_plus',
  Electro: 'electro',
  Minivan: 'minivan',
  Business: 'business',
  Premier: 'premier',
};
const TARIFFS = Object.values(TARIFF_TITLES);

/** Марки из нескольких слов — остальные марки состоят из первого слова названия. */
const MULTI_WORD_BRANDS = ['Great Wall', 'Iran Khodro', 'LADA (ВАЗ)', 'Land Rover', 'Lynk & Co'];

interface Node {
  type?: string;
  values?: { title?: string; body?: string[][] };
  children?: Node[];
  [k: string]: unknown;
}

function clean(s: string): string {
  return s.replace(/<[^>]+>/g, '').replace(/ /g, ' ').replace(/\s+/g, ' ').trim();
}

function split(name: string): [string, string] | null {
  const multi = MULTI_WORD_BRANDS.find((b) => name.toLowerCase().startsWith(`${b.toLowerCase()} `));
  const brand = multi ?? name.split(' ')[0]!;
  const model = name.slice(brand.length).trim();
  return model ? [brand, model] : null;
}

async function main(): Promise<void> {
  const res = await fetch(URL, { headers: { 'User-Agent': 'Mozilla/5.0' } });
  if (!res.ok) throw new Error(`Страница ответила ${res.status}`);
  const html = await res.text();
  const json = /<script id="__NEXT_DATA__" type="application\/json">([\s\S]*?)<\/script>/.exec(html)?.[1];
  if (!json) throw new Error('На странице нет данных — Яндекс поменял вёрстку, нужен новый разбор');

  // Таблицы лежат в разделах-аккордеонах, по одному на тариф.
  const tables: Record<string, string[][]> = {};
  const walk = (n: unknown): void => {
    if (Array.isArray(n)) return n.forEach(walk);
    if (!n || typeof n !== 'object') return;
    const node = n as Node;
    const title = node.values?.title;
    if (node.type?.startsWith('Accordion') && title && TARIFF_TITLES[title] && node.children) {
      tables[TARIFF_TITLES[title]] = node.children.flatMap((c) => (c.type === 'Table' ? c.values?.body ?? [] : []));
    }
    Object.values(node).forEach(walk);
  };
  walk(JSON.parse(json));

  const missing = TARIFFS.filter((t) => !tables[t]?.length);
  if (missing.length) throw new Error(`Не нашли тарифы: ${missing.join(', ')}`);

  // «13 May 2026» вверху страницы → 2026-05-13.
  const months = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];
  const d = /(\d{1,2}) ([A-Za-z]{3})[a-z]* (20\d{2})/.exec(clean(html.slice(0, 200_000)));
  const month = d ? months.indexOf(d[2]!.toLowerCase()) + 1 : 0;
  const updated = d && month ? `${d[3]}-${String(month).padStart(2, '0')}-${d[1]!.padStart(2, '0')}` : null;

  // Одна и та же марка иногда написана по-разному (SEAT / Seat) — берём самое частое написание.
  const spellings = new Map<string, Map<string, number>>();
  const rows: Array<{ tariff: number; brand: string; model: string; value: string }> = [];
  TARIFFS.forEach((tariff, ti) => {
    for (const row of tables[tariff]!) {
      if (row.length !== 2) continue;
      const parts = split(clean(row[0]!));
      if (!parts) continue;
      const [brand, model] = parts;
      const key = brand.toLowerCase();
      const counts = spellings.get(key) ?? new Map<string, number>();
      counts.set(brand, (counts.get(brand) ?? 0) + 1);
      spellings.set(key, counts);
      rows.push({ tariff: ti, brand, model, value: clean(row[1]!) });
    }
  });
  const canonical = (brand: string) =>
    [...spellings.get(brand.toLowerCase())!.entries()].sort((a, b) => b[1] - a[1])[0]![0];

  // Модель → год, с которого проходит в каждый тариф (0 — не проходит).
  const cars: Record<string, Record<string, number[]>> = {};
  const exceptions: Array<{ brand: string; model: string; tariff: string; from: number; to: number; before: string }> =
    [];
  const modelKey = new Map<string, string>();
  for (const r of rows) {
    const brand = canonical(r.brand);
    // Модели сравниваем без учёта регистра (E-QM5 / e-QM5), имя — первое встреченное.
    const mk = `${brand}|${r.model.toLowerCase()}`;
    const model = modelKey.get(mk) ?? r.model;
    modelKey.set(mk, model);
    const years = ((cars[brand] ??= {})[model] ??= TARIFFS.map(() => 0));
    const from = /սկսած (\d{4})/.exec(r.value);
    if (from) {
      years[r.tariff] = Number(from[1]);
      continue;
    }
    // «Не подходит, кроме машин 2023–2025 годов, подключённых до 29 декабря 2025».
    const exc = /(\d{4})–(\d{4}).*?(\d{4}) թ\. դեկտեմբերի (\d{1,2})/.exec(r.value);
    if (exc) {
      exceptions.push({
        brand,
        model,
        tariff: TARIFFS[r.tariff]!,
        from: Number(exc[1]),
        to: Number(exc[2]),
        before: `${exc[3]}-12-${exc[4]!.padStart(2, '0')}`,
      });
    }
  }

  const sorted = Object.fromEntries(
    Object.keys(cars)
      .sort((a, b) => a.localeCompare(b, 'en', { sensitivity: 'base' }))
      .map((b) => [
        b,
        Object.fromEntries(
          Object.keys(cars[b]!)
            .sort((x, y) => x.localeCompare(y, 'en', { numeric: true, sensitivity: 'base' }))
            .map((m) => [m, cars[b]![m]]),
        ),
      ]),
  );
  const modelCount = Object.values(sorted).reduce((n, m) => n + Object.keys(m).length, 0);

  const body = `/**
 * Какие машины в какие тарифы Яндекс Такси проходят в Ереване.
 *
 * СГЕНЕРИРОВАНО — не править руками. Источник:
 * ${URL}
 * Обновлено на странице: ${updated ?? 'дата не найдена'}. Обновить: npx tsx apps/api/scripts/update-yandex-cars.ts
 *
 * Для каждой модели — год выпуска, начиная с которого она проходит в тариф,
 * в порядке YANDEX_TARIFFS; 0 — не проходит. Окончательно решает Яндекс.
 */

export const YANDEX_TARIFFS = ${JSON.stringify(TARIFFS)} as const;
export type YandexTariff = (typeof YANDEX_TARIFFS)[number];

export const YANDEX_CARS_UPDATED = ${JSON.stringify(updated)};

/** Марка → модель → годы по тарифам (${modelCount} моделей). */
export const YANDEX_CARS: Record<string, Record<string, number[]>> = ${JSON.stringify(sorted)};

/**
 * Исключения: модель в тариф не проходит, кроме машин этих годов,
 * подключённых к сервису до указанной даты.
 */
export const YANDEX_CAR_EXCEPTIONS: Array<{
  brand: string;
  model: string;
  tariff: YandexTariff;
  from: number;
  to: number;
  before: string;
}> = ${JSON.stringify(exceptions)};
`;
  writeFileSync(OUT, body, 'utf8');
  console.log(`Готово: ${modelCount} моделей, ${exceptions.length} исключений, обновлено ${updated ?? '—'}`);
}

main().catch((e) => {
  console.error((e as Error).message);
  process.exit(1);
});
