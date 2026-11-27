import { Inject, Injectable, Logger } from '@nestjs/common';
import { DomainError, ErrorCode } from '@artax/shared';
import { randomBytes } from 'node:crypto';

import { ENV, type AppEnv } from '../common/env';
import type {
  FleetBalance,
  FleetCapability,
  FleetDriverProfile,
  FleetNewCar,
  FleetNewDriver,
  FleetOrder,
  FleetProvider,
  FleetTransactionRecord,
  FleetWorkRule,
  FleetWorkTime,
} from './fleet.types';

/**
 * Настоящий Yandex Fleet API.
 *
 * ВАЖНО (этап 1 ТЗ): пути и поля ниже нужно сверить с официальной документацией
 * и проверить на реальном ключе парка — у Fleet API бывают ограничения по
 * методам и по правам конкретного ключа. Метод probeCapabilities() дергает
 * каждый endpoint и собирает отчёт «что доступно, что нет» — его результат
 * показывается в админке и идёт в отчёт по первому этапу.
 *
 * Ключ, client id и park id берутся только из конфигурации и никогда
 * не попадают в логи и в ответы API.
 */
/**
 * Fleet просит не чаще двух запросов в секунду на один парк. На практике
 * список заказов упирается в лимит и при такой частоте, поэтому держим
 * запас и умеем ждать по просьбе сервера.
 */
const MIN_INTERVAL_MS = 1100;
const MAX_RETRIES = 4;
const RETRY_BASE_MS = 2000;

@Injectable()
export class YandexFleetProvider implements FleetProvider {
  readonly name = 'yandex';
  private readonly logger = new Logger(YandexFleetProvider.name);

  constructor(@Inject(ENV) private readonly env: AppEnv) {}

  /**
   * Формат X-Client-ID зависит от того, что именно выдали парку: где-то это
   * taxi/park/<id парка>, где-то старый CLID из Диспетчерской, где-то
   * отдельно выданный идентификатор клиента. Официального описания различий
   * нет, поэтому не гадаем: перебираем варианты и запоминаем тот, который
   * Fleet принял.
   */
  private resolvedClientId: string | null = null;

  private clientIdCandidates(): Array<{ value: string; label: string }> {
    const out: Array<{ value: string; label: string }> = [];
    if (this.env.FLEET_CLIENT_ID) {
      out.push({ value: this.env.FLEET_CLIENT_ID, label: 'FLEET_CLIENT_ID из конфигурации' });
    }
    if (this.env.FLEET_PARK_ID) {
      out.push({ value: `taxi/park/${this.env.FLEET_PARK_ID}`, label: 'taxi/park/<ID парка>' });
    }
    const clid = this.env.FLEET_CLID;
    if (clid) {
      // Если в переменную уже вписали значение с префиксом — не удваиваем его.
      if (clid.includes('/')) {
        out.push({ value: clid, label: 'CLID как есть' });
      } else {
        out.push({ value: `taxi/clid/${clid}`, label: 'taxi/clid/<CLID>' });
        out.push({ value: clid, label: 'CLID без префикса' });
      }
    }
    return out;
  }

  private get clientId(): string {
    return this.resolvedClientId ?? this.clientIdCandidates()[0]?.value ?? '';
  }

  /**
   * Подбирает рабочий X-Client-ID самым дешёвым запросом — списком профилей
   * с limit 1. Возвращает подошедший вариант или null, если не подошёл ни один
   * (тогда дело в ключе или в правах, а не в формате).
   */
  async detectAuth(): Promise<{ label: string; value: string } | null> {
    const candidates = this.clientIdCandidates();
    if (candidates.length === 0) return null;

    for (const candidate of candidates) {
      this.resolvedClientId = candidate.value;
      try {
        await this.call('/v1/parks/driver-profiles/list', {
          query: { park: { id: this.env.FLEET_PARK_ID } },
          limit: 1,
          offset: 0,
        });
        this.logger.log(`X-Client-ID подошёл: ${candidate.label}`);
        return candidate;
      } catch (e) {
        const status = (e as DomainError).details as { status?: number } | undefined;
        // Не про авторизацию — значит формат верный, а проблема в другом.
        if (status?.status && status.status !== 401 && status.status !== 403) {
          return candidate;
        }
      }
    }

    this.resolvedClientId = null;
    return null;
  }

