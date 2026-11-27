import type { ApiError, SettingDefinition } from '@artax/shared';

const API_URL = import.meta.env.VITE_API_URL ?? '';
// Хостинг подставляет адрес API без схемы — дописываем, иначе запрос уйдёт
// по относительному пути на сам фронт и вернётся index.html вместо данных.
const BASE = (API_URL && !/^https?:\/\//.test(API_URL) ? `https://${API_URL}` : API_URL) + '/api';
const TOKEN_KEY = 'artax.admin.token';
const NAME_KEY = 'artax.admin.name';

export class ApiFailure extends Error {
  constructor(
    readonly code: string,
    message: string,
  ) {
    super(message);
  }
}

export const session = {
  token: () => localStorage.getItem(TOKEN_KEY),
  name: () => localStorage.getItem(NAME_KEY) ?? '',
  save: (token: string, name: string) => {
    localStorage.setItem(TOKEN_KEY, token);
    localStorage.setItem(NAME_KEY, name);
  },
  clear: () => {
    localStorage.removeItem(TOKEN_KEY);
    localStorage.removeItem(NAME_KEY);
  },
};

async function request<T>(path: string, init: RequestInit = {}): Promise<T> {
  const res = await fetch(`${BASE}${path}`, {
    ...init,
    headers: {
      'Content-Type': 'application/json',
      ...(session.token() ? { Authorization: `Bearer ${session.token()}` } : {}),
      ...(init.headers ?? {}),
    },
  });

  if (res.status === 401) {
    session.clear();
    location.reload();
  }
  if (!res.ok) {
    const body = (await res.json().catch(() => null)) as ApiError | null;
    throw new ApiFailure(body?.code ?? 'INTERNAL', body?.message ?? res.statusText);
  }
  return (await res.json()) as T;
}

/**
 * Продлить вход: новый токен ещё на 30 дней. Зовём при открытии админки
 * и раз в несколько часов, пока вкладка открыта, — так оператор не выходит сам.
 */
export async function refreshSession(): Promise<void> {
  if (!session.token()) return;
  try {
    const res = await request<{ token: string; fullName: string }>('/admin/auth/refresh', { method: 'POST' });
    session.save(res.token, res.fullName);
  } catch {
    /* сеть подвела — попробуем в следующий раз; 401 сам разлогинит */
  }
}

export interface PayoutRow {
  id: string;
  amount: number;
  status: string;
  source: string;
  createdAt: string;
  /** Шла автовыплатой. Если заявка в очереди — значит, автомат не справился. */
  autoApproved: boolean;
  /** Что пошло не так при переводе: отказ Idram, нет ответа и т. п. */
  rejectionReason: string | null;
  /** Перевод запускался; без externalTxId — исход неизвестен, нужна сверка. */
  transferStartedAt: string | null;
  externalTxId: string | null;
  driver: { id: string; firstName: string; lastName: string; phone: string; lastBalance: number };
  payoutAccount: { accountMasked: string; provider: string } | null;
}

export interface ApplicationRow {
  id: string;
  kind: string;
  status: string;
  createdAt: string;
  user: { id: string; firstName: string; lastName: string | null; telegramUsername: string | null };
  claimedPhone: string | null;
  claimedPlate: string | null;
  reason: string | null;
  callConfirmedAt: string | null;
  payload: Record<string, unknown>;
  /** Номер из анкеты уже есть у водителя парка. */
  phoneMatch?: { name: string; linked: boolean; since: string | null } | null;
}

export interface DriverRow {
  id: string;
  firstName: string;
  lastName: string;
  status: string;
  phone: string;
  loginPhone: string | null;
  car: { brand: string; model: string; plate: string } | null;
  user: { telegramUsername: string | null; firstName: string | null; phone: string | null } | null;
}

/**
 * Ключ идемпотентности, привязанный к объекту и действию.
 *
 * Раньше на каждое нажатие генерировался случайный uuid — для сервера это
 * было новое действие, и повторный клик выполнялся заново. Ключ должен быть
 * одинаковым у повторов, иначе он ничего не защищает.
 */
function actionKey(kind: string, id: string): string {
  return `${kind}-${id}`;
}

export const api = {
  login: (email: string, password: string, totp?: string) =>
    request<{ token: string; needsTotpSetup: boolean; role: string; fullName: string }>(
      '/admin/auth/login',
      { method: 'POST', body: JSON.stringify({ email, password, totp: totp || undefined }) },
    ),

  totpSetup: () => request<{ secret: string; otpauthUrl: string }>('/admin/auth/totp/setup', { method: 'POST' }),

  totpConfirm: (token: string) =>
    request<{ ok: true }>('/admin/auth/totp/confirm', { method: 'POST', body: JSON.stringify({ token }) }),

  payouts: (status?: string) =>
    request<{ items: PayoutRow[]; today: { amount: number; count: number } }>(
      `/admin/payouts${status ? `?status=${status}` : ''}`,
    ),

  payoutTake: (id: string) => request<{ ok: true }>(`/admin/payouts/${id}/take`, { method: 'POST' }),

  payoutPaid: (id: string) =>
    request<{ id: string; status: string }>(`/admin/payouts/${id}/paid`, {
      method: 'POST',
      // Ключ привязан к заявке, а не к нажатию: случайный на каждый клик
      // ничего не защищал — сервер видел новое действие и выполнял его.
      body: JSON.stringify({ idempotencyKey: actionKey('payout-paid', id) }),
    }),

  payoutTransferOutcome: (id: string, outcome: 'sent' | 'not_sent') =>
    request<unknown>(`/admin/payouts/${id}/transfer-outcome`, {
      method: 'POST',
      body: JSON.stringify({ outcome }),
    }),

  payoutReject: (id: string, reason: string) =>
    request<{ ok: true }>(`/admin/payouts/${id}/reject`, {
      method: 'POST',
      body: JSON.stringify({ reason }),
    }),

  drivers: (q: string) => request<DriverRow[]>(`/admin/drivers?q=${encodeURIComponent(q)}`),

  driverAvailable: (driverId: string) =>
    request<{
      available: number;
      fleetBalance: number;
      bonusesHeldInFleet: number;
      pendingPayouts: number;
      account: { accountMasked: string; provider: string } | null;
    }>(`/admin/payouts/available/${driverId}`),

  /** Перевод водителю из админки. key — один на открытую форму: двойной клик не переведёт дважды. */
  sendPayout: (driverId: string, amount: number, key: string) =>
    request<{ id: string; amount: number; status: string }>('/admin/payouts/send', {
      method: 'POST',
      body: JSON.stringify({ driverId, amount, idempotencyKey: key }),
    }),

  setLoginPhone: (driverId: string, phone: string | null, comment: string) =>
    request<{ attachedNow: boolean }>(`/admin/drivers/${driverId}/login-phone`, {
      method: 'POST',
      body: JSON.stringify({ phone, comment }),
    }),

  applications: (status?: string) =>
    request<ApplicationRow[]>(`/admin/applications${status ? `?status=${status}` : ''}`),

  approveApplication: (id: string, fleetDriverId?: string, workRuleId?: string) =>
    request<{ driverId: string }>(`/admin/applications/${id}/approve`, {
      method: 'POST',
      body: JSON.stringify({ workRuleId: workRuleId || undefined, fleetDriverId: fleetDriverId || undefined }),
    }),

  needsFix: (id: string, reason: string) =>
    request<{ ok: true }>(`/admin/applications/${id}/needs-fix`, {
      method: 'POST',
      body: JSON.stringify({ reason }),
    }),

  callConfirmed: (id: string) =>
    request<{ ok: true }>(`/admin/applications/${id}/call-confirmed`, { method: 'POST' }),

  approveLink: (id: string, driverId: string) =>
    request<{ ok: true }>(`/admin/applications/${id}/approve-link`, {
      method: 'POST',
      body: JSON.stringify({ driverId }),
    }),

  driversList: (q = '') =>
    request<
      Array<{
        id: string;
        firstName: string;
        lastName: string;
        phone: string;
        status: string;
        car: { plate: string } | null;
        payoutAccounts: Array<{ accountMasked: string }>;
      }>
    >(`/admin/drivers?q=${encodeURIComponent(q)}`),

  // ── Аренда ───────────────────────────────────────────────────────────────

  rentOwners: () =>
    request<
      Array<{
        id: string;
        fullName: string;
        phone: string;
        note: string | null;
        linked: boolean;
        cars: Array<{ id: string; plate: string; brand: string; model: string }>;
        pendingPayout: number;
      }>
    >('/admin/rent/owners'),

  createOwner: (body: { fullName: string; phone: string; note?: string }) =>
    request<{ id: string }>('/admin/rent/owners', { method: 'POST', body: JSON.stringify(body) }),

  rentCars: () =>
    request<
      Array<{
        id: string;
        brand: string;
        model: string;
        year: number;
        plate: string;
        owner: { id: string; fullName: string } | null;
        rentContracts: Array<{ id: string }>;
      }>
    >('/admin/rent/cars'),

  createCar: (body: { brand: string; model: string; year: number; plate: string; ownerId?: string }) =>
    request<{ id: string }>('/admin/rent/cars', { method: 'POST', body: JSON.stringify(body) }),

  rentContracts: () =>
    request<
      Array<{
        id: string;
        amount: number;
        period: string;
        status: string;
        startsAt: string;
        parkPercentBp: number | null;
        car: { plate: string; brand: string; model: string };
        owner: { fullName: string };
        driver: { id: string; firstName: string; lastName: string; phone: string };
        invoices: Array<{ amountDue: number; amountPaid: number; dueAt: string; status: string }>;
      }>
    >('/admin/rent/contracts'),

  createContract: (body: {
    driverId: string;
    ownerId: string;
    carId: string;
    amount: number;
    period: 'DAY' | 'WEEK';
    dueHours: number;
    startsAt: string;
    parkPercentBp?: number;
  }) => request<{ id: string }>('/admin/rent/contracts', { method: 'POST', body: JSON.stringify(body) }),

  rentDebts: () =>
    request<
      Array<{
        invoiceId: string;
        contractId: string;
        plate: string;
        ownerName: string;
        driverName: string;
        driverPhone: string;
        amountLeft: number;
        dueAt: string;
        daysOverdue: number;
      }>
    >('/admin/rent/debts'),

  payOwner: (ownerId: string, note?: string) =>
    request<{ id: string; amount: number }>('/admin/rent/owner-payout', {
      method: 'POST',
      // Ключ идемпотентности: повтор не создаст вторую выплату за те же оплаты.
      body: JSON.stringify({ ownerId, note, idempotencyKey: actionKey('owner-payout', ownerId) }),
    }),

  // ── Рефералы и бонусы ────────────────────────────────────────────────────

  referrals: () =>
    request<
      Array<{
        id: string;
        status: string;
        code: string;
        ordersCounted: number;
        ordersTarget: number;
        accruedBonus: number;
        fraudFlags: string[];
        blockedReason: string | null;
        startedAt: string;
        expiresAt: string | null;
        referrer: { id: string; firstName: string; lastName: string; phone: string; referralCode: string };
        friend: { id: string; firstName: string; lastName: string; phone: string; status: string };
        bonuses: Array<{ id: string; amount: number; status: string; type: string }>;
      }>
    >('/admin/referrals'),

  approveReferral: (id: string) =>
    request<{ ok: true }>(`/admin/referrals/${id}/approve`, { method: 'POST' }),

  blockReferral: (id: string, reason: string) =>
    request<{ ok: true }>(`/admin/referrals/${id}/block`, {
      method: 'POST',
      body: JSON.stringify({ reason }),
    }),

  referralReport: () =>
    request<{ paidOut: number; accrued: number; activeDrivers: number; summary: string }>(
      '/admin/referrals/report',
    ),

  bonuses: () =>
    request<
      Array<{
        id: string;
        type: string;
        status: string;
        usage: string;
        amount: number;
        reason: string | null;
        progressCurrent: number;
        progressTarget: number;
        createdAt: string;
        driver: { id: string; firstName: string; lastName: string; phone: string };
        referral: { fraudFlags: string[]; friend: { firstName: string; lastName: string } } | null;
      }>
    >('/admin/bonuses'),

  transferBonus: (id: string) =>
    request<{ fleetTxId: string }>(`/admin/bonuses/${id}/transfer`, {
      method: 'POST',
      // Перечисление во Fleet — движение денег, поэтому с ключом идемпотентности.
      body: JSON.stringify({ idempotencyKey: actionKey('bonus-transfer', id) }),
    }),

  cancelBonus: (id: string, reason: string) =>
    request<{ ok: true }>(`/admin/bonuses/${id}/cancel`, {
      method: 'POST',
      body: JSON.stringify({ reason }),
    }),

  // ── Рейтинг ──────────────────────────────────────────────────────────────

  ratingPeriods: () =>
    request<
      Array<{
        id: string;
        type: string;
        startsAt: string;
        endsAt: string;
        finalizedAt: string | null;
        _count: { results: number };
      }>
    >('/admin/rating/periods'),

  ratingResults: (periodId: string) =>
    request<
      Array<{
        id: string;
        nomination: string;
        league: string | null;
        place: number;
        metric: number;
        awardAmount: number;
        skipReason: string | null;
        approvedAt: string | null;
        driver: { id: string; firstName: string; lastName: string; phone: string };
        bonus: { id: string; status: string; amount: number } | null;
      }>
    >(`/admin/rating/periods/${periodId}/results`),

  approveAward: (resultId: string) =>
    request<{ transferred: boolean }>(`/admin/rating/results/${resultId}/approve`, {
      method: 'POST',
      // Подтверждение перечисляет бонус во Fleet — это движение денег.
      body: JSON.stringify({ idempotencyKey: actionKey('award-approve', resultId) }),
    }),

  rejectAward: (resultId: string, reason: string) =>
    request<{ ok: true }>(`/admin/rating/results/${resultId}/reject`, {
      method: 'POST',
      body: JSON.stringify({ reason }),
    }),

  races: () =>
    request<
      Array<{
        id: string;
        month: string;
        heldAt: string | null;
        place: string | null;
        videoUrl: string | null;
        isFinal: boolean;
        winner: { id: string; firstName: string; lastName: string } | null;
        invites: Array<{
          id: string;
          status: string;
          queueOrder: number;
          consentAt: string | null;
          respondedAt: string | null;
          expiresAt: string | null;
          driver: { id: string; firstName: string; lastName: string; phone: string };
        }>;
      }>
    >('/admin/race'),

  updateRace: (
    id: string,
    body: { heldAt?: string; place?: string; videoUrl?: string; winnerDriverId?: string },
  ) => request<{ ok: true }>(`/admin/race/${id}`, { method: 'POST', body: JSON.stringify(body) }),

  createQuarterFinal: () =>
    request<{ raceId: string; candidates: number }>('/admin/race/quarter-final', { method: 'POST' }),

  workRules: () =>
    request<
      Array<{
        id: string;
        fleetWorkRuleId: string;
        name: string;
        isEnabled: boolean;
        commissionBp: number | null;
        driversCount: number;
      }>
    >('/admin/work-rules'),

  syncWorkRules: () => request<{ synced: number }>('/admin/work-rules/sync', { method: 'POST' }),

  setWorkRuleCommission: (id: string, commissionBp: number | null) =>
    request<{ ok: true }>(`/admin/work-rules/${id}/commission`, {
      method: 'POST',
      body: JSON.stringify({ commissionBp }),
    }),

  settings: () => request<Array<SettingDefinition & { value: unknown }>>('/admin/settings'),

  setSetting: (key: string, value: unknown) =>
    request<{ ok: true }>('/admin/settings', { method: 'POST', body: JSON.stringify({ key, value }) }),

  audit: (params: { action?: string; entityId?: string } = {}) => {
    const q = new URLSearchParams();
    if (params.action) q.set('action', params.action);
    if (params.entityId) q.set('entityId', params.entityId);
    return request<
      Array<{
        id: string;
        at: string;
        actorType: string;
        actorName: string | null;
        action: string;
        entityType: string;
        entityId: string | null;
        summary: string;
        reason: string | null;
      }>
    >(`/admin/audit?${q.toString()}`);
  },

  listings: (onlyReported: boolean) =>
    request<
      Array<
        import('@artax/shared').Listing & {
          reports: Array<{ reason: string; createdAt: string }>;
          hiddenReason: string | null;
        }
      >
    >(`/admin/listings${onlyReported ? '?reported=1' : ''}`),

  hideListing: (id: string, reason: string) =>
    request<{ ok: true }>(`/admin/listings/${id}/hide`, {
      method: 'POST',
      body: JSON.stringify({ reason }),
    }),

  restoreListing: (id: string) =>
    request<{ ok: true }>(`/admin/listings/${id}/restore`, { method: 'POST' }),

  auditVerify: () => request<{ ok: boolean; checked: number; brokenAtId?: string }>('/admin/audit/verify'),

  fleetCapabilities: () =>
    request<{
      provider: string;
      minutesSinceLastSuccess: number | null;
      capabilities: Array<{
        method: string;
        purpose: string;
        requirement: string;
        available: boolean | 'unknown';
        note?: string;
      }>;
    }>('/admin/fleet/capabilities'),
};
