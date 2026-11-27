import { Inject, Injectable, Logger } from '@nestjs/common';
import { createHash } from 'node:crypto';

import { ENV, type AppEnv } from '../common/env';
import { PrismaService } from '../common/prisma.service';

/** Что ответил Idram. Третьего не дано: либо номер операции, либо код ошибки. */
export type IdramResult =
  | { ok: true; transId: string; test: boolean }
  | { ok: false; code: IdramErrorCode; message: string }
  /**
   * Ответа не было: оборвалась связь или истекло время. Отдельно от отказа,
   * потому что перевод мог пройти. Повторять нельзя.
   */
  | { ok: 'unknown'; message: string };

export type IdramErrorCode =
  | 'INTERNAL_ERROR'
  | 'INVALID_PARAMETER'
  | 'ACCESS_DENIED'
  | 'INVALID_SOURCE'
  | 'BALANCE'
  | 'DEST_ACCOUNT'
  | 'UNKNOWN_ERROR';

const ERROR_MESSAGES: Record<IdramErrorCode, string> = {
  INTERNAL_ERROR: 'Внутренняя ошибка Idram',
  INVALID_PARAMETER: 'Idram не принял параметры перевода',
  ACCESS_DENIED: 'Idram отклонил доступ — проверьте ключ и кошелёк парка',
  INVALID_SOURCE: 'Idram не принял номер запроса',
  BALANCE: 'На кошельке парка не хватает средств',
  DEST_ACCOUNT: 'Кошелёк водителя не существует или недоступен',
  UNKNOWN_ERROR: 'Idram вернул неизвестный ответ',
};

/** Ответа ждём не дольше: дальше считаем, что судьба перевода неизвестна. */
const TIMEOUT_MS = 30_000;

/**
 * Прямые переводы Idram: кошелёк парка → кошелёк водителя.
 *
 * Главное правило этого файла: **повторных запросов не бывает**. Idram
 * не отдаёт статус операции, а номер запроса обязан строго расти — значит
 * повтор это заведомо другой перевод. Если первый дошёл, а ответ потерялся,
 * повтор отправит деньги дважды, и вернуть их будет нечем. Поэтому при
 * обрыве связи мы честно отвечаем «неизвестно» и оставляем решение человеку.
 */
@Injectable()
export class IdramProvider {
  private readonly logger = new Logger(IdramProvider.name);

  constructor(
    @Inject(ENV) private readonly env: AppEnv,
    private readonly prisma: PrismaService,
  ) {}

  get isConfigured(): boolean {
    return Boolean(this.env.IDRAM_SOURCE_ACCOUNT && this.env.IDRAM_SECRET_KEY);
  }

  async transfer(params: {
    /** IdramID или телефон получателя. */
    destAccount: string;
    /** Сумма в целых драмах. */
    amount: number;
    /** Наш номер заявки: по нему оператор найдёт перевод в кабинете Idram. */
    sourceNo: string;
    memo: string;
    testMode: boolean;
  }): Promise<IdramResult> {
    if (!this.isConfigured) {
      return { ok: false, code: 'ACCESS_DENIED', message: 'Idram не настроен' };
    }

    const amount = params.amount.toFixed(2);
    const request = await this.nextRequestNumber();

    const body = new URLSearchParams({
      EDP_SOURCE_ACCOUNT: this.env.IDRAM_SOURCE_ACCOUNT,
      EDP_DEST_ACCOUNT: params.destAccount,
      EDP_AMOUNT: amount,
      EDP_SOURCE_NO: params.sourceNo,
      EDP_REQUEST: request,
      EDP_MEMO: params.memo.slice(0, 255),
      EDP_SOURCE_DATE: formatDate(new Date()),
      EDP_CHECKSUM: this.checksum({
        sourceAccount: this.env.IDRAM_SOURCE_ACCOUNT,
        amount,
        destAccount: params.destAccount,
        sourceNo: params.sourceNo,
        request,
      }),
    });
    if (params.testMode) body.set('EDP_TEST', '1');

    let text: string;
    try {
      const res = await fetch(this.env.IDRAM_API_BASE_URL, {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body,
        signal: AbortSignal.timeout(TIMEOUT_MS),
      });
      text = (await res.text()).trim();
      // Ответ не от Idram, а от шлюза или балансировщика (502, 504): что
      // стало с переводом, неизвестно. Считать это отказом нельзя —
      // оператор решил бы, что денег не ушло, и нажал бы ещё раз.
      if (!res.ok) {
        this.logger.error(`Idram ответил HTTP ${res.status} по заявке ${params.sourceNo}`);
        return { ok: 'unknown', message: `HTTP ${res.status}` };
      }
    } catch (e) {
      // Сюда попадают обрыв связи и таймаут. Перевод мог пройти.
      this.logger.error(`Idram не ответил по заявке ${params.sourceNo}: ${(e as Error).message}`);
      return { ok: 'unknown', message: (e as Error).message };
    }

    const transId = /EDP_TRANS_ID=(\S+)/.exec(text)?.[1];
    if (transId) {
      return { ok: true, transId, test: params.testMode };
    }

    const raw = /EDP_ERROR=(\S+)/.exec(text)?.[1] ?? '';
    const code: IdramErrorCode = (raw in ERROR_MESSAGES ? raw : 'UNKNOWN_ERROR') as IdramErrorCode;
    // Тело ответа в лог целиком: кодов немного, но ответ может оказаться
    // и не по документации — тогда это единственная ниточка.
    this.logger.warn(`Idram отказал по заявке ${params.sourceNo}: ${text.slice(0, 200)}`);
    return { ok: false, code, message: ERROR_MESSAGES[code] };
  }

  /**
   * Номер запроса. Обязан строго расти — это защита Idram от повторов.
   *
   * Последовательность в базе, а не метка времени и не счётчик в памяти:
   * два перевода в одну миллисекунду дали бы одинаковое число, перевод
   * часов назад — убывающее, а счётчик в памяти обнулился бы при
   * перезапуске. Последовательность выдаёт значение атомарно и переживает
   * и перезапуск, и несколько процессов сразу.
   */
  private async nextRequestNumber(): Promise<string> {
    const rows = await this.prisma.$queryRawUnsafe<Array<{ value: bigint }>>(
      `select nextval('idram_request_seq') as value`,
    );
    const value = rows[0]?.value;
    if (value === undefined) {
      throw new Error('Не удалось получить номер запроса Idram');
    }
    return String(value);
  }

  /** Порядок полей задан документацией Idram и менять его нельзя. */
  private checksum(p: {
    sourceAccount: string;
    amount: string;
    destAccount: string;
    sourceNo: string;
    request: string;
  }): string {
    const parts = [
      p.sourceAccount,
      p.amount,
      this.env.IDRAM_SECRET_KEY,
      p.destAccount,
      p.sourceNo,
      p.request,
    ];
    return createHash('md5').update(parts.join(':')).digest('hex');
  }
}

function formatDate(d: Date): string {
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${pad(d.getDate())}/${pad(d.getMonth() + 1)}/${d.getFullYear()}`;
}