  private headers(idempotencyToken: string): Record<string, string> {
    return {
      'X-Client-ID': this.clientId,
      'X-API-Key': this.env.FLEET_API_KEY,
      'X-Park-ID': this.env.FLEET_PARK_ID,
      // Обязателен для изменяющих методов; только печатаемые ASCII-символы.
      'X-Idempotency-Token': idempotencyToken,
      'Content-Type': 'application/json',
      Accept: 'application/json',
      'Accept-Language': 'ru',
    };
  }

  /**
   * Fleet требует не меньше полусекунды между обращениями по одному парку,
   * иначе отвечает ошибкой. Поэтому все вызовы идут одной очередью.
   */
  private queue: Promise<unknown> = Promise.resolve();
  private lastCallAt = 0;

  private schedule<T>(fn: () => Promise<T>): Promise<T> {
    const run = this.queue.then(async () => {
      const wait = MIN_INTERVAL_MS - (Date.now() - this.lastCallAt);
      if (wait > 0) await sleep(wait);
      this.lastCallAt = Date.now();
      return fn();
    });
    // Очередь не должна вставать из-за одной упавшей операции.
    this.queue = run.catch(() => undefined);
    return run;
  }

  /** Вырезает секреты из текста перед тем, как он куда-то попадёт. */
  private redact(text: string): string {
    let safe = text;
    for (const secret of [this.env.FLEET_API_KEY, this.env.FLEET_CLIENT_ID, this.env.FLEET_CLID]) {
      if (secret && secret.length >= 8) safe = safe.split(secret).join('«скрыто»');
    }
    return safe;
  }

  private async call<T>(
    path: string,
    body: unknown,
    opts: { method?: 'POST' | 'GET' | 'PUT'; idempotencyToken?: string } = {},
  ): Promise<T> {
    const { method = 'POST', idempotencyToken } = opts;

    // Fleet отвечает 429, когда запросы идут слишком часто. Это не ошибка
    // интеграции, а просьба подождать: повторяем с нарастающей паузой.
    // Ключ идемпотентности при повторе тот же — иначе повтор создания
    // транзакции означал бы второе списание.
    const token = idempotencyToken ?? randomToken();

    for (let attempt = 0; ; attempt++) {
      try {
        return await this.schedule(() => this.callNow<T>(path, body, method, token));
      } catch (e) {
        const status = (e as DomainError)?.details as { status?: number } | undefined;
        if (status?.status !== 429 || attempt >= MAX_RETRIES) throw e;

        const pause = RETRY_BASE_MS * 2 ** attempt;
        this.logger.warn(`Fleet просит подождать (429), пауза ${pause} мс`);
        await sleep(pause);
      }
    }
  }

