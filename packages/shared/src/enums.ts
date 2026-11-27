/**
 * Доменные перечисления. Повторяются в schema.prisma — менять нужно в обоих местах.
 * Тексты для интерфейса здесь не живут: они в locales/*.json (раздел 10 ТЗ).
 */

/** Роли. Один человек может быть одновременно водителем и владельцем машины. */
export const Role = {
  DRIVER: 'DRIVER',
  CAR_OWNER: 'CAR_OWNER',
  OPERATOR: 'OPERATOR',
  PARK_OWNER: 'PARK_OWNER',
} as const;
export type Role = (typeof Role)[keyof typeof Role];

export const Locale = { HY: 'hy', RU: 'ru', EN: 'en' } as const;
export type Locale = (typeof Locale)[keyof typeof Locale];
export const LOCALES: Locale[] = ['hy', 'ru', 'en'];
export const DEFAULT_LOCALE: Locale = 'hy';

/** Состояние водителя в системе парка. */
export const DriverStatus = {
  /** Анкета подана, оператор ещё не проверил. */
  PENDING_REVIEW: 'PENDING_REVIEW',
  /** Оператор вернул анкету с причиной. */
  NEEDS_FIX: 'NEEDS_FIX',
  /** Ждёт звонка оператора для привязки Telegram. */
  PENDING_LINK: 'PENDING_LINK',
  /** Подключён во Fleet, работает. */
  ACTIVE: 'ACTIVE',
  /** Временно заблокирован парком. */
  BLOCKED: 'BLOCKED',
  /** Уволен (во Fleet неактивен). Профиль храним: нужен для проверки рефералов. */
  FIRED: 'FIRED',
} as const;
export type DriverStatus = (typeof DriverStatus)[keyof typeof DriverStatus];

/** Анкета нового водителя и заявка «Привязать Telegram». */
export const ApplicationKind = {
  REGISTRATION: 'REGISTRATION',
  TELEGRAM_LINK: 'TELEGRAM_LINK',
} as const;
export type ApplicationKind = (typeof ApplicationKind)[keyof typeof ApplicationKind];

export const ApplicationStatus = {
  PENDING: 'PENDING',
  NEEDS_FIX: 'NEEDS_FIX',
  APPROVED: 'APPROVED',
  REJECTED: 'REJECTED',
} as const;
export type ApplicationStatus = (typeof ApplicationStatus)[keyof typeof ApplicationStatus];

/** Статусы заявки на выплату (раздел 4 ТЗ). */
export const PayoutStatus = {
  NEW: 'NEW',
  IN_PROGRESS: 'IN_PROGRESS',
  PAID: 'PAID',
  REJECTED: 'REJECTED',
} as const;
export type PayoutStatus = (typeof PayoutStatus)[keyof typeof PayoutStatus];

/** Откуда ушли деньги: с баланса во Fleet или из средств парка (режим сбоя). */
export const PayoutSource = {
  FLEET_BALANCE: 'FLEET_BALANCE',
  PARK_FUNDS: 'PARK_FUNDS',
} as const;
export type PayoutSource = (typeof PayoutSource)[keyof typeof PayoutSource];

/** Способ перевода. На старте — manual (раздел 4 ТЗ), idram включается настройкой. */
export const PayoutMethod = {
  MANUAL_IDRAM: 'MANUAL_IDRAM',
  IDRAM_API: 'IDRAM_API',
} as const;
export type PayoutMethod = (typeof PayoutMethod)[keyof typeof PayoutMethod];

/** Статусы бонуса (раздел 5 ТЗ). */
export const BonusStatus = {
  WAITING_CONDITION: 'WAITING_CONDITION',
  ON_REVIEW: 'ON_REVIEW',
  GRANTED: 'GRANTED',
  TRANSFERRED: 'TRANSFERRED',
  CANCELLED: 'CANCELLED',
} as const;
export type BonusStatus = (typeof BonusStatus)[keyof typeof BonusStatus];

export const BonusType = {
  NEWCOMER_GIFT: 'NEWCOMER_GIFT',
  REFERRAL: 'REFERRAL',
  RATING: 'RATING',
  MANUAL: 'MANUAL',
} as const;
export type BonusType = (typeof BonusType)[keyof typeof BonusType];

/**
 * Что можно сделать с бонусом, когда он окажется во Fleet.
 * COMMISSION_ONLY — лежит на балансе Яндекс Про, но в «Доступно к выводу» не входит.
 */
export const BonusUsage = {
  COMMISSION_ONLY: 'COMMISSION_ONLY',
  WITHDRAWABLE: 'WITHDRAWABLE',
} as const;
export type BonusUsage = (typeof BonusUsage)[keyof typeof BonusUsage];

