import type {
  ApiError,
  AuthResponse,
  Listing,
  ListingInput,
  ListingsScreen,
  FriendsScreen,
  MoneyScreen,
  OwnerCarDays,
  OwnerOverview,
  Payout,
  RaceBlock as RaceBlockData,
  RatingArchive,
  RatingScreen as RatingScreenData,
  RegistrationRequest,
  CarInput,
  RentScreen,
  SessionUser,
} from '@artax/shared';

import { getInitData, getStartParam, isInTelegram } from './telegram';

const API_URL = import.meta.env.VITE_API_URL ?? '';
// Хостинг подставляет адрес API без схемы — дописываем, иначе запрос уйдёт
// по относительному пути на сам фронт и вернётся index.html вместо данных.
const BASE = (API_URL && !/^https?:\/\//.test(API_URL) ? `https://${API_URL}` : API_URL) + '/api';
const TOKEN_KEY = 'artax.token';

export class ApiFailure extends Error {
  constructor(
    readonly code: string,
    message: string,
    readonly status: number,
  ) {
    super(message);
  }
}

function token(): string | null {
  try {
    return localStorage.getItem(TOKEN_KEY);
  } catch {
    return null;
  }
}

function setToken(value: string): void {
  try {
    localStorage.setItem(TOKEN_KEY, value);
  } catch {
    /* приватный режим — просто работаем без запоминания */
  }
}

function clearToken(): void {
  try {
    localStorage.removeItem(TOKEN_KEY);
  } catch {
    /* нечего чистить */
  }
}

/** На сайте без входа: экран входа по номеру, а не ошибка. */
const webLoginRequired = () => new ApiFailure('WEB_LOGIN_REQUIRED', 'Нужен вход по номеру', 401);

async function request<T>(path: string, init: RequestInit = {}, mayRetry = true): Promise<T> {
  const res = await fetch(`${BASE}${path}`, {
    ...init,
    // Бесплатный тариф засыпает, и первый запрос будит сервис до минуты.
    // Без ограничения запрос висел бы вечно, а водитель смотрел бы
    // на крутящийся кружок, не понимая, сломалось что-то или нет.
    signal: typeof AbortSignal?.timeout === 'function' ? AbortSignal.timeout(90_000) : undefined,
    headers: {
      'Content-Type': 'application/json',
      ...(token() ? { Authorization: `Bearer ${token()}` } : {}),
      ...(init.headers ?? {}),
    },
  });

  if (!res.ok) {
    const body = (await res.json().catch(() => null)) as ApiError | null;
    const code = body?.code ?? 'INTERNAL';

    // Права зашиты в токен, а измениться они могут прямо во время работы:
    // водителя привязали по номеру, оператор подтвердил заявку. Старый токен
    // об этом не знает, и приложение показывало бы пустые экраны с «нет
    // доступа», хотя права уже есть. Перезаходим ровно один раз.
    const isLoginCall = path === '/auth/telegram' || path === '/auth/refresh' || path.startsWith('/auth/web/');
    if (mayRetry && (code === 'FORBIDDEN' || code === 'SESSION_EXPIRED') && !isLoginCall) {
      await api.login();
      return request<T>(path, init, false);
    }

    throw new ApiFailure(code, body?.message ?? res.statusText, res.status);
  }
  return (await res.json()) as T;
}

export const api = {
  /**
   * Вход. В Telegram — по initData, сервер проверяет подпись.
   * На сайте — по сохранённому токену: сервер выдаёт свежий с текущими
   * правами. Токена нет или он истёк — нужен вход по номеру.
   */
  async login(): Promise<AuthResponse> {
    if (!isInTelegram()) {
      if (!token()) throw webLoginRequired();
      try {
        const result = await request<AuthResponse>('/auth/refresh', { method: 'POST' }, false);
        setToken(result.token);
        return result;
      } catch (e) {
        if (e instanceof ApiFailure && e.status === 401) {
          clearToken();
          throw webLoginRequired();
        }
        throw e;
      }
    }

    const result = await request<AuthResponse>('/auth/telegram', {
      method: 'POST',
      body: JSON.stringify({ initData: getInitData(), startParam: getStartParam() }),
    });
    setToken(result.token);
    return result;
  },

  /** Сайт: прислать код входа в Telegram. */
  webRequestCode: (phone: string) =>
    request<{ sent: true }>('/auth/web/request-code', { method: 'POST', body: JSON.stringify({ phone }) }),

  /** Сайт: вход по коду из Telegram. */
  async webVerify(phone: string, code: string): Promise<AuthResponse> {
    const result = await request<AuthResponse>('/auth/web/verify', {
      method: 'POST',
      body: JSON.stringify({ phone, code }),
    });
    setToken(result.token);
    return result;
  },

  /** Сайт: выйти — просто забыть токен на этом устройстве. */
  logout(): void {
    clearToken();
  },

  me: () => request<SessionUser>('/auth/me'),

  /**
   * Просит бота прислать кнопку «Поделиться номером». Сам номер приходит
   * от Telegram боту, а не из этой формы: иначе можно было бы вписать
   * чужой телефон и попасть в чужой профиль.
   */
  requestPhone: () => request<{ sent: boolean }>('/auth/request-phone', { method: 'POST' }),

  requestLink: (registeredPhone: string, plate: string) =>
    request<SessionUser>('/auth/link-request', {
      method: 'POST',
      body: JSON.stringify({ registeredPhone, plate }),
    }),

  changeCar: (body: CarInput) =>
    request<{ ok: true }>('/driver/car', { method: 'POST', body: JSON.stringify(body) }),

  carCatalog: () => request<Array<{ brand: string; models: string[] }>>('/auth/car-catalog'),

  register: (body: RegistrationRequest) =>
    request<SessionUser>('/auth/registration', { method: 'POST', body: JSON.stringify(body) }),

  setLocale: (locale: string) =>
    request<{ ok: true }>('/auth/locale', { method: 'POST', body: JSON.stringify({ locale }) }),

  money: () => request<MoneyScreen>('/money'),

  payouts: () => request<Payout[]>('/payouts'),

  createPayout: (amount: number, idempotencyKey: string) =>
    request<{ id: string; amount: number; status: string }>('/payouts', {
      method: 'POST',
      body: JSON.stringify({ amount, idempotencyKey }),
    }),

  friends: () => request<FriendsScreen>('/referrals/me'),

  rating: (nomination: string, league?: string) => {
    const q = new URLSearchParams({ nomination });
    if (league) q.set('league', league);
    return request<RatingScreenData>(`/rating?${q.toString()}`);
  },

  ratingArchive: () => request<RatingArchive>('/rating/archive'),

  race: () => request<RaceBlockData | null>('/race'),

  raceBadges: () => request<Array<{ month: string; isFinal: boolean }>>('/race/badges'),

  raceRespond: (accept: boolean, consent: boolean) =>
    request<{ status: string }>('/race/respond', {
      method: 'POST',
      body: JSON.stringify({ accept, consent }),
    }),

  rent: () => request<RentScreen | null>('/rent'),

  // ── Доска объявлений ────────────────────────────────────────────────────
  listings: (kind: 'OFFER' | 'WANTED', skip = 0) =>
    request<ListingsScreen>(`/listings?kind=${kind}&skip=${skip}`),

  myListings: () => request<Listing[]>('/listings/mine'),

  listing: (id: string) => request<Listing>(`/listings/${id}`),

  createListing: (body: ListingInput) =>
    request<Listing>('/listings', { method: 'POST', body: JSON.stringify(body) }),

  addListingPhoto: (id: string, base64: string, contentType: string) =>
    request<Listing>(`/listings/${id}/photos`, {
      method: 'POST',
      body: JSON.stringify({ base64, contentType }),
    }),

  closeListing: (id: string) => request<Listing>(`/listings/${id}/close`, { method: 'POST' }),

  reopenListing: (id: string) => request<Listing>(`/listings/${id}/reopen`, { method: 'POST' }),

  deleteListing: (id: string) => request<{ ok: true }>(`/listings/${id}`, { method: 'DELETE' }),

  reportListing: (id: string, reason: string) =>
    request<{ ok: true }>(`/listings/${id}/report`, {
      method: 'POST',
      body: JSON.stringify({ reason }),
    }),

  payRent: (invoiceId: string, amount: number, idempotencyKey: string) =>
    request<{ id: string; amount: number; paid: boolean }>('/rent/pay', {
      method: 'POST',
      body: JSON.stringify({ invoiceId, amount, idempotencyKey }),
    }),

  ownerOverview: () => request<OwnerOverview>('/owner/overview'),

  ownerDays: (carId: string, days = 14) =>
    request<OwnerCarDays>(`/owner/cars/${carId}/days?days=${days}`),

  profile: () =>
    request<{
      id: string;
      firstName: string;
      lastName: string;
      status: string;
      hiredAt: string | null;
      referralCode: string;
      locale: string;
      car: { brand: string; model: string; year: number; plate: string } | null;
      payoutAccount: { masked: string; provider: string } | null;
      notifications: Array<{ topic: string; enabled: boolean }>;
      /** Телефон оператора — для кнопки «Позвонить, чтобы сменить». */
      operatorPhone: string | null;
    }>('/driver/profile'),

  history: (wallet: 'MONEY' | 'BONUS') =>
    request<
      Array<{
        id: string;
        type: string;
        amount: number;
        createdAt: string;
        comment: string | null;
        payout: { status: string; source: string; minutesToPay: number | null; rejectionReason: string | null } | null;
        bonus: { type: string; status: string; reason: string | null } | null;
      }>
    >(`/driver/history?wallet=${wallet}`),
};