  private async callNow<T>(
    path: string,
    body: unknown,
    method: 'POST' | 'GET' | 'PUT',
    idempotencyToken?: string,
  ): Promise<T> {
    const url = `${this.env.FLEET_API_BASE_URL}${path}`;
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 20_000);
    try {
      const res = await fetch(url, {
        method,
        headers: this.headers(idempotencyToken ?? randomToken()),
        body: method !== 'GET' && body !== undefined ? JSON.stringify(body) : undefined,
        signal: controller.signal,
      });
      if (!res.ok) {
        const text = await res.text().catch(() => '');
        // В лог — путь и статус, без ключей и без тела с персональными данными.
        this.logger.warn(`Fleet ${method} ${path} → ${res.status}`);
        throw new DomainError(ErrorCode.FLEET_UNAVAILABLE, `Fleet ответил ${res.status}`, {
          path,
          status: res.status,
          // Тело ошибки помогает в диагностике, но перед показом вырезаем
          // из него ключ: иначе он мог бы уехать в отчёт или в скриншот.
          body: this.redact(text).slice(0, 500),
        });
      }
      // Часть изменяющих методов (закрепление машины) отвечает 200 с пустым
      // телом. Это успех, а не обрыв связи — раньше мы падали на разборе
      // и показывали «Платформа не отвечает», хотя Fleet всё сделал.
      const text = await res.text();
      return (text.trim() ? JSON.parse(text) : {}) as T;
    } catch (e) {
      if (e instanceof DomainError) throw e;
      this.logger.warn(`Fleet ${method} ${path} — нет ответа: ${(e as Error).message}`);
      throw new DomainError(ErrorCode.FLEET_UNAVAILABLE, 'Платформа не отвечает', { path });
    } finally {
      clearTimeout(timeout);
    }
  }

  // ── Водители ───────────────────────────────────────────────────────────────

  async listDrivers(params: { updatedSince?: Date } = {}): Promise<FleetDriverProfile[]> {
    const out: FleetDriverProfile[] = [];
    let offset = 0;
    const limit = 1000;

    for (;;) {
      const page = await this.call<RawDriverProfilesPage>('/v1/parks/driver-profiles/list', {
        query: {
          park: {
            id: this.env.FLEET_PARK_ID,
            // Нужны и уволенные: по ним ищутся повторные регистрации в рефералах.
            driver_profile: { work_status: ['working', 'not_working', 'fired'] },
          },
        },
        fields: {
          driver_profile: [
            'id',
            'first_name',
            'last_name',
            'middle_name',
            'phones',
            'driver_license',
            'work_status',
            'hire_date',
            'created_date',
            'fire_date',
            // От условий работы зависит ставка комиссии парка.
            'work_rule_id',
            // Здесь парк хранит кошелёк Idram водителя.
            'comment',
          ],
          account: ['balance', 'id'],
          car: ['id', 'brand', 'model', 'year', 'number'],
        },
        limit,
        offset,
        sort_order: [{ direction: 'asc', field: 'driver_profile.created_date' }],
      });

      for (const item of page.driver_profiles ?? []) {
        const p = item.driver_profile;
        if (!p) continue;
        if (params.updatedSince && p.created_date && new Date(p.created_date) < params.updatedSince) {
          // created_date — не дата изменения; полноценный инкремент добавим,
          // когда проверим, отдаёт ли Fleet updated_at (этап 1).
        }
        out.push(toDriverProfile(item));
      }

      offset += limit;
      if (!page.driver_profiles || page.driver_profiles.length < limit) break;
    }
    return out;
  }

  async findDriverByPhone(phone: string): Promise<FleetDriverProfile | null> {
    const digits = phone.replace(/\D/g, '');
    const page = await this.call<RawDriverProfilesPage>('/v1/parks/driver-profiles/list', {
      query: {
        park: {
          id: this.env.FLEET_PARK_ID,
          driver_profile: { phone: `+${digits}` },
        },
      },
      limit: 10,
      offset: 0,
    });
    // Номер в ответе сверяем сами, а не доверяем фильтру.
    //
    // Это не перестраховка: Fleet молча игнорирует фильтр, который не понял,
    // и отдаёт просто первых водителей парка. Раньше мы брали первого из
    // ответа — и человек с номером, которого в парке нет, привязывался
    // к чужому профилю: видел чужой баланс и мог заказать выплату.
    const digitsOnly = (value: string) => value.replace(/\D/g, '');
    for (const item of page.driver_profiles ?? []) {
      const profile = toDriverProfile(item);
      if (digitsOnly(profile.phone) === digits) return profile;
    }
    return null;
  }

  // ── Условия работы ─────────────────────────────────────────────────────────

  /**
   * Справочник условий работы парка. Fleet отдаёт только id, название и флаг
   * включённости — ставки комиссии в ответе нет, она зашита в название
   * («2%», «Штатный 3,5»). Процент задаёт владелец парка в админке.
   */
  async listWorkRules(): Promise<FleetWorkRule[]> {
    const page = await this.call<RawWorkRulesPage>(
      `/v1/parks/driver-work-rules?park_id=${encodeURIComponent(this.env.FLEET_PARK_ID)}`,
      undefined,
      { method: 'GET' },
    );

    return (page.rules ?? []).map((r) => ({
      fleetWorkRuleId: r.id,
      name: r.name ?? r.id,
      isEnabled: r.is_enabled !== false,
    }));
  }

  // ── Балансы ────────────────────────────────────────────────────────────────

  async getBalances(fleetDriverIds: string[]): Promise<FleetBalance[]> {
    if (fleetDriverIds.length === 0) return [];
    const fetchedAt = new Date();
    const out: FleetBalance[] = [];

    // Fleet отдаёт баланс в составе профиля (accounts[].balance).
    for (const chunk of chunked(fleetDriverIds, 500)) {
      const page = await this.call<RawDriverProfilesPage>('/v1/parks/driver-profiles/list', {
        query: { park: { id: this.env.FLEET_PARK_ID, driver_profile: { id: chunk } } },
        fields: { driver_profile: ['id'], account: ['balance'] },
        limit: chunk.length,
        offset: 0,
      });
      for (const item of page.driver_profiles ?? []) {
        const id = item.driver_profile?.id;
        if (!id) continue;
        out.push({ fleetDriverId: id, balance: toDram(item.accounts?.[0]?.balance), fetchedAt });
      }
    }
    return out;
  }

  // ── Заказы ─────────────────────────────────────────────────────────────────

  async listOrders(params: { from: Date; to: Date; fleetDriverId?: string }): Promise<FleetOrder[]> {
    const out: FleetOrder[] = [];
    let cursor: string | undefined;

    for (;;) {
      const page = await this.call<RawOrdersPage>('/v1/parks/orders/list', {
        query: {
          park: {
            id: this.env.FLEET_PARK_ID,
            order: {
              // Нас интересуют завершённые поездки — фильтруем по времени окончания.
              ended_at: { from: params.from.toISOString(), to: params.to.toISOString() },
            },
            ...(params.fleetDriverId
              ? { driver_profile: { id: [params.fleetDriverId] } }
              : {}),
          },
        },
        limit: 500,
        ...(cursor ? { cursor } : {}),
      });

      for (const o of page.orders ?? []) out.push(toOrder(o));

      if (!page.cursor || !page.orders || page.orders.length === 0) break;
      cursor = page.cursor;
    }
    return out;
  }

  // ── Время на линии ─────────────────────────────────────────────────────────

  async listWorkTime(_params: { from: Date; to: Date }): Promise<FleetWorkTime[]> {
    // Отдаётся ли время на линии по API — проверяется на этапе 1.
    // Пока метод честно сообщает, что данных нет: приложение считает смены
    // по заказам, а точные часы оператор может загрузить отчётом в админке.
    throw new DomainError(
      ErrorCode.FLEET_UNAVAILABLE,
      'Время на линии через API не подтверждено — проверьте доступность метода (этап 1)',
    );
  }

  // ── Транзакции ─────────────────────────────────────────────────────────────

  /**
   * Транзакции Fleet отдаёт только по конкретному водителю: без
   * query.park.driver_profile метод отвечает 400. Поэтому сверка идёт
   * по одному водителю за раз, а не общим списком по парку.
   */
  async listTransactions(params: {
    from: Date;
    to: Date;
    fleetDriverId?: string;
  }): Promise<FleetTransactionRecord[]> {
    if (!params.fleetDriverId) {
      throw new DomainError(
        ErrorCode.VALIDATION_FAILED,
        'Fleet отдаёт транзакции только по конкретному водителю',
      );
    }

    const page = await this.call<RawTransactionsPage>('/v2/parks/driver-profiles/transactions/list', {
      query: {
        park: {
          id: this.env.FLEET_PARK_ID,
          driver_profile: { id: params.fleetDriverId },
          transaction: {
            event_at: { from: params.from.toISOString(), to: params.to.toISOString() },
          },
        },
      },
      limit: 500,
    });

    return (page.transactions ?? []).map((t) => ({
      fleetTxId: t.id,
      fleetDriverId: t.driver_profile_id,
      amount: toDram(t.amount),
      category: t.category_id ?? null,
      happenedAt: new Date(t.event_at),
      raw: t,
    }));
  }

  // ── Списание и начисление ──────────────────────────────────────────────────

  async chargeDriver(params: {
    fleetDriverId: string;
    amount: number;
    externalRef: string;
    description: string;
  }): Promise<{ fleetTxId: string }> {
    return this.createTransaction({ ...params, amount: -Math.abs(params.amount) });
  }

  async creditDriver(params: {
    fleetDriverId: string;
    amount: number;
    externalRef: string;
    description: string;
  }): Promise<{ fleetTxId: string }> {
    return this.createTransaction({ ...params, amount: Math.abs(params.amount) });
  }

  /**
   * Одна выплата никогда не должна списаться дважды (раздел 4 ТЗ).
   * Поэтому externalRef (id нашей заявки) передаётся во Fleet как ключ
   * идемпотентности, и перед созданием мы проверяем, нет ли уже транзакции
   * с таким ключом.
   */
  /**
   * Машина в парке: POST /v2/parks/vehicles/car. Позывной — госномер:
   * поле обязательное, а у парка своей нумерации позывных нет.
   */
  async createCar(params: FleetNewCar & { idempotencyKey: string }): Promise<{ fleetCarId: string }> {
    const res = await this.call<{ vehicle_id?: string }>(
      '/v2/parks/vehicles/car',
      {
        vehicle_specifications: {
          brand: params.brand,
          model: params.model,
          year: params.year,
          color: params.color,
          transmission: params.transmission ?? 'automatic',
          ...(params.vin ? { vin: params.vin } : {}),
        },
        vehicle_licenses: {
          licence_plate_number: params.plate,
          ...(params.registrationCertificate ? { registration_certificate: params.registrationCertificate } : {}),
        },
        park_profile: {
          callsign: params.plate,
          status: 'working',
          fuel_type: params.fuelType ?? 'petrol',
        },
      },
      { idempotencyToken: toIdempotencyToken(`car:${params.idempotencyKey}`) },
    );
    if (!res.vehicle_id) throw new DomainError(ErrorCode.FLEET_UNAVAILABLE, 'Fleet не вернул ID машины');
    return { fleetCarId: res.vehicle_id };
  }

  /** Машина парка с этим госномером, если она уже есть во Fleet: POST /v1/parks/cars/list. */
  async findCarByPlate(plate: string): Promise<string | null> {
    const wanted = plate.replace(/[\s-]/g, '').toUpperCase();
    const res = await this.call<{ cars?: Array<{ id: string; number?: string }> }>('/v1/parks/cars/list', {
      limit: 20,
      offset: 0,
      query: { park: { id: this.env.FLEET_PARK_ID }, text: wanted },
      fields: { car: ['id', 'number'] },
    });
    // Поиск по тексту нечёткий — берём только точное совпадение номера.
    const match = (res.cars ?? []).find((c) => (c.number ?? '').replace(/[\s-]/g, '').toUpperCase() === wanted);
    return match?.id ?? null;
  }

  /** Закрепить машину за водителем: PUT /v1/parks/driver-profiles/car-bindings. */
  async bindCar(params: { fleetDriverId: string; fleetCarId: string }): Promise<void> {
    const q = new URLSearchParams({
      park_id: this.env.FLEET_PARK_ID,
      driver_profile_id: params.fleetDriverId,
      car_id: params.fleetCarId,
    });
    await this.call(`/v1/parks/driver-profiles/car-bindings?${q.toString()}`, undefined, { method: 'PUT' });
  }

  /** Профиль водителя: POST /v2/parks/contractors/driver-profile. */
  async createDriver(params: FleetNewDriver & { idempotencyKey: string }): Promise<{ fleetDriverId: string }> {
    const res = await this.call<{ contractor_profile_id?: string }>(
      '/v2/parks/contractors/driver-profile',
      {
        order_provider: { platform: true, partner: true },
        person: {
          full_name: {
            first_name: params.firstName,
            last_name: params.lastName,
            ...(params.middleName ? { middle_name: params.middleName } : {}),
          },
          contact_info: { phone: params.phone },
          driver_license: {
            number: params.license.number,
            country: params.license.country,
            issue_date: params.license.issuedAt,
            expiry_date: params.license.expiresAt,
          },
        },
        profile: { hire_date: params.hireDate },
        account: {
          balance_limit: String(params.balanceLimit),
          block_orders_on_balance_below_limit: params.blockOrdersBelowLimit,
          work_rule_id: params.workRuleId,
        },
        ...(params.fleetCarId ? { car_id: params.fleetCarId } : {}),
      },
      { idempotencyToken: toIdempotencyToken(`driver:${params.idempotencyKey}`) },
    );
    if (!res.contractor_profile_id) {
      throw new DomainError(ErrorCode.FLEET_UNAVAILABLE, 'Fleet не вернул ID водителя');
    }
    return { fleetDriverId: res.contractor_profile_id };
  }

  private async createTransaction(params: {
    fleetDriverId: string;
    amount: number;
    externalRef: string;
    description: string;
  }): Promise<{ fleetTxId: string }> {
    // Идемпотентность у Fleet живёт в заголовке, а не в теле: повторный вызов
    // с тем же X-Idempotency-Token не создаёт вторую транзакцию.
    // Наш externalRef (id заявки или бонуса) и служит этим ключом.
    const res = await this.call<RawTransactionCreated>(
      '/v2/parks/driver-profiles/transactions',
      {
        park_id: this.env.FLEET_PARK_ID,
        driver_profile_id: params.fleetDriverId,
        amount: String(params.amount),
        category_id: 'partner_service_manual',
        description: params.description,
      },
      { idempotencyToken: toIdempotencyToken(params.externalRef) },
    );
    if (res.id) return { fleetTxId: res.id };

    // Fleet ответил 2xx — транзакция создана, но номер в ответе на создание
    // он не отдаёт (проверено на живом списании в ноябре 2026). Ошибкой это
    // считать нельзя: деньги уже списаны, и «неудача» заставила бы списать
    // снова. Ищем номер в списке транзакций водителя по нашему описанию.
    const found = await this.findTransactionId(params).catch(() => null);
    if (found) return { fleetTxId: found };

    // Не нашли (список ещё не обновился) — ключ идемпотентности уникален
    // для каждой заявки и годится как номер: повтор с ним же не спишет дважды.
    this.logger.warn(`Fleet не вернул номер транзакции ${params.externalRef}, записан ключ идемпотентности`);
    return { fleetTxId: `idem:${toIdempotencyToken(params.externalRef)}` };
  }

  /** Номер только что созданной транзакции — по описанию, за последние минуты. */
  private async findTransactionId(params: {
    fleetDriverId: string;
    amount: number;
    description: string;
  }): Promise<string | null> {
    const txs = await this.listTransactions({
      fleetDriverId: params.fleetDriverId,
      from: new Date(Date.now() - 10 * 60_000),
      to: new Date(Date.now() + 60_000),
    });
    const match = txs.find(
      (t) => (t.raw as { description?: string }).description === params.description && t.amount === params.amount,
    );
    return match?.fleetTxId ?? null;
  }

  // ── Проверка возможностей (этап 1 ТЗ) ──────────────────────────────────────

  async probeCapabilities(): Promise<FleetCapability[]> {
    const now = new Date();
    const dayAgo = new Date(now.getTime() - 24 * 3600_000);

    // Сначала разбираемся с авторизацией: без неё все остальные проверки
    // покажут одинаковый 401, и причина останется непонятной.
    const auth = await this.detectAuth();
    const authRow: FleetCapability = auth
      ? {
          method: 'Авторизация',
          purpose: 'Формат X-Client-ID',
          requirement: 'required',
          available: true,
          note: `Подошёл вариант: ${auth.label}`,
        }
      : {
          method: 'Авторизация',
          purpose: 'Формат X-Client-ID',
          requirement: 'required',
          available: false,
          note:
            'Ни один вариант не принят. Обычно дело в ключе или в правах, ' +
            'а не в формате: проверьте FLEET_API_KEY и доступ парка к API.',
        };

    const checks: Array<{
      method: string;
      purpose: string;
      requirement: 'required' | 'optional';
      run: () => Promise<unknown>;
    }> = [
      {
        method: 'listDrivers',
        purpose: 'Вход, проверка рефералов, стаж',
        requirement: 'required',
        run: () => this.call('/v1/parks/driver-profiles/list', {
          query: { park: { id: this.env.FLEET_PARK_ID } },
          limit: 1,
          offset: 0,
        }),
      },
      {
        method: 'getBalances',
        purpose: 'Доступно к выводу',
        requirement: 'required',
        run: () => this.call('/v1/parks/driver-profiles/list', {
          query: { park: { id: this.env.FLEET_PARK_ID } },
          fields: { driver_profile: ['id'], account: ['balance'] },
          limit: 1,
          offset: 0,
        }),
      },
      {
        method: 'listOrders',
        purpose: 'Рейтинг, рефералы, шкала аренды',
        requirement: 'required',
        run: () => this.call('/v1/parks/orders/list', {
          query: {
            park: {
              id: this.env.FLEET_PARK_ID,
              order: { ended_at: { from: dayAgo.toISOString(), to: now.toISOString() } },
            },
          },
          limit: 1,
        }),
      },
      {
        method: 'listTransactions',
        purpose: 'Сверка выплат, аренды и бонусов',
        requirement: 'optional',
        run: async () => {
          // Метод требует конкретного водителя, поэтому сначала берём любого.
          const sample = await this.call<RawDriverProfilesPage>('/v1/parks/driver-profiles/list', {
            query: { park: { id: this.env.FLEET_PARK_ID } },
            fields: { driver_profile: ['id'] },
            limit: 1,
            offset: 0,
          });
          const driverId = sample.driver_profiles?.[0]?.driver_profile?.id;
          if (!driverId) throw new Error('В парке нет водителей для проверки');

          return this.call('/v2/parks/driver-profiles/transactions/list', {
            query: {
              park: {
                id: this.env.FLEET_PARK_ID,
                driver_profile: { id: driverId },
                transaction: { event_at: { from: dayAgo.toISOString(), to: now.toISOString() } },
              },
            },
            limit: 1,
          });
        },
      },
    ];

    const results: FleetCapability[] = [authRow];
    for (const c of checks) {
      try {
        await c.run();
        results.push({ method: c.method, purpose: c.purpose, requirement: c.requirement, available: true });
      } catch (e) {
        results.push({
          method: c.method,
          purpose: c.purpose,
          requirement: c.requirement,
          available: false,
          note: e instanceof DomainError ? JSON.stringify(e.details ?? e.message) : (e as Error).message,
        });
      }
    }

    // Списание и начисление не проверяем автоматически: это движение денег.
    // Их проверяет оператор одной тестовой транзакцией на 1 ֏ по инструкции
    // из docs/fleet-api-check.md.
    results.push({
      method: 'chargeDriver / creditDriver',
      purpose: 'Выплаты, аренда, бонусы',
      requirement: 'required',
      available: 'unknown',
      note: 'Проверяется вручную одной тестовой транзакцией — см. docs/fleet-api-check.md',
    });
    results.push({
      method: 'listWorkTime',
      purpose: 'Кабинет владельца машины, лиги рейтинга',
      requirement: 'optional',
      available: 'unknown',
      note: 'Метод не подтверждён документацией — нужен ответ Яндекса или отчёт файлом',
    });
    results.push({
      method: 'createDriver / createCar',
      purpose: 'Подключение новичка из анкеты, смена машины',
      requirement: 'optional',
      available: 'unknown',
      note: 'Проверяется первым подключением из админки. Если Fleet откажет — оператор заводит водителя в кабинете Fleet и вставляет его ID',
    });

    return results;
  }
}

