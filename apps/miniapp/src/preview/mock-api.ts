/**
 * Предпросмотр интерфейса без сервера.
 *
 * Подменяет fetch заранее заготовленными ответами ровно того вида, который
 * описан в контрактах @artax/shared. Нужен, пока не поднята база: дизайн и
 * вёрстку можно смотреть и править, не запуская API и Postgres.
 *
 * В боевую сборку не попадает: подключается только из preview.html.
 */

import { CAR_CATALOG, mergeCarCatalog } from '@artax/shared';

const now = Date.now();

const money = {
  available: 42_500,
  breakdown: {
    fleetBalance: 51_300,
    pendingPayouts: 0,
    bonusesHeldInFleet: 3_800,
    rentReserve: 5_000,
  },
  fleetBalanceUpdatedAt: new Date(now - 4 * 60_000).toISOString(),
  fleetBalanceIsStale: false,
  bonusWallet: {
    granted: 3_500,
    waiting: [
      {
        id: 'b1',
        type: 'REFERRAL',
        amount: 4_200,
        progressCurrent: 37,
        progressTarget: 100,
        label: '',
      },
      {
        id: 'b2',
        type: 'NEWCOMER_GIFT',
        amount: 1_000,
        progressCurrent: 10,
        progressTarget: 10,
        label: '',
      },
    ],
    onBalance: [{ id: 'b3', type: 'REFERRAL', amount: 5_000, remaining: 3_800 }],
  },
  activePayout: null,
  payoutLimits: {
    min: 1_000,
    max: 42_500,
    quickAmounts: [10_000, 25_000],
    instantMax: 20_000,
    blockedReason: null,
  },
  failureMode: { enabled: false, bannerKey: null },
};

/**
 * ?entry=newcomer — новичок, пришедший по приглашению: получил 2000 ֏,
 * сделал несколько поездок, комиссии уже съели 600 ֏ бонуса.
 * На балансе Яндекса 5 200 ֏, из них 1 400 — остаток бонуса, вывести можно 3 800.
 */
const newcomerMoney = {
  ...money,
  available: 3_800,
  breakdown: { fleetBalance: 5_200, pendingPayouts: 0, bonusesHeldInFleet: 1_400, rentReserve: 0 },
  bonusWallet: { granted: 0, waiting: [], onBalance: [{ id: 'g1', type: 'NEWCOMER_GIFT', amount: 2_000, remaining: 1_400 }] },
  payoutLimits: { ...money.payoutLimits, max: 3_800 },
};

const history = {
  MONEY: [
    {
      id: 'l1',
      type: 'PAYOUT',
      amount: -25_000,
      createdAt: new Date(now - 2 * 86_400_000).toISOString(),
      comment: null,
      payout: { status: 'PAID', source: 'FLEET_BALANCE', minutesToPay: 14, rejectionReason: null },
      bonus: null,
    },
    {
      id: 'l2',
      type: 'RENT_PAYMENT',
      amount: -12_000,
      createdAt: new Date(now - 3 * 86_400_000).toISOString(),
      comment: 'Аренда за неделю',
      payout: null,
      bonus: null,
    },
    {
      id: 'l3',
      type: 'PAYOUT',
      amount: -15_000,
      createdAt: new Date(now - 6 * 86_400_000).toISOString(),
      comment: null,
      payout: { status: 'PAID', source: 'PARK_FUNDS', minutesToPay: 41, rejectionReason: null },
      bonus: null,
    },
  ],
  BONUS: [
    {
      id: 'b-l1',
      type: 'BONUS_GRANT',
      amount: 3_500,
      createdAt: new Date(now - 86_400_000).toISOString(),
      comment: null,
      payout: null,
      bonus: { type: 'RATING', status: 'GRANTED', reason: null },
    },
    {
      id: 'b-l2',
      type: 'BONUS_TRANSFER_TO_FLEET',
      amount: 1_000,
      createdAt: new Date(now - 9 * 86_400_000).toISOString(),
      comment: null,
      bonus: { type: 'NEWCOMER_GIFT', status: 'TRANSFERRED', reason: null },
      payout: null,
    },
  ],
};

