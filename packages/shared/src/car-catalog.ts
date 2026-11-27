import { YANDEX_CARS, YANDEX_CAR_EXCEPTIONS, YANDEX_TARIFFS, type YandexTariff } from './yandex-cars';

/**
 * Марки и модели для анкеты нового водителя — все машины из списка
 * Яндекс Такси для Еревана (yandex-cars.ts). Названия там те же, что во Fleet.
 * Сервер при выдаче добавляет пары из машин парка, которых в списке нет.
 */
export const CAR_CATALOG: Record<string, string[]> = Object.fromEntries(
  Object.entries(YANDEX_CARS).map(([brand, models]) => [brand, Object.keys(models)]),
);

/** Самый старый год выпуска в анкете: старше машин в парке нет. */
export const CAR_MIN_YEAR = 1995;

/** Названия тарифов — как в приложении Яндекс Про, на всех языках одинаковые. */
export const YANDEX_TARIFF_NAMES: Record<YandexTariff, string> = {
  start: 'Start',
  intercity: 'Intercity',
  comfort: 'Comfort',
  comfort_plus: 'Comfort+',
  electro: 'Electro',
  minivan: 'Minivan',
  business: 'Business',
  premier: 'Premier',
};

export interface CarTariff {
  tariff: YandexTariff;
  /** С какого года выпуска модель проходит в тариф; null — не проходит вовсе. */
  fromYear: number | null;
  /** Проходит ли машина этого года. */
  ok: boolean;
  /** Модель не проходит, кроме машин from–to годов, подключённых до before. */
  exception?: { from: number; to: number; before: string };
}

export interface CarTariffs {
  /** Модель есть в списке Яндекса. Если нет — тарифы уточняет оператор. */
  known: boolean;
  tariffs: CarTariff[];
}

function findKey<T>(record: Record<string, T>, name: string): string | undefined {
  const lower = name.trim().toLowerCase();
  return Object.keys(record).find((k) => k.toLowerCase() === lower);
}

/**
 * В какие тарифы Яндекса проходит машина. Регистр не важен: Fleet и Яндекс
 * иногда пишут модель по-разному (E-QM5 / e-QM5).
 */
export function carTariffs(brand: string, model: string, year: number | null): CarTariffs {
  const b = findKey(YANDEX_CARS, brand);
  const m = b ? findKey(YANDEX_CARS[b]!, model) : undefined;
  if (!b || !m) return { known: false, tariffs: [] };

  const years = YANDEX_CARS[b]![m]!;
  return {
    known: true,
    tariffs: YANDEX_TARIFFS.map((tariff, i) => {
      const fromYear = years[i] || null;
      const exc = YANDEX_CAR_EXCEPTIONS.find((e) => e.brand === b && e.model === m && e.tariff === tariff);
      return {
        tariff,
        fromYear,
        ok: year !== null && fromYear !== null && year >= fromYear,
        ...(exc ? { exception: { from: exc.from, to: exc.to, before: exc.before } } : {}),
      };
    }),
  };
}

/** Сводит каталог и пары из парка в один отсортированный список. */
export function mergeCarCatalog(
  base: Record<string, string[]>,
  extra: Array<{ brand: string; model: string }>,
): Array<{ brand: string; models: string[] }> {
  const map = new Map<string, Set<string>>();
  for (const [brand, models] of Object.entries(base)) map.set(brand, new Set(models));
  for (const { brand, model } of extra) {
    const b = brand.trim();
    const m = model.trim();
    if (!b || !m) continue;
    // Марку из парка кладём к уже известной, даже если регистр другой.
    const key = [...map.keys()].find((k) => k.toLowerCase() === b.toLowerCase()) ?? b;
    if (!map.has(key)) map.set(key, new Set());
    const models = map.get(key)!;
    if (![...models].some((x) => x.toLowerCase() === m.toLowerCase())) models.add(m);
  }
  const byName = (a: string, b: string) => a.localeCompare(b, 'en', { numeric: true, sensitivity: 'base' });
  return [...map.entries()]
    .sort(([a], [b]) => byName(a, b))
    .map(([brand, models]) => ({ brand, models: [...models].sort(byName) }));
}