// ── Приведение ответов Fleet к нашим типам ───────────────────────────────────

interface RawDriverProfilesPage {
  driver_profiles?: RawDriverProfileItem[];
  total?: number;
}

interface RawWorkRulesPage {
  rules?: Array<{ id: string; name?: string; is_enabled?: boolean }>;
}

interface RawDriverProfileItem {
  driver_profile?: {
    id?: string;
    first_name?: string;
    last_name?: string;
    middle_name?: string;
    phones?: string[];
    driver_license?: { number?: string };
    work_status?: string;
    /** Дата приёма в парк — по ней считается стаж. */
    hire_date?: string;
    created_date?: string;
    fire_date?: string;
    work_rule_id?: string;
    /** Сюда парк записывает кошелёк Idram водителя. */
    comment?: string;
  };
  accounts?: Array<{ id?: string; balance?: string | number }>;
  car?: { id?: string; brand?: string; model?: string; year?: number; number?: string };
}

/** У курьеров вместо госномера идентификатор вида COURIER… */
const COURIER_PREFIX = 'COURIER';

/**
 * Кошелёк Idram из комментария к профилю.
 *
 * Берём только то, что целиком состоит из девяти цифр: именно так выглядят
 * все 104 заполненных комментария в парке. Если там заметка оператора,
 * телефон или что-то ещё — считаем, что реквизитов нет. Ошибиться в номере
 * кошелька дороже, чем не найти его: деньги уйдут чужому человеку.
 */
