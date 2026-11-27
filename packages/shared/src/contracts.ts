/**
 * Контракты API — один источник правды для сервера и обоих фронтов.
 * Сервер валидирует вход этими же схемами: клиенту не верим ни в чём,
 * суммы и лимиты всегда пересчитываются на сервере (раздел 11 ТЗ).
 */
import { z } from 'zod';

import { CAR_MIN_YEAR } from './car-catalog';
import { LOCALES } from './enums';

export const dramSchema = z.number().int().nonnegative();
export const phoneSchema = z
  .string()
  .trim()
  .regex(/^\+?[0-9]{8,15}$/, 'Телефон в международном формате, например +37477123456');
export const localeSchema = z.enum(LOCALES as [string, ...string[]]);
/** Госномер Армении: 2 цифры, 2 буквы, 3 цифры (34 SS 123). Храним без пробелов. */
export const plateSchema = z
  .string()
  .trim()
  .toUpperCase()
  .transform((v) => v.replace(/[\s-]/g, ''))
  .pipe(z.string().min(5).max(12));

// ── Вход (раздел 2) ────────────────────────────────────────────────────────

/** initData из Telegram WebApp. Подлинность проверяется на сервере при каждом запросе. */
export const telegramAuthSchema = z.object({
  initData: z.string().min(1),
  /** Реферальный код из ссылки, если водитель пришёл по приглашению. */
  startParam: z.string().trim().max(64).optional(),
});
export type TelegramAuthRequest = z.infer<typeof telegramAuthSchema>;

export const sessionUserSchema = z.object({
  id: z.string(),
  roles: z.array(z.string()),
  locale: localeSchema,
  firstName: z.string(),
  lastName: z.string().nullable(),
  /** Что показать сразу после входа. */
  entry: z.enum([
    'ONBOARDING',
    'WAITING_LINK_CONFIRMATION',
    'REGISTRATION_PENDING',
    'REGISTRATION_NEEDS_FIX',
    'NOT_FOUND',
    /**
     * Вошёл, номер подтверждён, но в парке его нет. Не тупик: доска
     * объявлений открыта и такому гостю — ради него она и сделана,
     * а парк получает его контакт.
     */
    'GUEST',
    'DRIVER_HOME',
    'CAR_OWNER_HOME',
    'BLOCKED',
  ]),
  entryReason: z.string().nullable().optional(),
  /**
   * Телефон подтверждён Telegram и сохранён. Нужен мини-аппу, чтобы
   * отличить «водитель ещё не поделился номером» от «поделился, но такого
   * номера нет в парке»: внешне это одно и то же состояние ONBOARDING,
   * а говорить водителю надо разное.
   */
  phoneVerified: z.boolean(),
  /** Подтверждённый Telegram номер — подставляется в анкету. */
  phone: z.string().nullable().optional(),
  hasRentContract: z.boolean(),
  /**
   * Код приглашения, пойманный при первом открытии бота. Анкета подставляет
   * его сама, но до первого заказа водитель может ввести другой.
   */
  pendingReferralCode: z.string().nullable().optional(),
});
export type SessionUser = z.infer<typeof sessionUserSchema>;

export const authResponseSchema = z.object({
  token: z.string(),
  user: sessionUserSchema,
});
export type AuthResponse = z.infer<typeof authResponseSchema>;

// ── Регистрация и привязка (раздел 2) ──────────────────────────────────────

/** Страна выдачи ВУ — коды ISO 3166-1 alpha-3, как их ждёт Fleet. */
export const LICENSE_COUNTRIES = ['ARM', 'RUS', 'GEO', 'BLR', 'KAZ', 'UKR', 'KGZ', 'UZB', 'OTHER'] as const;
/** Цвета машины — ровно те, что принимает Яндекс Fleet. */
export const CAR_COLORS = [
  'white',
  'black',
  'gray',
  'blue',
  'lightblue',
  'red',
  'yellow',
  'green',
  'brown',
  'beige',
  'orange',
  'purple',
  'pink',
] as const;
/** Как эти цвета называются в API Fleet. */
export const FLEET_COLOR_NAMES: Record<(typeof CAR_COLORS)[number], string> = {
  white: 'Белый',
  black: 'Черный',
  gray: 'Серый',
  blue: 'Синий',
  lightblue: 'Голубой',
  red: 'Красный',
  yellow: 'Желтый',
  green: 'Зеленый',
  brown: 'Коричневый',
  beige: 'Бежевый',
  orange: 'Оранжевый',
  purple: 'Фиолетовый',
  pink: 'Розовый',
};

const isoDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Дата в формате ГГГГ-ММ-ДД');
/** Номер документа без пробелов и дефисов, в верхнем регистре. */
const docNumber = z
  .string()
  .trim()
  .toUpperCase()
  .transform((v) => v.replace(/[\s-]/g, ''))
  .pipe(z.string().min(5).max(20));

/** Сегодня в Ереване, ГГГГ-ММ-ДД: даты документов сравниваются строками. */
function todayYerevan(): string {
  return new Date(Date.now() + 4 * 3_600_000).toISOString().slice(0, 10);
}

/** Машина водителя — для анкеты и для смены машины в профиле. */
export const carSchema = z.object({
  brand: z.string().trim().min(1).max(40),
  model: z.string().trim().min(1).max(40),
  year: z
    .number()
    .int()
    .min(CAR_MIN_YEAR)
    .refine((y) => y <= new Date().getFullYear() + 1, 'Год выпуска в будущем'),
  /** Марки или модели не было в списке — водитель вписал её сам, оператор уточнит. */
  custom: z.boolean().optional(),
  color: z.enum(CAR_COLORS),
  plate: plateSchema,
  /** VIN — необязательный; если указан — 17 знаков, без букв I, O и Q. */
  vin: z
    .string()
    .trim()
    .toUpperCase()
    .regex(/^([A-HJ-NPR-Z0-9]{17})?$/, 'VIN — 17 латинских букв и цифр')
    .optional()
    .transform((v) => v || undefined),
  /** Номер СТС (техпаспорта). */
  sts: docNumber,
});
export type CarInput = z.input<typeof carSchema>;

/**
 * Заявка на вступление в парк: всё, что нужно, чтобы завести водителя
 * во Fleet, и ничего сверх этого. Фото документов оператор смотрит при звонке.
 */
export const registrationSchema = z.object({
  firstName: z.string().trim().min(1).max(60),
  lastName: z.string().trim().min(1).max(60),
  middleName: z.string().trim().max(60).optional(),
  /** Армянский номер: +374 и 8 цифр. */
  phone: z
    .string()
    .transform((v) => v.replace(/\D/g, ''))
    .pipe(z.string().regex(/^374\d{8}$/, 'Номер в формате +374 XX XXXXXX')),
  license: z
    .object({
      /** Серия и номер ВУ. */
      number: docNumber,
      country: z.enum(LICENSE_COUNTRIES),
      issuedAt: isoDate,
      expiresAt: isoDate,
    })
    .refine((l) => l.issuedAt <= todayYerevan(), { message: 'Дата выдачи ВУ в будущем', path: ['issuedAt'] })
    .refine((l) => l.expiresAt > todayYerevan(), { message: 'Срок действия ВУ истёк', path: ['expiresAt'] })
    .refine((l) => l.expiresAt > l.issuedAt, { message: 'ВУ действует меньше, чем выдано', path: ['expiresAt'] }),
  car: carSchema,
  /** Код пригласившего, если человек пришёл по ссылке. */
  referralCode: z.string().trim().max(32).optional(),
});
export type RegistrationRequest = z.infer<typeof registrationSchema>;

/** Заявка «Привязать Telegram»: номер во Fleet другой, оператор звонит и подтверждает. */
export const telegramLinkSchema = z.object({
  registeredPhone: phoneSchema,
  plate: plateSchema,
});
export type TelegramLinkRequest = z.infer<typeof telegramLinkSchema>;

// ── Экран «Деньги» (раздел 3) ──────────────────────────────────────────────