// Язык демо: по умолчанию английский, ?lang=ru или ?lang=hy — другой.
const langParam = new URLSearchParams(location.search).get('lang');
export const demoLocale = langParam === 'ru' || langParam === 'hy' ? langParam : 'en';

const profile = {
  id: 'd1',
  firstName: 'Aram',
  lastName: 'Hakobyan',
  status: 'ACTIVE',
  hiredAt: new Date(now - 120 * 86_400_000).toISOString(),
  referralCode: 'AB12CD',
  locale: demoLocale,
  car: { brand: 'Toyota', model: 'Camry', year: 2016, plate: '34SS123' },
  payoutAccount: { masked: '•••• 3456', provider: 'IDRAM' },
  notifications: [],
  operatorPhone: '+374 41 123456',
};

/**
 * Какой экран показать, решает сервер полем entry. В предпросмотре его можно
 * выбрать адресом: preview.html?entry=onboarding — путь новичка,
 * ?entry=guest — человек со стороны, которого нет в парке,
 * ?entry=web — сайт в браузере: вход по номеру с кодом от бота,
 * ?entry=newcomer — новичок по приглашению: 2000 ֏ бонуса на балансе, часть уже съели комиссии,
 * без параметра — главный экран водителя.
 */
const entryParam = new URLSearchParams(location.search).get('entry');
const entry =
  entryParam === 'onboarding'
    ? 'ONBOARDING'
    : entryParam === 'owner'
      ? 'CAR_OWNER_HOME'
      : entryParam === 'guest'
        ? 'GUEST'
        : 'DRIVER_HOME';

const session = {
  id: 'u1',
  roles: ['DRIVER'],
  locale: demoLocale,
  firstName: 'Aram',
  lastName: 'Hakobyan',
  entry,
  entryReason: null,
  phoneVerified: false,
  phone: '+37477123456',
  hasRentContract: true,
  pendingReferralCode: 'AB12CD',
};

const registered = { ...session, entry: 'REGISTRATION_PENDING' };

const periodStart = new Date(now - 3 * 86_400_000);
const periodEnd = new Date(now + 4 * 86_400_000);

const rent = {
  contract: {
    id: 'rc1',
    car: { brand: 'Toyota', model: 'Camry', year: 2016, plate: '34SS123' },
    ownerName: 'Գևորգ Պետրոսյան',
    amount: 35_000,
    period: 'WEEK' as const,
    startsAt: new Date(now - 60 * 86_400_000).toISOString(),
    endsAt: null,
  },
  current: {
    invoiceId: 'ri1',
    periodStart: periodStart.toISOString(),
    periodEnd: periodEnd.toISOString(),
    dueAt: new Date(now + 86_400_000).toISOString(),
    amountDue: 35_000,
    amountPaid: 15_000,
    earned: 41_200,
    enough: true,
    isOverdue: false,
  },
  debt: 0,
  payableNow: 20_000,
  payments: [
    {
      id: 'rp1',
      amount: 15_000,
      paidAt: new Date(now - 2 * 86_400_000).toISOString(),
      periodStart: periodStart.toISOString(),
    },
    {
      id: 'rp2',
      amount: 35_000,
      paidAt: new Date(now - 9 * 86_400_000).toISOString(),
      periodStart: new Date(now - 10 * 86_400_000).toISOString(),
    },
  ],
};

const ownerOverview = {
  cars: [
    {
      carId: 'c1',
      brand: 'Toyota',
      model: 'Camry',
      year: 2016,
      plate: '34SS123',
      driver: { id: 'd1', name: 'Հակոբյան Արամ', onLineToday: true },
      contract: {
        id: 'rc1',
        amount: 35_000,
        period: 'WEEK' as const,
        accrued: 140_000,
        paid: 120_000,
        debt: 20_000,
        nextDueAt: new Date(now + 86_400_000).toISOString(),
      },
      quality: { avgRating: 4.87, complaints: 1, orders: 212 },
    },
    {
      carId: 'c2',
      brand: 'Hyundai',
      model: 'Elantra',
      year: 2018,
      plate: '38PP901',
      driver: null,
      contract: null,
      quality: { avgRating: null, complaints: 0, orders: 0 },
    },
  ],
  pendingPayout: 118_800,
  payouts: [
    {
      id: 'op1',
      amount: 101_500,
      parkFee: 3_500,
      status: 'PAID',
      paidAt: new Date(now - 7 * 86_400_000).toISOString(),
      periodStart: new Date(now - 21 * 86_400_000).toISOString(),
      periodEnd: new Date(now - 8 * 86_400_000).toISOString(),
    },
  ],
};