function parseIdram(comment: string | null | undefined): string | null {
  const value = (comment ?? '').trim();
  return /^\d{9}$/.test(value) ? value : null;
}

function toDriverProfile(item: RawDriverProfileItem): FleetDriverProfile {
  const p = item.driver_profile ?? {};
  const plate = item.car?.number ?? null;

  return {
    fleetDriverId: p.id ?? '',
    firstName: p.first_name ?? '',
    lastName: p.last_name ?? '',
    middleName: p.middle_name ?? null,
    phone: (p.phones?.[0] ?? '').replace(/\D/g, ''),
    licenseNumber: p.driver_license?.number ?? null,
    isActive: p.work_status === 'working',
    // hire_date — настоящая дата приёма; created_date лишь запасной вариант.
    hiredAt: p.hire_date
      ? new Date(p.hire_date)
      : p.created_date
        ? new Date(p.created_date)
        : null,
    firedAt: p.fire_date ? new Date(p.fire_date) : null,
    workRuleId: p.work_rule_id ?? null,
    isCourier: Boolean(plate?.startsWith(COURIER_PREFIX)),
    idramAccount: parseIdram(p.comment),
    car: item.car
      ? {
          fleetCarId: item.car.id ?? null,
          brand: item.car.brand ?? null,
          model: item.car.model ?? null,
          year: item.car.year ?? null,
          plate,
        }
      : null,
  };
}