export const moneyScreenSchema = z.object({
  available: z.number().int(),
  breakdown: z.object({
    fleetBalance: z.number().int(),
    pendingPayouts: z.number().int(),
    bonusesHeldInFleet: z.number().int(),
    rentReserve: z.number().int(),
  }),
  /** Баланс из Fleet и время последнего обновления — только информация. */
  fleetBalanceUpdatedAt: z.string().datetime(),
  fleetBalanceIsStale: z.boolean(),
  bonusWallet: z.object({
    granted: z.number().int(),
    waiting: z.array(
      z.object({
        id: z.string(),
        type: z.string(),
        amount: z.number().int(),
        progressCurrent: z.number().int(),
        progressTarget: z.number().int(),
        label: z.string(),
      }),
    ),
    /**
     * Бонусы, которые уже лежат на балансе Яндекс Про и сначала уходят на
     * комиссии за поездки: сколько было и сколько ещё осталось.
     */
    onBalance: z.array(
      z.object({
        id: z.string(),
        type: z.string(),
        amount: z.number().int(),
        remaining: z.number().int(),
      }),
    ),
  }),
  activePayout: z
    .object({
      id: z.string(),
      amount: z.number().int(),
      status: z.string(),
      createdAt: z.string().datetime(),
    })
    .nullable(),
  payoutLimits: z.object({
    min: z.number().int(),
    max: z.number().int(),
    quickAmounts: z.array(z.number().int()),
    /** Почему кнопка недоступна: долг по аренде, отрицательный баланс, активная заявка. */
    blockedReason: z.string().nullable(),
    /**
     * Телефон оператора. Нужен прямо здесь: реквизиты для выплат водитель
     * не вводит сам — их меняет оператор по звонку. Без номера совет
     * «обратитесь к оператору» бесполезен.
     */
    operatorPhone: z.string().nullable(),
    /**
     * Сколько придёт сразу, без оператора. Ноль — автовыплаты выключены
     * или дневной лимит исчерпан; тогда любая заявка идёт оператору.
     */
    instantMax: z.number().int(),
  }),
  failureMode: z.object({
    enabled: z.boolean(),
    /** В интерфейсе водителя — только «платформа», без имени и логотипа Яндекса. */
    bannerKey: z.string().nullable(),
  }),
});
export type MoneyScreen = z.infer<typeof moneyScreenSchema>;

export const createPayoutSchema = z.object({
  amount: dramSchema,
  /**
   * Ключ идемпотентности, который генерирует клиент: повторное нажатие
   * или обрыв связи не создаёт вторую заявку.
   */
  idempotencyKey: z.string().uuid(),
});
export type CreatePayoutRequest = z.infer<typeof createPayoutSchema>;

export const payoutSchema = z.object({
  id: z.string(),
  amount: z.number().int(),
  status: z.string(),
  source: z.string(),
  createdAt: z.string().datetime(),
  paidAt: z.string().datetime().nullable(),
  rejectionReason: z.string().nullable(),
  /** Сколько минут шли деньги — показывается в истории. */
  minutesToPay: z.number().int().nullable(),
  accountMasked: z.string(),
});
export type Payout = z.infer<typeof payoutSchema>;

// ── Рейтинг (раздел 7) ─────────────────────────────────────────────────────

export interface RatingStandingRow {
  driverId: string;
  /** Имя и первая буква фамилии. */
  name: string;
  place: number;
  /** Значение номинации: заказы, оценка или прирост в процентах. */
  metric: number;
  orders: number;
  avgRating: number | null;
}

/**
 * Экран «Рейтинг». Заработок водителей здесь не участвует вообще —
 * ни в метриках, ни в ответе сервера.
 */
export interface RatingScreen {
  nomination: string;
  league: string | null;
  /** Какие переключатели показывать — список приходит с сервера. */
  nominations: string[];
  leagues: string[];
  /** Когда подводятся итоги недели. */
  periodEndsAt: string;
  rewards: { first: number; second: number; third: number };
  podium: Array<
    RatingStandingRow & {
      award: number;
      awardEligible: boolean;
      skipReason: string | null;
      complaints: number;
    }
  >;
  standings: RatingStandingRow[];
  me: {
    place: number;
    metric: number;
    orders: number;
    avgRating: number | null;
    awardEligible: boolean;
    skipReason: string | null;
  } | null;
  /** «До 10-го места — ещё 9 заказов»; null, если подсказка не применима. */
  hint: { targetPlace: number; ordersNeeded: number } | null;
}

