import { ArgumentMetadata, BadRequestException, PipeTransform } from '@nestjs/common';
import { ErrorCode } from '@artax/shared';
import type { ZodSchema } from 'zod';

/**
 * Проверка входных данных схемой из @artax/shared.
 * Клиенту не верим ни в чём: суммы, лимиты и права всё равно пересчитываются
 * в сервисах, а pipe отсекает заведомо кривой вход.
 */
export class ZodValidationPipe<T> implements PipeTransform {
  constructor(private readonly schema: ZodSchema<T>) {}

  transform(value: unknown, _metadata: ArgumentMetadata): T {
    const result = this.schema.safeParse(value);
    if (!result.success) {
      throw new BadRequestException({
        code: ErrorCode.VALIDATION_FAILED,
        message: 'Проверьте заполненные поля',
        details: result.error.issues.map((i) => ({
          path: i.path.join('.'),
          message: i.message,
        })),
      });
    }
    return result.data;
  }
}

export const zodBody = <T>(schema: ZodSchema<T>) => new ZodValidationPipe(schema);