interface RawOrdersPage {
  orders?: RawOrder[];
  cursor?: string;
}

/**
 * Реальная форма заказа в ответе Fleet (проверено на боевом парке):
 * водитель и машина приходят вложенными объектами, а не плоскими id.
 * Комиссии парка и оценки пассажира в этом ответе нет вовсе.
 */
interface RawOrder {
  id: string;
  short_id?: number;
  status?: string;
  ended_at?: string;
  booked_at?: string;
  created_at?: string;
  price?: string | number;
  category?: string;
  payment_method?: string;
  cancellation_description?: string;
  driver_profile?: { id?: string; name?: string };
  car?: { id?: string; callsign?: string; brand_model?: string };
}

function toOrder(o: RawOrder): FleetOrder {
  const status = o.status ?? 'unknown';
  const isCancelled = status !== 'complete';
  return {
    fleetOrderId: o.id,
    fleetDriverId: o.driver_profile?.id ?? '',
    fleetCarId: o.car?.id ?? null,
    status,
    // ended_at есть и у отменённых заказов, поэтому завершённым считаем
    // только заказ со статусом complete.
    completedAt: !isCancelled && o.ended_at ? new Date(o.ended_at) : null,
    price: toDram(o.price),
    // Fleet не отдаёт комиссию парка в списке заказов. Её считает сам парк
    // по своей ставке — см. настройку referral.park_commission_bp.
    parkCommission: 0,
    isFixedCommission: false,
    tariff: o.category ?? null,
    // Оценки пассажира в этом ответе тоже нет.
    rating: null,
    hasComplaint: false,
    isCancelled,
    raw: o,
  };
}

