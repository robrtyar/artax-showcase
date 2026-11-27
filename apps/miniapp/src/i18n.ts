import { DEFAULT_LOCALE, LOCALES, type Locale } from '@artax/shared';

import en from '@locales/en.json';
import hy from '@locales/hy.json';
import ru from '@locales/ru.json';

type Dictionary = Record<string, unknown>;

const dictionaries: Record<Locale, Dictionary> = { hy, ru, en };

let current: Locale = DEFAULT_LOCALE;

export function setLocale(locale: Locale): void {
  current = LOCALES.includes(locale) ? locale : DEFAULT_LOCALE;
  document.documentElement.lang = current;
}

export function getLocale(): Locale {
  return current;
}

// Даты и время — на языке приложения, а не телефона: иначе в английском
// интерфейсе на русском телефоне вылезает «1 декабря».
const DATE_LOCALES: Record<Locale, string> = { hy: 'hy-AM', ru: 'ru-RU', en: 'en-GB' };

export function dateLocale(): string {
  return DATE_LOCALES[current];
}

/**
 * Перевод по ключу из packages/shared/locales. Те же ключи использует сервер
 * в уведомлениях, поэтому приложение и бот говорят одинаково.
 */
export function t(key: string, params: Record<string, string | number> = {}): string {
  const text = lookup(key, current) ?? lookup(key, DEFAULT_LOCALE) ?? key;
  return text.replace(/\{\{(\w+)\}\}/g, (_m, name: string) =>
    name in params ? String(params[name]) : `{{${name}}}`,
  );
}

function lookup(key: string, locale: Locale): string | null {
  let node: unknown = dictionaries[locale];
  for (const part of key.split('.')) {
    if (typeof node !== 'object' || node === null) return null;
    node = (node as Dictionary)[part];
  }
  return typeof node === 'string' ? node : null;
}

/**
 * Число со склонением: plural(94, 'rating.ordersUnit') → «94 заказа».
 * Ищет ключи <key>_one / _few / _many; если их нет, берёт сам ключ,
 * поэтому языки без склонения (армянский) ничего не требуют.
 */
export function plural(count: number, key: string): string {
  const form = pluralForm(count, current);
  const word =
    lookup(`${key}_${form}`, current) ??
    lookup(key, current) ??
    lookup(`${key}_${form}`, DEFAULT_LOCALE) ??
    lookup(key, DEFAULT_LOCALE) ??
    key;
  return `${count} ${word}`;
}

function pluralForm(count: number, locale: Locale): 'one' | 'few' | 'many' {
  if (locale === 'ru') {
    const mod10 = count % 10;
    const mod100 = count % 100;
    if (mod10 === 1 && mod100 !== 11) return 'one';
    if (mod10 >= 2 && mod10 <= 4 && (mod100 < 12 || mod100 > 14)) return 'few';
    return 'many';
  }
  return count === 1 ? 'one' : 'many';
}

/** Текст ошибки сервера: берём перевод по машинному коду. */
export function errorText(code: string | undefined, fallback?: string): string {
  if (!code) return fallback ?? t('errors.INTERNAL');
  const translated = lookup(`errors.${code}`, current) ?? lookup(`errors.${code}`, DEFAULT_LOCALE);
  return translated ?? fallback ?? t('errors.INTERNAL');
}
