import { Injectable, Logger } from '@nestjs/common';
import { DEFAULT_LOCALE, LOCALES, type Locale } from '@artax/shared';
import { readFileSync } from 'node:fs';

type Dictionary = Record<string, unknown>;

/**
 * Тексты лежат отдельно от кода — в packages/shared/locales/*.json, —
 * чтобы их можно было править без разработчика (раздел 10 ТЗ).
 * Эти же файлы использует мини-апп, так что уведомление и экран говорят
 * одними и теми же словами.
 */
@Injectable()
export class I18nService {
  private readonly logger = new Logger(I18nService.name);
  private readonly dictionaries = new Map<Locale, Dictionary>();

  constructor() {
    for (const locale of LOCALES) {
      try {
        const path = require.resolve(`@artax/shared/locales/${locale}.json`);
        this.dictionaries.set(locale, JSON.parse(readFileSync(path, 'utf8')) as Dictionary);
      } catch (e) {
        this.logger.error(`Не загрузился словарь ${locale}: ${(e as Error).message}`);
        this.dictionaries.set(locale, {});
      }
    }
  }

  /**
   * t('notifications.payoutPaid', 'ru', { amount: '10 000 ֏' }).
   * Если ключа нет — возвращаем сам ключ: пустая строка в уведомлении о деньгах
   * хуже, чем заметная подсказка переводчику.
   */
  t(key: string, locale: Locale = DEFAULT_LOCALE, params: Record<string, string | number> = {}): string {
    const text = this.lookup(key, locale) ?? this.lookup(key, DEFAULT_LOCALE) ?? key;
    return text.replace(/\{\{(\w+)\}\}/g, (_m, name: string) =>
      name in params ? String(params[name]) : `{{${name}}}`,
    );
  }

  private lookup(key: string, locale: Locale): string | null {
    let node: unknown = this.dictionaries.get(locale);
    for (const part of key.split('.')) {
      if (typeof node !== 'object' || node === null) return null;
      node = (node as Dictionary)[part];
    }
    return typeof node === 'string' ? node : null;
  }
}