/**
 * Блок «Гонка месяца» на экране рейтинга: дата и место, кто прошёл отбор,
 * собственное приглашение и — для неотобранных — близость к квалификации.
 */
export interface RaceBlock {
  raceId: string;
  month: string;
  heldAt: string | null;
  place: string | null;
  videoUrl: string | null;
  isFinal: boolean;
  champion: string | null;
  isChampion: boolean;
  qualified: string[];
  seatsTaken: number;
  seatsTotal: number;
  myInvite: {
    status: string;
    expiresAt: string | null;
    queueOrder: number;
  } | null;
  qualification: { place: number; ordersNeeded: number } | null;
}

export interface RatingArchive {
  awards: Array<{
    id: string;
    nomination: string;
    league: string | null;
    place: number;
    metric: number;
    awardAmount: number;
    approvedAt: string | null;
    skipReason: string | null;
    bonusStatus: string | null;
    periodStart: string;
    periodEnd: string;
  }>;
}

// ── Рефералы (раздел 6) ────────────────────────────────────────────────────

/**
 * Экран «Друзья». Обороты и заработок друга сюда не попадают — только
 * счётчик заказов и накопленная сумма бонуса.
 */
export interface FriendsScreen {
  code: string;
  /** Имя бота парка: из него клиент собирает ссылку с кодом. */
  botUsername: string;
  rules: {
    /** Процент пригласившему от суммы заказов друга. */
    percent: number;
    /** Сколько дней после подключения друга идёт процент (365 — год). */
    periodDays: number;
    /** Подарок другу сразу при подключении. */
    giftAmount: number;
    /** Когда накопленное за друзей уйдёт на баланс: 1-е число следующего месяца (ISO). */
    nextPayoutAt: string;
  };
  counters: {
    invited: number;
    onLine: number;
    earned: number;
    /** Накоплено за друзей и ещё не переведено — уйдёт на баланс 1-го числа. */
    claimable: number;
  };
  friends: Array<{
    id: string;
    /** Имя и первая буква фамилии — полностью фамилию не показываем. */
    name: string;
    status: string;
    /** Заказов друга за срок процента. */
    ordersCounted: number;
    accruedBonus: number;
    /** С какого дня и до какого идёт процент. */
    startedAt: string;
    until: string;
  }>;
}

// ── Аренда (раздел 8) ──────────────────────────────────────────────────────

/**
 * Экран «Аренда» у водителя с договором: две шкалы — сколько заработал
 * за текущий период и сколько осталось заплатить.
 */
export const rentScreenSchema = z.object({
  contract: z.object({
    id: z.string(),
    car: z.object({ brand: z.string(), model: z.string(), year: z.number(), plate: z.string() }),
    ownerName: z.string(),
    amount: z.number().int(),
    period: z.enum(['DAY', 'WEEK']),
    startsAt: z.string().datetime(),
    endsAt: z.string().datetime().nullable(),
  }),
  /** Текущий период: срок оплаты и обе шкалы. */
  current: z
    .object({
      invoiceId: z.string(),
      periodStart: z.string().datetime(),
      periodEnd: z.string().datetime(),
      dueAt: z.string().datetime(),
      amountDue: z.number().int(),
      amountPaid: z.number().int(),
      /** Заработок водителя за этот же период — вторая шкала. */
      earned: z.number().int(),
      /** Заработка уже хватает на аренду. */
      enough: z.boolean(),
      isOverdue: z.boolean(),
    })
    .nullable(),
  /** Просроченные периоды — долг виден и водителю, и владельцу машины. */
  debt: z.number().int(),
  /** Сколько сейчас можно списать: не больше баланса во Fleet. */
  payableNow: z.number().int(),
  payments: z.array(
    z.object({
      id: z.string(),
      amount: z.number().int(),
      paidAt: z.string().datetime().nullable(),
      periodStart: z.string().datetime(),
    }),
  ),
});
export type RentScreen = z.infer<typeof rentScreenSchema>;