interface RawTransactionsPage {
  transactions?: Array<{
    id: string;
    driver_profile_id: string;
    amount: string | number;
    category_id?: string;
    event_at: string;
  }>;
}

interface RawTransactionCreated {
  id?: string;
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/** Ключ идемпотентности для чтений, где свой ключ не нужен. */
function randomToken(): string {
  return randomBytes(16).toString('hex');
}

/**
 * X-Idempotency-Token допускает только печатаемые ASCII-символы, а наши
 * ссылки вида «rent:<cuid>» этому и так соответствуют. Подстраховываемся
 * на случай будущих префиксов с кириллицей и обрезаем длину.
 */
function toIdempotencyToken(externalRef: string): string {
  const ascii = externalRef.replace(/[^\x21-\x7E]/g, '-');
  return ascii.slice(0, 64);
}

/** Fleet отдаёт суммы строками с точкой. Драм — целое, остаток отбрасываем. */
function toDram(value: string | number | undefined | null): number {
  if (value === undefined || value === null) return 0;
  const n = typeof value === 'number' ? value : Number.parseFloat(value);
  return Number.isFinite(n) ? Math.trunc(n) : 0;
}

function* chunked<T>(items: T[], size: number): Generator<T[]> {
  for (let i = 0; i < items.length; i += size) yield items.slice(i, i + size);
}