const ownerDays = {
  days: Array.from({ length: 7 }, (_, i) => {
    const date = new Date(now - i * 86_400_000);
    const onLine = i !== 3;
    return {
      date: date.toISOString(),
      onLine,
      onlineMinutes: onLine ? 420 + i * 17 : 0,
      ordersCount: onLine ? 18 + i : 0,
      avgRating: onLine ? 4.8 + (i % 3) * 0.05 : null,
    };
  }),
};

const DAY = 86_400_000;
/** Друг, подключённый daysAgo дней назад: процент идёт год. */
const since = (daysAgo: number) => ({
  startedAt: new Date(now - daysAgo * DAY).toISOString(),
  until: new Date(now + (365 - daysAgo) * DAY).toISOString(),
});

const friends = {
  code: 'AB12CD',
  botUsername: 'artax_demo_bot',
  rules: { percent: 1, periodDays: 365, giftAmount: 2_000, nextPayoutAt: '2026-11-30T20:00:00.000Z' },
  counters: { invited: 6, onLine: 4, earned: 38_600, claimable: 3_150 },
  friends: [
    { id: 'r1', name: 'Դավիթ Ս.', status: 'ON_LINE', ordersCounted: 412, accruedBonus: 4_200, ...since(120) },
    { id: 'r2', name: 'Գոռ Մ.', status: 'REWARDED', ordersCounted: 1_380, accruedBonus: 12_400, ...since(365) },
    { id: 'r3', name: 'Նարեկ Հ.', status: 'BLOCKED', ordersCounted: 12, accruedBonus: 115, ...since(9) },
    { id: 'r4', name: 'Տիգրան Ա.', status: 'REGISTERING', ordersCounted: 0, accruedBonus: 0, ...since(1) },
  ],
};

/** Рейтинг: мок отвечает на выбранную номинацию, чтобы переключатели работали. */
function ratingFor(url: string) {
  const params = new URLSearchParams(url.split('?')[1] ?? '');
  const nomination = params.get('nomination') ?? 'MOST_ORDERS';
  const league = params.get('league') ?? 'FULL_DAY';

  const people = [
    { driverId: 'd2', name: 'Վահե Գ.', orders: 94, avgRating: 4.93, complaints: 0 },
    { driverId: 'd1', name: 'Արամ Հ.', orders: 81, avgRating: 4.88, complaints: 0 },
    { driverId: 'd7', name: 'Տիգրան Ա.', orders: 77, avgRating: 4.71, complaints: 1 },
    { driverId: 'd4', name: 'Գոռ Մ.', orders: 63, avgRating: 4.9, complaints: 0 },
    { driverId: 'd5', name: 'Դավիթ Ս.', orders: 48, avgRating: 4.85, complaints: 0 },
  ];

  const byNomination =
    nomination === 'BEST_RATING'
      ? [...people].sort((a, b) => b.avgRating - a.avgRating)
      : people;

  const rows = byNomination.map((p, i) => ({
    ...p,
    place: i + 1,
    metric: nomination === 'BEST_RATING' ? p.avgRating : nomination === 'GROWTH' ? 50 - i * 8 : p.orders,
  }));

  const rewards = { first: 15_000, second: 10_000, third: 5_000 };

  return {
    nomination,
    league: nomination === 'MOST_ORDERS' ? league : null,
    nominations: ['MOST_ORDERS', 'BEST_RATING', 'NEWCOMER', 'GROWTH'],
    leagues: nomination === 'MOST_ORDERS' ? ['FULL_DAY', 'PART_TIME'] : [],
    periodEndsAt: new Date(now + 2 * 86_400_000 + 5 * 3_600_000).toISOString(),
    rewards,
    podium: rows.slice(0, 3).map((r) => ({
      ...r,
      // Третий — с жалобой: видно, что награда не начисляется даже в топе.
      awardEligible: r.complaints === 0,
      skipReason: r.complaints > 0 ? 'Жалоба за неделю' : null,
      award: r.complaints === 0 ? [rewards.first, rewards.second, rewards.third][r.place - 1] ?? 0 : 0,
    })),
    standings: rows,
    me: {
      place: 5,
      metric: nomination === 'BEST_RATING' ? 4.85 : 48,
      orders: 48,
      avgRating: 4.85,
      awardEligible: true,
      skipReason: null,
    },
    hint: nomination === 'MOST_ORDERS' ? { targetPlace: 3, ordersNeeded: 30 } : null,
  };
}