export const payRentSchema = z.object({
  invoiceId: z.string(),
  /** Можно платить частями — но не больше остатка и не больше баланса. */
  amount: dramSchema.min(1),
  idempotencyKey: z.string().uuid(),
});
export type PayRentRequest = z.infer<typeof payRentSchema>;

/** Договор заводит оператор (раздел 8 ТЗ): парк в самом договоре не участвует. */
export const createRentContractSchema = z.object({
  driverId: z.string(),
  ownerId: z.string(),
  carId: z.string(),
  amount: dramSchema.min(1),
  period: z.enum(['DAY', 'WEEK']),
  /** Сколько часов с начала периода даётся на оплату. */
  dueHours: z.number().int().min(1).max(24 * 14).default(24),
  startsAt: z.string(),
  endsAt: z.string().optional(),
  /** Процент парка с аренды для этого договора; пусто — общий по умолчанию. */
  parkPercentBp: z.number().int().min(0).max(10_000).optional(),
});
export type CreateRentContract = z.infer<typeof createRentContractSchema>;

export const createCarOwnerSchema = z.object({
  fullName: z.string().trim().min(2).max(120),
  phone: phoneSchema,
  note: z.string().trim().max(500).optional(),
});
export type CreateCarOwner = z.infer<typeof createCarOwnerSchema>;

export const createCarSchema = z.object({
  brand: z.string().trim().min(1).max(40),
  model: z.string().trim().min(1).max(40),
  year: z.number().int().min(1990).max(new Date().getFullYear() + 1),
  plate: plateSchema,
  ownerId: z.string().optional(),
});
export type CreateCar = z.infer<typeof createCarSchema>;

/** Выплата владельцу машины: оплаченная аренда за вычетом процента парка. */
export const payOwnerSchema = z.object({
  ownerId: z.string(),
  idempotencyKey: z.string().uuid(),
  note: z.string().trim().max(500).optional(),
});
export type PayOwner = z.infer<typeof payOwnerSchema>;

/**
 * Кабинет владельца машины. Заработок водителя здесь не показывается —
 * только был ли он на линии, часы, заказы и расчёты по аренде.
 */
export interface OwnerOverview {
  cars: Array<{
    carId: string;
    brand: string;
    model: string;
    year: number;
    plate: string;
    driver: { id: string; name: string; onLineToday: boolean } | null;
    contract: {
      id: string;
      amount: number;
      period: 'DAY' | 'WEEK';
      accrued: number;
      paid: number;
      debt: number;
      nextDueAt: string | null;
    } | null;
    /** Оценки и жалобы на водителя на этой машине за последние 30 дней. */
    quality: { avgRating: number | null; complaints: number; orders: number };
  }>;
  /** Накоплено к выплате владельцу за вычетом процента парка. */
  pendingPayout: number;
  payouts: Array<{
    id: string;
    amount: number;
    parkFee: number;
    status: string;
    paidAt: string | null;
    periodStart: string;
    periodEnd: string;
  }>;
}

export interface OwnerCarDays {
  days: Array<{
    date: string;
    onLine: boolean;
    onlineMinutes: number;
    ordersCount: number;
    avgRating: number | null;
  }>;
}

// ── Админка: действия оператора ────────────────────────────────────────────

export const adminPayoutActionSchema = z.object({
  payoutId: z.string(),
  idempotencyKey: z.string().uuid(),
  /** Обязателен при отклонении — водитель видит причину. */
  reason: z.string().trim().min(3).max(500).optional(),
});
export type AdminPayoutAction = z.infer<typeof adminPayoutActionSchema>;

export const adminLoginSchema = z.object({
  email: z.string().email(),
  password: z.string().min(8),
  /** Код из приложения-аутентификатора (вход с двухфакторной проверкой, раздел 9). */
  totp: z.string().regex(/^[0-9]{6}$/).optional(),
});
export type AdminLogin = z.infer<typeof adminLoginSchema>;

