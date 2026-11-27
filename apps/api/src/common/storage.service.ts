import { Inject, Injectable, Logger } from '@nestjs/common';
import { DomainError, ErrorCode } from '@artax/shared';
import { randomUUID } from 'node:crypto';

import { ENV, type AppEnv } from './env';

/** Что принимаем: только картинки и только те, что открывает любой телефон. */
const MIME_EXTENSIONS: Record<string, string> = {
  'image/jpeg': 'jpg',
  'image/png': 'png',
  'image/webp': 'webp',
};

/** Два мегабайта на снимок. Больше незачем: это фотография машины, не плакат. */
const MAX_BYTES = 2 * 1024 * 1024;

/**
 * Хранилище картинок.
 *
 * Диск рядом с приложением не годится: у бесплатного хостинга он временный,
 * и загруженные фотографии исчезли бы при первом же обновлении. Поэтому
 * файлы уезжают в хранилище Supabase — туда же, где живёт база.
 */
@Injectable()
export class StorageService {
  private readonly logger = new Logger(StorageService.name);

  constructor(@Inject(ENV) private readonly env: AppEnv) {}

  /**
   * Нет ключа — нет загрузки фотографий, но всё остальное работает.
   *
   * Падать при старте из-за ненастроенного хранилища нельзя: деньги,
   * балансы и вход водителей от фотографий не зависят, а уронить рабочее
   * приложение ради необязательной возможности — плохая сделка.
   */
  get isConfigured(): boolean {
    return (
      this.env.STORAGE_DRIVER === 'supabase' &&
      Boolean(this.env.SUPABASE_URL) &&
      Boolean(this.env.SUPABASE_SERVICE_KEY)
    );
  }

  /** Полный адрес картинки. Корзина публичная, подписывать ссылки не нужно. */
  publicUrl(path: string): string {
    const base = this.env.SUPABASE_URL.replace(/\/+$/, '');
    return `${base}/storage/v1/object/public/${this.env.SUPABASE_BUCKET}/${path}`;
  }

  /**
   * Кладёт картинку и возвращает путь внутри корзины. Путь, а не адрес:
   * хранилище когда-нибудь сменится, и переписывать базу из-за этого
   * не хочется.
   */
  async uploadImage(base64: string, contentType: string, prefix: string): Promise<string> {
    if (!this.isConfigured) {
      this.logger.error('SUPABASE_SERVICE_KEY не задан — фотографии загружать некуда');
      throw new DomainError(ErrorCode.INTERNAL, 'Загрузка фотографий пока не настроена');
    }
    const extension = MIME_EXTENSIONS[contentType];
    if (!extension) {
      throw new DomainError(ErrorCode.VALIDATION_FAILED, 'Картинка должна быть JPEG, PNG или WebP');
    }

    const bytes = Buffer.from(base64, 'base64');
    if (bytes.length === 0) throw new DomainError(ErrorCode.VALIDATION_FAILED, 'Пустой файл');
    if (bytes.length > MAX_BYTES) {
      throw new DomainError(ErrorCode.VALIDATION_FAILED, 'Картинка больше 2 МБ');
    }
    // Проверяем не расширение, а само содержимое: подписи файлов подделать
    // труднее, чем заголовок, а принимать исполняемое под видом картинки
    // мы не хотим.
    if (!looksLikeImage(bytes)) {
      throw new DomainError(ErrorCode.VALIDATION_FAILED, 'Это не картинка');
    }

    const path = `${prefix}/${randomUUID()}.${extension}`;
    const base = this.env.SUPABASE_URL.replace(/\/+$/, '');
    const res = await fetch(`${base}/storage/v1/object/${this.env.SUPABASE_BUCKET}/${path}`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${this.env.SUPABASE_SERVICE_KEY}`,
        'Content-Type': contentType,
        'Cache-Control': 'public, max-age=31536000, immutable',
      },
      body: new Uint8Array(bytes),
    });

    if (!res.ok) {
      // Ключ в сообщение не попадает: текст ошибки уходит в лог как есть.
      const text = await res.text().catch(() => '');
      this.logger.error(`Хранилище отказало (${res.status}): ${text.slice(0, 200)}`);
      throw new DomainError(ErrorCode.INTERNAL, 'Не удалось сохранить фотографию');
    }
    return path;
  }

  /** Удаление не критично: если не вышло, картинка просто останется сиротой. */
  async remove(path: string): Promise<void> {
    if (!this.isConfigured) return;
    const base = this.env.SUPABASE_URL.replace(/\/+$/, '');
    try {
      await fetch(`${base}/storage/v1/object/${this.env.SUPABASE_BUCKET}/${path}`, {
        method: 'DELETE',
        headers: { Authorization: `Bearer ${this.env.SUPABASE_SERVICE_KEY}` },
      });
    } catch (e) {
      this.logger.warn(`Не удалось удалить ${path}: ${(e as Error).message}`);
    }
  }
}

/** Подписи форматов в первых байтах файла. */
function looksLikeImage(b: Buffer): boolean {
  if (b.length < 12) return false;
  const jpeg = b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff;
  const png = b.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]));
  const webp = b.subarray(0, 4).toString('ascii') === 'RIFF' && b.subarray(8, 12).toString('ascii') === 'WEBP';
  return jpeg || png || webp;
}