/** Движения по внутреннему журналу денег и бонусов. */
export const LedgerEntryType = {
  PAYOUT: 'PAYOUT',
  PAYOUT_REVERSAL: 'PAYOUT_REVERSAL',
  BONUS_GRANT: 'BONUS_GRANT',
  BONUS_TRANSFER_TO_FLEET: 'BONUS_TRANSFER_TO_FLEET',
  BONUS_CANCEL: 'BONUS_CANCEL',
  RENT_PAYMENT: 'RENT_PAYMENT',
  RENT_CHARGE: 'RENT_CHARGE',
  OWNER_PAYOUT: 'OWNER_PAYOUT',
  PARK_FUNDS_ADVANCE: 'PARK_FUNDS_ADVANCE',
  PARK_FUNDS_SETTLEMENT: 'PARK_FUNDS_SETTLEMENT',
  CORRECTION: 'CORRECTION',
} as const;
export type LedgerEntryType = (typeof LedgerEntryType)[keyof typeof LedgerEntryType];

/** Какой кошелёк затронут: реальные деньги или бонусы — они считаются раздельно. */
export const WalletKind = {
  MONEY: 'MONEY',
  BONUS: 'BONUS',
} as const;
export type WalletKind = (typeof WalletKind)[keyof typeof WalletKind];

/** Аренда (раздел 8 ТЗ). */
export const RentPeriod = { DAY: 'DAY', WEEK: 'WEEK' } as const;
export type RentPeriod = (typeof RentPeriod)[keyof typeof RentPeriod];

export const RentContractStatus = {
  DRAFT: 'DRAFT',
  ACTIVE: 'ACTIVE',
  FINISHED: 'FINISHED',
  CANCELLED: 'CANCELLED',
} as const;
export type RentContractStatus = (typeof RentContractStatus)[keyof typeof RentContractStatus];

export const RentInvoiceStatus = {
  OPEN: 'OPEN',
  PARTIALLY_PAID: 'PARTIALLY_PAID',
  PAID: 'PAID',
  OVERDUE: 'OVERDUE',
  WRITTEN_OFF: 'WRITTEN_OFF',
} as const;
export type RentInvoiceStatus = (typeof RentInvoiceStatus)[keyof typeof RentInvoiceStatus];

/** Фото машины при выдаче и возврате. */
export const HandoverKind = { PICKUP: 'PICKUP', RETURN: 'RETURN' } as const;
export type HandoverKind = (typeof HandoverKind)[keyof typeof HandoverKind];

/** Рейтинг (раздел 7 ТЗ). */
export const RatingNomination = {
  MOST_ORDERS: 'MOST_ORDERS',
  BEST_RATING: 'BEST_RATING',
  NEWCOMER: 'NEWCOMER',
  GROWTH: 'GROWTH',
  RECRUITER_OF_MONTH: 'RECRUITER_OF_MONTH',
} as const;
export type RatingNomination = (typeof RatingNomination)[keyof typeof RatingNomination];

export const League = { FULL_DAY: 'FULL_DAY', PART_TIME: 'PART_TIME' } as const;
export type League = (typeof League)[keyof typeof League];

export const RaceInviteStatus = {
  /** В резерве: отобран, но приглашение пока не отправлено. */
  QUEUED: 'QUEUED',
  INVITED: 'INVITED',
  ACCEPTED: 'ACCEPTED',
  DECLINED: 'DECLINED',
  EXPIRED: 'EXPIRED',
} as const;
export type RaceInviteStatus = (typeof RaceInviteStatus)[keyof typeof RaceInviteStatus];

/** Рефералы (раздел 6 ТЗ). */
export const ReferralStatus = {
  REGISTERING: 'REGISTERING',
  ON_LINE: 'ON_LINE',
  CONDITION_MET: 'CONDITION_MET',
  REWARDED: 'REWARDED',
  EXPIRED: 'EXPIRED',
  BLOCKED: 'BLOCKED',
} as const;
export type ReferralStatus = (typeof ReferralStatus)[keyof typeof ReferralStatus];

/** Признаки накрутки, которые подсвечиваются оператору. */
export const FraudFlag = {
  LICENSE_MATCH_EXISTING_DRIVER: 'LICENSE_MATCH_EXISTING_DRIVER',
  PHONE_MATCH_EXISTING_DRIVER: 'PHONE_MATCH_EXISTING_DRIVER',
  PLATE_MATCH_EXISTING_DRIVER: 'PLATE_MATCH_EXISTING_DRIVER',
  LICENSE_MATCH_REFERRER: 'LICENSE_MATCH_REFERRER',
  PHONE_MATCH_REFERRER: 'PHONE_MATCH_REFERRER',
  PAYOUT_ACCOUNT_MATCH_REFERRER: 'PAYOUT_ACCOUNT_MATCH_REFERRER',
  CAR_MATCH_REFERRER: 'CAR_MATCH_REFERRER',
} as const;
export type FraudFlag = (typeof FraudFlag)[keyof typeof FraudFlag];

/** Уведомления (раздел 10 ТЗ). Про деньги и аренду отключить нельзя. */
export const NotificationTopic = {
  MONEY: 'MONEY',
  RENT: 'RENT',
  BONUS: 'BONUS',
  REFERRAL: 'REFERRAL',
  RATING: 'RATING',
  RACE: 'RACE',
  SYSTEM: 'SYSTEM',
  BROADCAST: 'BROADCAST',
} as const;
export type NotificationTopic = (typeof NotificationTopic)[keyof typeof NotificationTopic];

/** Темы, которые водитель не может отключить. */
export const MANDATORY_TOPICS: NotificationTopic[] = ['MONEY', 'RENT'];
