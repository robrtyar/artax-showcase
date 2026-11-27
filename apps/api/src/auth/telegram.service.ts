import { Inject, Injectable, Logger } from '@nestjs/common';
import { DomainError, ErrorCode } from '@artax/shared';
import { createHmac, timingSafeEqual } from 'node:crypto';

import { ENV, type AppEnv } from '../common/env';

export interface TelegramInitData {
  telegramId: bigint;
  firstName: string;
  lastName: string | null;
  username: string | null;
  languageCode: string | null;
  /** start_param из ссылки — там лежит реферальный код. */
  startParam: string | null;
  authDate: Date;
}

/** initData живёт сутки: более старую подпись не принимаем. */
const MAX_AGE_SECONDS = 24 * 3600;

/**
 * Проверка подлинности данных Telegram на сервере при каждом запросе
 * (требование раздела 11 ТЗ). Алгоритм — из документации Telegram WebApp:
 * secret = HMAC_SHA256("WebAppData", bot_token), затем сверяем hash
 * от строки проверки.
 */
@Injectable()
export class TelegramAuthService {
  private readonly logger = new Logger(TelegramAuthService.name);
  private readonly secretKey: Buffer;

  constructor(@Inject(ENV) env: AppEnv) {
    this.secretKey = createHmac('sha256', 'WebAppData').update(env.TELEGRAM_BOT_TOKEN).digest();
  }

  verify(initData: string): TelegramInitData {
    const params = new URLSearchParams(initData);
    const hash = params.get('hash');
    if (!hash) {
      throw new DomainError(ErrorCode.TELEGRAM_SIGNATURE_INVALID, 'Нет подписи initData');
    }
    params.delete('hash');

    const checkString = [...params.entries()]
      .map(([k, v]) => [k, v] as const)
      .sort((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0))
      .map(([k, v]) => `${k}=${v}`)
      .join('\n');

    const computed = createHmac('sha256', this.secretKey).update(checkString).digest('hex');
    const expected = Buffer.from(computed, 'hex');
    const given = Buffer.from(hash, 'hex');
    if (expected.length !== given.length || !timingSafeEqual(expected, given)) {
      throw new DomainError(ErrorCode.TELEGRAM_SIGNATURE_INVALID, 'Подпись initData не сходится');
    }

    const authDateRaw = Number(params.get('auth_date'));
    if (!Number.isFinite(authDateRaw)) {
      throw new DomainError(ErrorCode.TELEGRAM_SIGNATURE_INVALID, 'Нет auth_date');
    }
    const ageSeconds = Math.floor(Date.now() / 1000) - authDateRaw;
    if (ageSeconds > MAX_AGE_SECONDS) {
      throw new DomainError(ErrorCode.SESSION_EXPIRED, 'Данные входа устарели, откройте приложение заново');
    }

    const userRaw = params.get('user');
    if (!userRaw) {
      throw new DomainError(ErrorCode.TELEGRAM_SIGNATURE_INVALID, 'Нет данных пользователя');
    }
    const user = JSON.parse(userRaw) as {
      id: number;
      first_name?: string;
      last_name?: string;
      username?: string;
      language_code?: string;
    };

    return {
      telegramId: BigInt(user.id),
      firstName: user.first_name ?? '',
      lastName: user.last_name ?? null,
      username: user.username ?? null,
      languageCode: user.language_code ?? null,
      startParam: params.get('start_param'),
      authDate: new Date(authDateRaw * 1000),
    };
  }
}