const ratingArchive = {
  awards: [
    {
      id: 'ra1',
      nomination: 'MOST_ORDERS',
      league: 'FULL_DAY',
      place: 2,
      metric: 88,
      awardAmount: 10_000,
      approvedAt: new Date(now - 6 * 86_400_000).toISOString(),
      skipReason: null,
      bonusStatus: 'TRANSFERRED',
      periodStart: new Date(now - 13 * 86_400_000).toISOString(),
      periodEnd: new Date(now - 6 * 86_400_000).toISOString(),
    },
    {
      id: 'ra2',
      nomination: 'BEST_RATING',
      league: null,
      place: 3,
      metric: 4.91,
      awardAmount: 0,
      approvedAt: null,
      skipReason: 'Жалоба за неделю',
      bonusStatus: null,
      periodStart: new Date(now - 20 * 86_400_000).toISOString(),
      periodEnd: new Date(now - 13 * 86_400_000).toISOString(),
    },
  ],
};

/** Гонка месяца: водитель приглашён и ещё не ответил. */
const race = {
  raceId: 'race1',
  month: new Date(now - 25 * 86_400_000).toISOString(),
  heldAt: new Date(now + 9 * 86_400_000).toISOString(),
  place: 'Картинг-центр «Арарат», Ереван',
  videoUrl: null,
  isFinal: false,
  champion: 'Գոռ Մ.',
  isChampion: false,
  qualified: ['Վահե Գ.', 'Գոռ Մ.', 'Դավիթ Ս.'],
  seatsTaken: 3,
  seatsTotal: 12,
  myInvite: {
    status: 'INVITED',
    expiresAt: new Date(now + 2 * 86_400_000).toISOString(),
    queueOrder: 4,
  },
  qualification: null,
};

const raceBadges = [{ month: new Date(now - 60 * 86_400_000).toISOString(), isFinal: false }];


/** Доска объявлений: снимки обычных машин, какие и сдают в парке. */
const listings = [
  {
    id: 'l1',
    kind: 'OFFER',
    status: 'ACTIVE',
    brand: 'Hyundai',
    model: 'Accent',
    year: 2019,
    price: 15_000,
    pricePeriod: 'DAY',
    terms: 'Залог 100 000 ֏. Мойка и мелкий ремонт на водителе, страховка на мне. Свободна с понедельника.',
    city: 'Երևան',
    photos: ['https://images.unsplash.com/photo-1619767886558-efdc259cde1a?w=640'],
    contact: { telegram: 'artax_demo', whatsapp: '+374 77 123456', phone: '+374 77 123456' },
    author: { firstName: 'Արամ', isParkDriver: true },
    createdAt: new Date(now - 3 * 3600_000).toISOString(),
    isMine: false,
  },
  {
    id: 'l2',
    kind: 'OFFER',
    status: 'ACTIVE',
    brand: 'Volkswagen',
    model: 'Polo',
    year: 2018,
    price: 90_000,
    pricePeriod: 'WEEK',
    terms: 'Газ и бензин. Техобслуживание на мне, мойка на водителе. Отдам на длительный срок.',
    city: 'Գյումրի',
    photos: ['https://images.unsplash.com/photo-1541899481282-d53bffe3c35d?w=640'],
    contact: { telegram: 'artax_demo', whatsapp: '+374 93 118822', phone: '+374 93 118822' },
    author: { firstName: 'Գոռ', isParkDriver: true },
    createdAt: new Date(now - 9 * 3600_000).toISOString(),
    isMine: true,
  },
];

const wanted = [
  {
    ...listings[1],
    id: 'w1',
    kind: 'WANTED',
    brand: null,
    model: null,
    year: null,
    price: 12_000,
    pricePeriod: 'DAY',
    photos: [],
    city: 'Երևան',
    terms: 'Ищу машину на смену, стаж 6 лет, работаю в парке. Аккуратен, без аварий.',
    isMine: false,
    author: { firstName: 'Սուրեն', isParkDriver: true },
  },
];