/** Смена реквизитов — только оператор, только после звонка, с обязательным комментарием. */
export const changePayoutAccountSchema = z.object({
  driverId: z.string(),
  idramAccount: z.string().trim().min(4).max(32),
  comment: z.string().trim().min(5).max(500),
});
export type ChangePayoutAccount = z.infer<typeof changePayoutAccountSchema>;

// ── Общие ответы ───────────────────────────────────────────────────────────

export const paginationSchema = z.object({
  cursor: z.string().optional(),
  limit: z.coerce.number().int().min(1).max(100).default(20),
});
export type Pagination = z.infer<typeof paginationSchema>;

export interface ApiError {
  /** Машинный код: клиент по нему берёт перевод из locales. */
  code: string;
  message: string;
  details?: unknown;
}

// ── Доска объявлений об аренде (площадка, не сделка) ───────────────────────

export const listingKindSchema = z.enum(['OFFER', 'WANTED']);
export type ListingKind = z.infer<typeof listingKindSchema>;

export const listingPeriodSchema = z.enum(['DAY', 'WEEK', 'MONTH']);
export type ListingPeriod = z.infer<typeof listingPeriodSchema>;

export const listingStatusSchema = z.enum(['ACTIVE', 'CLOSED', 'HIDDEN']);
export type ListingStatus = z.infer<typeof listingStatusSchema>;

const contactPhoneSchema = z
  .string()
  .trim()
  .min(8)
  .max(24)
  .regex(/^[+\d][\d\s()-]+$/, 'Номер телефона записан неверно');

export const listingInputSchema = z
  .object({
    kind: listingKindSchema,
    brand: z.string().trim().max(40).optional(),
    model: z.string().trim().max(40).optional(),
    year: z.number().int().min(1980).max(2100).optional(),
    /** Цена в драмах. У «ищу машину» может не быть. */
    price: z.number().int().min(0).max(100_000_000).optional(),
    pricePeriod: listingPeriodSchema.default('DAY'),
    terms: z.string().trim().min(10).max(2000),
    city: z.string().trim().max(60).optional(),
    contactTelegram: z.boolean().default(false),
    contactWhatsapp: contactPhoneSchema.optional(),
    contactPhone: contactPhoneSchema.optional(),
  })
  .refine((v) => v.contactTelegram || Boolean(v.contactWhatsapp) || Boolean(v.contactPhone), {
    // Объявление, по которому нельзя связаться, не нужно никому.
    message: 'Укажите хотя бы один способ связи',
    path: ['contactTelegram'],
  });
export type ListingInput = z.infer<typeof listingInputSchema>;

export const listingPhotoUploadSchema = z.object({
  /** Картинка в base64, без префикса data:. */
  base64: z.string().min(1).max(4_000_000),
  contentType: z.enum(['image/jpeg', 'image/png', 'image/webp']),
});
export type ListingPhotoUpload = z.infer<typeof listingPhotoUploadSchema>;

export const listingReportSchema = z.object({
  reason: z.string().trim().min(3).max(500),
});
export type ListingReportInput = z.infer<typeof listingReportSchema>;

export interface Listing {
  id: string;
  kind: ListingKind;
  status: ListingStatus;
  brand: string | null;
  model: string | null;
  year: number | null;
  price: number | null;
  pricePeriod: ListingPeriod;
  terms: string;
  city: string | null;
  photos: string[];
  contact: {
    /** Имя в Telegram без @; null, если автор его не открыл. */
    telegram: string | null;
    whatsapp: string | null;
    phone: string | null;
  };
  author: {
    firstName: string;
    /** Водитель парка — признак доверия, его видно в карточке. */
    isParkDriver: boolean;
  };
  createdAt: string;
  /** Своё объявление можно закрыть или удалить. */
  isMine: boolean;
}

export interface ListingsScreen {
  items: Listing[];
  /** Сколько всего подходит под запрос — чтобы показать «ещё 20». */
  total: number;
}
