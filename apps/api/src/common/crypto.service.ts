import { Inject, Injectable } from '@nestjs/common';
import {
  createCipheriv,
  createDecipheriv,
  createHash,
  createHmac,
  randomBytes,
  timingSafeEqual,
} from 'node:crypto';

import { ENV, type AppEnv } from './env';

/**
 * Шифрование персональных данных (номер ВУ, кошелёк Idram) и хэши для поиска
 * совпадений без расшифровки — именно по ним ищутся накрутки в рефералах.
 *
 * AES-256-GCM: формат хранения v1:<iv>:<tag>:<ciphertext>, всё в base64url.
 */
@Injectable()
export class CryptoService {
  private readonly key: Buffer;
  /** Отдельный ключ для хэшей, выведенный из основного: хэши не раскрывают ключ. */
  private readonly hashKey: Buffer;

  constructor(@Inject(ENV) env: AppEnv) {
    this.key = Buffer.from(env.DATA_ENCRYPTION_KEY, 'hex');
    this.hashKey = createHash('sha256').update(this.key).update('artax:hash').digest();
  }

  encrypt(plain: string): string {
    const iv = randomBytes(12);
    const cipher = createCipheriv('aes-256-gcm', this.key, iv);
    const ciphertext = Buffer.concat([cipher.update(plain, 'utf8'), cipher.final()]);
    const tag = cipher.getAuthTag();
    return ['v1', iv.toString('base64url'), tag.toString('base64url'), ciphertext.toString('base64url')].join(':');
  }

  decrypt(stored: string): string {
    const [version, ivB64, tagB64, dataB64] = stored.split(':');
    if (version !== 'v1' || !ivB64 || !tagB64 || !dataB64) {
      throw new Error('Неизвестный формат зашифрованного значения');
    }
    const decipher = createDecipheriv('aes-256-gcm', this.key, Buffer.from(ivB64, 'base64url'));
    decipher.setAuthTag(Buffer.from(tagB64, 'base64url'));
    return Buffer.concat([
      decipher.update(Buffer.from(dataB64, 'base64url')),
      decipher.final(),
    ]).toString('utf8');
  }

  /** Детерминированный хэш для поиска дублей (телефон, ВУ, кошелёк). */
  blindIndex(value: string): string {
    return createHmac('sha256', this.hashKey).update(normalizeForIndex(value)).digest('hex');
  }

  static safeEqual(a: string, b: string): boolean {
    const bufA = Buffer.from(a);
    const bufB = Buffer.from(b);
    if (bufA.length !== bufB.length) return false;
    return timingSafeEqual(bufA, bufB);
  }
}

/** Приводим к единому виду, чтобы «+374 77 12-34-56» и «37477123456» совпали. */
export function normalizeForIndex(value: string): string {
  return value.trim().toLowerCase().replace(/[\s()+-]/g, '');
}

/** Телефон в единый формат: только цифры, с кодом страны. */
export function normalizePhone(raw: string): string {
  const digits = raw.replace(/\D/g, '');
  if (digits.length === 8) return `374${digits}`;
  // Местный формат с нулём: 041 123 456 → 37441123456.
  if (digits.length === 9 && digits.startsWith('0')) return `374${digits.slice(1)}`;
  if (digits.startsWith('00')) return digits.slice(2);
  return digits;
}

export function normalizePlate(raw: string): string {
  return raw.toUpperCase().replace(/[\s-]/g, '');
}
