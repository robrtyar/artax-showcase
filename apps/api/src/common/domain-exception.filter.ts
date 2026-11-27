import {
  ArgumentsHost,
  Catch,
  ExceptionFilter,
  HttpException,
  HttpStatus,
  Logger,
} from '@nestjs/common';
import { DomainError, ErrorCode, type ApiError } from '@artax/shared';
import type { Response } from 'express';

/** Какой HTTP-код отдавать на доменную ошибку. */
const STATUS_BY_CODE: Partial<Record<ErrorCode, number>> = {
  [ErrorCode.TELEGRAM_SIGNATURE_INVALID]: HttpStatus.UNAUTHORIZED,
  [ErrorCode.SESSION_EXPIRED]: HttpStatus.UNAUTHORIZED,
  [ErrorCode.FORBIDDEN]: HttpStatus.FORBIDDEN,
  [ErrorCode.NOT_FOUND]: HttpStatus.NOT_FOUND,
  [ErrorCode.DRIVER_NOT_FOUND_IN_FLEET]: HttpStatus.NOT_FOUND,
  [ErrorCode.CONFLICT]: HttpStatus.CONFLICT,
  [ErrorCode.PAYOUT_ACTIVE_REQUEST_EXISTS]: HttpStatus.CONFLICT,
  [ErrorCode.TELEGRAM_ALREADY_LINKED]: HttpStatus.CONFLICT,
  [ErrorCode.DRIVER_ALREADY_LINKED]: HttpStatus.CONFLICT,
  [ErrorCode.RATE_LIMITED]: HttpStatus.TOO_MANY_REQUESTS,
  [ErrorCode.LOGIN_CODE_INVALID]: HttpStatus.BAD_REQUEST,
  [ErrorCode.WEB_LOGIN_REQUIRED]: HttpStatus.UNAUTHORIZED,
  [ErrorCode.FLEET_UNAVAILABLE]: HttpStatus.SERVICE_UNAVAILABLE,
  [ErrorCode.INTERNAL]: HttpStatus.INTERNAL_SERVER_ERROR,
};

/**
 * Единый формат ошибки для обоих фронтов: { code, message, details }.
 * Код машинный — клиент берёт по нему перевод, поэтому текст можно менять
 * без релиза приложения.
 */
@Catch()
export class DomainExceptionFilter implements ExceptionFilter {
  private readonly logger = new Logger('Http');

  catch(exception: unknown, host: ArgumentsHost): void {
    const res = host.switchToHttp().getResponse<Response>();

    if (exception instanceof DomainError) {
      const status = STATUS_BY_CODE[exception.code] ?? HttpStatus.BAD_REQUEST;
      const body: ApiError = {
        code: exception.code,
        message: exception.message,
        details: exception.details,
      };
      res.status(status).json(body);
      return;
    }

    if (exception instanceof HttpException) {
      const payload = exception.getResponse();
      const body: ApiError =
        typeof payload === 'object' && payload !== null && 'code' in payload
          ? (payload as ApiError)
          : {
              code: ErrorCode.VALIDATION_FAILED,
              message: typeof payload === 'string' ? payload : exception.message,
            };
      res.status(exception.getStatus()).json(body);
      return;
    }

    // Непредвиденное: подробности — в лог, наружу только общий код.
    this.logger.error(exception instanceof Error ? exception.stack : String(exception));
    res.status(HttpStatus.INTERNAL_SERVER_ERROR).json({
      code: ErrorCode.INTERNAL,
      message: 'Внутренняя ошибка',
    } satisfies ApiError);
  }
}
