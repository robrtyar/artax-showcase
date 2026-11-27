import { DomainError, ErrorCode } from '@artax/shared';
import { createHmac } from 'node:crypto';

import type { AppEnv } from '../common/env';
import { TelegramAuthService } from './telegram.service';

/**
 * Подпись Telegram — единственное, что подтверждает личность водителя:
 * паролей и SMS в продукте нет. Поэтому проверяем её поведение отдельно.
 */
const BOT_TOKEN = '123456:TEST-TOKEN-FOR-UNIT-TESTS';

function buildInitData(overrides: Record<string, string> = {}, token = BOT_TOKEN): string {
  const params: Record<string, string> = {
    auth_date: String(Math.floor(Date.now() / 1000)),
    query_id: 'AAE',
    user: JSON.stringify({ id: 777, first_name: 'Արամ', last_name: 'Հակոբյան', language_code: 'hy' }),
    ...overrides,
  };

  const checkString = Object.keys(params)
    .sort()
    .map((k) => `${k}=${params[k]}`)
    .join('\n');
  const secret = createHmac('sha256', 'WebAppData').update(token).digest();
  const hash = createHmac('sha256', secret).update(checkString).digest('hex');

  const search = new URLSearchParams(params);
  search.set('hash', hash);
  return search.toString();
}

function service(): TelegramAuthService {
  return new TelegramAuthService({ TELEGRAM_BOT_TOKEN: BOT_TOKEN } as AppEnv);
}

describe('TelegramAuthService', () => {
  it('принимает корректно подписанные данные', () => {
    const data = service().verify(buildInitData());
    expect(data.telegramId).toBe(777n);
    expect(data.firstName).toBe('Արամ');
    expect(data.languageCode).toBe('hy');
  });

  it('отклоняет подпись, сделанную чужим токеном', () => {
    const foreign = buildInitData({}, '999999:SOMEONE-ELSE');
    expect(() => service().verify(foreign)).toThrow(DomainError);
  });

  it('отклоняет подменённые поля при сохранённой подписи', () => {
    const original = new URLSearchParams(buildInitData());
    original.set('user', JSON.stringify({ id: 1, first_name: 'Чужой' }));
    expect(() => service().verify(original.toString())).toThrow(DomainError);
  });

  it('не принимает данные без подписи', () => {
    const noHash = new URLSearchParams(buildInitData());
    noHash.delete('hash');
    try {
      service().verify(noHash.toString());
      throw new Error('должно было упасть');
    } catch (e) {
      expect((e as DomainError).code).toBe(ErrorCode.TELEGRAM_SIGNATURE_INVALID);
    }
  });

  it('считает вход просроченным через сутки', () => {
    const old = String(Math.floor(Date.now() / 1000) - 25 * 3600);
    try {
      service().verify(buildInitData({ auth_date: old }));
      throw new Error('должно было упасть');
    } catch (e) {
      expect((e as DomainError).code).toBe(ErrorCode.SESSION_EXPIRED);
    }
  });

  it('забирает реферальный код из ссылки', () => {
    const data = service().verify(buildInitData({ start_param: 'AB12CD' }));
    expect(data.startParam).toBe('AB12CD');
  });
});