const routes: Array<[RegExp, (url: string) => unknown]> = [
  [/\/api\/race\/badges$/, () => raceBadges],
  [/\/api\/race\/respond$/, () => ({ status: 'ACCEPTED' })],
  [/\/api\/race$/, () => race],
  [/\/api\/rating\/archive$/, () => ratingArchive],
  [/\/api\/rating/, (url) => ratingFor(url)],
  [/\/api\/referrals\/me$/, () => friends],
  [/\/api\/rent\/pay$/, () => ({ id: 'rp-new', amount: 20_000, paid: true })],
  [/\/api\/rent$/, () => rent],
  [/\/api\/owner\/overview$/, () => ownerOverview],
  [/\/api\/owner\/cars\/[^/]+\/days/, () => ownerDays],
  [/\/api\/auth\/telegram$/, () => ({ token: 'preview', user: session })],
  [/\/api\/auth\/refresh$/, () => ({ token: 'preview', user: session })],
  [/\/api\/auth\/web\/request-code$/, () => ({ sent: true })],
  [/\/api\/auth\/web\/verify$/, () => ({ token: 'preview', user: session })],
  [/\/api\/auth\/me$/, () => session],
  [/\/api\/auth\/registration$/, () => registered],
  [/\/api\/driver\/car$/, () => ({ ok: true })],
  [/\/api\/auth\/car-catalog$/, () => mergeCarCatalog(CAR_CATALOG, [{ brand: 'Hongqi', model: 'E-QM5' }])],
  [/\/api\/auth\/request-phone$/, () => ({ sent: true })],
  [/\/api\/auth\/locale$/, () => ({ ok: true })],
  [/\/api\/money$/, () => (entryParam === 'newcomer' ? newcomerMoney : money)],
  [/\/api\/driver\/profile$/, () => profile],
  [
    /\/api\/driver\/history\?wallet=BONUS$/,
    () => history.BONUS,
  ],
  [/\/api\/driver\/history/, () => history.MONEY],
  // Предпросмотр показывает автовыплату: деньги ушли сразу, без оператора.
  [/\/api\/payouts$/, () => ({ id: 'new', amount: 15_000, status: 'PAID' })],
  [/\/api\/listings\/mine$/, () => listings.filter((l) => l.isMine)],
  [
    /\/api\/listings\?kind=WANTED/,
    () => ({ items: wanted, total: wanted.length }),
  ],
  [
    /\/api\/listings\?kind=/,
    () => ({ items: listings, total: listings.length }),
  ],
  [
    /\/api\/listings\/[^/?]+$/,
    (url: string) => {
      const id = url.split('/').pop() as string;
      return [...listings, ...wanted].find((l) => l.id === id) ?? listings[0];
    },
  ],
];

/**
 * Предпросмотр открывают в обычном браузере, а приложение отличает Telegram
 * по initData. Подставляем её, кроме ?entry=web — там нужен именно сайт.
 */
export function installMockTelegram(): void {
  if (entryParam === 'web') {
    try {
      localStorage.removeItem('artax.token');
    } catch {
      /* без хранилища */
    }
    return;
  }
  const w = window as unknown as { Telegram?: { WebApp?: Record<string, unknown> } };
  w.Telegram = {
    WebApp: { initData: 'preview', initDataUnsafe: {}, ready() {}, expand() {}, ...(w.Telegram?.WebApp ?? {}) },
  };
  (w.Telegram.WebApp as Record<string, unknown>).initData = 'preview';
}

export function installMockApi(): void {
  window.fetch = async (input: RequestInfo | URL): Promise<Response> => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
    const route = routes.find(([pattern]) => pattern.test(url));

    // Небольшая задержка, чтобы были видны состояния загрузки.
    await new Promise((r) => setTimeout(r, 120));

    if (!route) {
      return new Response(JSON.stringify({ code: 'NOT_FOUND', message: url }), { status: 404 });
    }
    return new Response(JSON.stringify(route[1](url)), {
      status: 200,
      headers: { 'Content-Type': 'application/json' },
    });
  };
}
