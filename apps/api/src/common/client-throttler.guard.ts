import { Injectable } from '@nestjs/common';
import { ThrottlerGuard } from '@nestjs/throttler';

/**
 * Ограничение частоты — по адресу каждого клиента, а не по адресу прокси.
 *
 * На Render все запросы приходят через их балансировщик, и стандартный
 * счётчик видел один адрес на всех: лимит делился между всеми водителями
 * сразу, и в час пик отказ получил бы тот, кто ничего не перебирал.
 * Настоящий адрес лежит первым в X-Forwarded-For.
 *
 * Этот заголовок клиент может подделать, поэтому на нём держится только
 * мягкий слой защиты. Жёсткие ограничения — на номер телефона и на код
 * входа — считаются в сервисах и от адреса не зависят.
 */
@Injectable()
export class ClientThrottlerGuard extends ThrottlerGuard {
  protected override async getTracker(req: Record<string, unknown>): Promise<string> {
    const headers = (req.headers ?? {}) as Record<string, string | string[] | undefined>;
    const forwarded = headers['x-forwarded-for'];
    const first = (Array.isArray(forwarded) ? forwarded[0] : forwarded)?.split(',')[0]?.trim();
    return first || (req.ip as string | undefined) || 'unknown';
  }
}
