import { Injectable, Logger } from '@nestjs/common';
import { DomainError, ErrorCode } from '@artax/shared';
import { Prisma } from '@prisma/client';
import { createHash } from 'node:crypto';

import { PrismaService } from './prisma.service';

/**
 * «Одна и та же операция с деньгами не выполняется дважды» (раздел 11 ТЗ).
 *
 * Как это устроено в проекте:
 *  • у заявок на выплату и платежей по аренде есть собственный уникальный
 *    idempotencyKey — повтор просто упирается в уникальный индекс;
 *  • действия оператора («Выплачено», отмена бонуса) идут через этот сервис:
 *    первый вызов выполняется и запоминает ответ, повторный отдаёт тот же ответ,
 *    ничего не выполняя.
 */
@Injectable()
export class IdempotencyService {
  private readonly logger = new Logger(IdempotencyService.name);

  constructor(private readonly prisma: PrismaService) {}

  async run<T>(params: {
    scope: string;
    key: string;
    request: unknown;
    handler: () => Promise<T>;
  }): Promise<T> {
    const { scope, key, request, handler } = params;
    const requestHash = hashOf(request);

    const existing = await this.prisma.idempotencyRecord.findUnique({ where: { key } });
    if (existing) {
      if (existing.scope !== scope || existing.requestHash !== requestHash) {
        throw new DomainError(
          ErrorCode.CONFLICT,
          'Этот ключ идемпотентности уже использован с другими данными',
        );
      }
      this.logger.debug(`Повтор по ключу ${key}: отдаём сохранённый результат`);
      return existing.responseJson as T;
    }

    try {
      await this.prisma.idempotencyRecord.create({ data: { key, scope, requestHash } });
    } catch (e) {
      if (e instanceof Prisma.PrismaClientKnownRequestError && e.code === 'P2002') {
        // Параллельный повтор того же действия: операция уже идёт.
        throw new DomainError(ErrorCode.CONFLICT, 'Операция уже выполняется');
      }
      throw e;
    }

    try {
      const result = await handler();
      await this.prisma.idempotencyRecord.update({
        where: { key },
        data: { responseJson: (result ?? null) as Prisma.InputJsonValue },
      });
      return result;
    } catch (e) {
      // Не состоявшаяся операция не должна блокировать повтор.
      await this.prisma.idempotencyRecord.delete({ where: { key } }).catch(() => undefined);
      throw e;
    }
  }
}

function hashOf(value: unknown): string {
  return createHash('sha256').update(JSON.stringify(value ?? null)).digest('hex');
}
