/**
 * Предпросмотр админки без сервера: fetch подменяется демо-ответами того же
 * вида, что отдаёт API. Подключается только из preview.html.
 */
import { SETTINGS } from '@artax/shared';

const now = Date.now();

const payouts = {
  items: [
    {
      id: 'p1',
      amount: 25_000,
      status: 'NEW',
      source: 'FLEET_BALANCE',
      createdAt: new Date(now - 6 * 60_000).toISOString(),
      driver: {
        id: 'd1',
        firstName: 'Արամ',
        lastName: 'Հակոբյան',
        phone: '37477100001',
        lastBalance: 42_500,
      },
      payoutAccount: { accountMasked: '•••• 3456', provider: 'IDRAM' },
    },
    {
      id: 'p2',
      amount: 10_000,
      status: 'IN_PROGRESS',
      source: 'FLEET_BALANCE',
      createdAt: new Date(now - 22 * 60_000).toISOString(),
      driver: {
        id: 'd2',
        firstName: 'Վահե',
        lastName: 'Գրիգորյան',
        phone: '37477100002',
        lastBalance: 12_000,
      },
      payoutAccount: { accountMasked: '•••• 8821', provider: 'IDRAM' },
    },
    {
      id: 'p3',
      amount: 8_000,
      status: 'NEW',
      source: 'PARK_FUNDS',
      createdAt: new Date(now - 51 * 60_000).toISOString(),
      driver: {
        id: 'd3',
        firstName: 'Սուրեն',
        lastName: 'Մկրտչյան',
        phone: '37477100003',
        lastBalance: 9_400,
      },
      payoutAccount: { accountMasked: '•••• 1170', provider: 'IDRAM' },
    },
  ],
  today: { amount: 148_000, count: 9 },
};

const applications = [
  {
    id: 'a1',
    kind: 'REGISTRATION',
    status: 'PENDING',
    createdAt: new Date(now - 40 * 60_000).toISOString(),
    user: { id: 'u5', firstName: 'Davit', lastName: 'S.', telegramUsername: 'davit_s' },
    claimedPhone: null,
    claimedPlate: null,
    reason: null,
    callConfirmedAt: null,
    payload: {
      firstName: 'Դավիթ',
      lastName: 'Սարգսյան',
      middleName: null,
      phone: '37477100044',
      telegramPhone: '37455100044',
      licenseNumber: 'AB123456',
      licenseCountry: 'ARM',
      licenseIssuedAt: '2018-05-01',
      licenseExpiresAt: '2032-05-01',
      car: {
        brand: 'Toyota',
        model: 'Prius',
        year: 2015,
        color: 'white',
        plate: '34SS123',
        vin: 'JTDKN3DU0F0123456',
        sts: '12AB345678',
      },
      referralCode: 'AB12CD',
    },
  },
  {
    id: 'a2',
    kind: 'TELEGRAM_LINK',
    status: 'PENDING',
    createdAt: new Date(now - 90 * 60_000).toISOString(),
    user: { id: 'u6', firstName: 'Gor', lastName: null, telegramUsername: 'gor_am' },
    claimedPhone: '37477100077',
    claimedPlate: '39RR555',
    reason: null,
    callConfirmedAt: null,
    payload: {},
  },
];

const audit = [
  {
    id: 'au1',
    at: new Date(now - 5 * 60_000).toISOString(),
    actorType: 'ADMIN',
    actorName: 'Владелец парка',
    action: 'PAYOUT_PAID',
    entityType: 'Payout',
    entityId: 'p0',
    summary: 'Выплачено 25 000 ֏',
    reason: null,
  },
  {
    id: 'au2',
    at: new Date(now - 65 * 60_000).toISOString(),
    actorType: 'ADMIN',
    actorName: 'Оператор Ани',
    action: 'PAYOUT_ACCOUNT_CHANGED',
    entityType: 'PayoutAccount',
    entityId: 'pa3',
    summary: 'Реквизиты водителя изменены на •••• 1170',
    reason: 'Позвонил, подтвердил смену кошелька',
  },
  {
    id: 'au3',
    at: new Date(now - 180 * 60_000).toISOString(),
    actorType: 'DRIVER',
    actorName: null,
    action: 'PAYOUT_REQUESTED',
    entityType: 'Payout',
    entityId: 'p1',
    summary: 'Заявка на выплату 25 000 ֏',
    reason: null,
  },
];

const fleet = {
  provider: 'mock',
  minutesSinceLastSuccess: 1,
  capabilities: [
    { method: 'listDrivers', purpose: 'Вход, проверка рефералов, стаж', requirement: 'required', available: true },
    { method: 'getBalances', purpose: 'Доступно к выводу', requirement: 'required', available: true },
    { method: 'listOrders', purpose: 'Рейтинг, рефералы, шкала аренды', requirement: 'required', available: true },
    {
      method: 'chargeDriver / creditDriver',
      purpose: 'Выплаты, аренда, бонусы',
      requirement: 'required',
      available: 'unknown',
      note: 'Проверяется вручную одной тестовой транзакцией — см. docs/fleet-api-check.md',
    },
    {
      method: 'listWorkTime',
      purpose: 'Кабинет владельца машины, лиги рейтинга',
      requirement: 'optional',
      available: 'unknown',
      note: 'Метод не подтверждён документацией — нужен ответ Яндекса или отчёт файлом',
    },
  ],
};

const settings = SETTINGS.map((s) => ({ ...s, value: s.default }));

const rentOwners = [
  {
    id: 'o1',
    fullName: 'Գևորգ Պետրոսյան',
    phone: '37477200001',
    note: null,
    linked: true,
    cars: [{ id: 'c1', plate: '34SS123', brand: 'Toyota', model: 'Camry' }],
    pendingPayout: 118_800,
  },
  {
    id: 'o2',
    fullName: 'Անի Խաչատրյան',
    phone: '37477200002',
    note: 'Две машины, звонить после 18:00',
    linked: false,
    cars: [{ id: 'c2', plate: '38PP901', brand: 'Hyundai', model: 'Elantra' }],
    pendingPayout: 0,
  },
];

const rentCars = [
  {
    id: 'c1',
    brand: 'Toyota',
    model: 'Camry',
    year: 2016,
    plate: '34SS123',
    owner: { id: 'o1', fullName: 'Գևորգ Պետրոսյան' },
    rentContracts: [{ id: 'rc1' }],
  },
  {
    id: 'c2',
    brand: 'Hyundai',
    model: 'Elantra',
    year: 2018,
    plate: '38PP901',
    owner: { id: 'o2', fullName: 'Անի Խաչատրյան' },
    rentContracts: [],
  },
];

const rentContracts = [
  {
    id: 'rc1',
    amount: 35_000,
    period: 'WEEK',
    status: 'ACTIVE',
    startsAt: new Date(now - 60 * 86_400_000).toISOString(),
    parkPercentBp: null,
    car: { plate: '34SS123', brand: 'Toyota', model: 'Camry' },
    owner: { fullName: 'Գևորգ Պետրոսյան' },
    driver: { id: 'd1', firstName: 'Արամ', lastName: 'Հակոբյան', phone: '37477100001' },
    invoices: [
      { amountDue: 35_000, amountPaid: 35_000, dueAt: new Date(now - 7 * 86_400_000).toISOString(), status: 'PAID' },
      { amountDue: 35_000, amountPaid: 15_000, dueAt: new Date(now + 86_400_000).toISOString(), status: 'PARTIALLY_PAID' },
    ],
  },
];

const rentDebts = [
  {
    invoiceId: 'ri0',
    contractId: 'rc1',
    plate: '34SS123',
    ownerName: 'Գևորգ Պետրոսյան',
    driverName: 'Հակոբյան Արամ',
    driverPhone: '37477100001',
    amountLeft: 20_000,
    dueAt: new Date(now - 2 * 86_400_000).toISOString(),
    daysOverdue: 2,
  },
];

const driversList = [
  {
    id: 'd1',
    firstName: 'Արթուր',
    lastName: 'Յարոմիշյան',
    phone: '37477100001',
    loginPhone: '37455100001',
    status: 'ACTIVE',
    car: { brand: 'Jeep', model: 'Grand Cherokee', plate: '35XX123' },
    user: { telegramUsername: 'artur', firstName: 'Artur', phone: '37455100001' },
    payoutAccounts: [{ accountMasked: '•••• 3456' }],
  },
  {
    id: 'd2',
    firstName: 'Վահե',
    lastName: 'Գրիգորյան',
    phone: '37477100002',
    loginPhone: null,
    status: 'ACTIVE',
    car: null,
    user: null,
    payoutAccounts: [{ accountMasked: '•••• 8821' }],
  },
];

const referrals = [
  {
    id: 'rf1',
    status: 'BLOCKED',
    code: 'AB12CD',
    ordersCounted: 12,
    ordersTarget: 100,
    accruedBonus: 1_150,
    fraudFlags: ['PHONE_MATCH_EXISTING_DRIVER', 'CAR_MATCH_REFERRER'],
    blockedReason: 'Совпадения данных — нужна проверка оператором',
    startedAt: new Date(now - 12 * 86_400_000).toISOString(),
    expiresAt: new Date(now + 78 * 86_400_000).toISOString(),
    referrer: {
      id: 'd1',
      firstName: 'Արամ',
      lastName: 'Հակոբյան',
      phone: '37477100001',
      referralCode: 'AB12CD',
    },
    friend: {
      id: 'd9',
      firstName: 'Նարեկ',
      lastName: 'Հովհաննիսյան',
      phone: '37477100001',
      status: 'ACTIVE',
    },
    bonuses: [],
  },
  {
    id: 'rf2',
    status: 'ON_LINE',
    code: 'AB12CD',
    ordersCounted: 37,
    ordersTarget: 100,
    accruedBonus: 4_200,
    fraudFlags: [],
    blockedReason: null,
    startedAt: new Date(now - 30 * 86_400_000).toISOString(),
    expiresAt: new Date(now + 60 * 86_400_000).toISOString(),
    referrer: {
      id: 'd1',
      firstName: 'Արամ',
      lastName: 'Հակոբյան',
      phone: '37477100001',
      referralCode: 'AB12CD',
    },
    friend: { id: 'd5', firstName: 'Դավիթ', lastName: 'Սարգսյան', phone: '37477100044', status: 'ACTIVE' },
    bonuses: [{ id: 'b9', amount: 1_000, status: 'TRANSFERRED', type: 'NEWCOMER_GIFT' }],
  },
];

const bonuses = [
  {
    id: 'b1',
    type: 'REFERRAL',
    status: 'ON_REVIEW',
    usage: 'WITHDRAWABLE',
    amount: 12_400,
    reason: 'Комиссия парка с первых 100 заказов друга',
    progressCurrent: 100,
    progressTarget: 100,
    createdAt: new Date(now - 3_600_000).toISOString(),
    driver: { id: 'd1', firstName: 'Արամ', lastName: 'Հակոբյան', phone: '37477100001' },
    referral: { fraudFlags: [], friend: { firstName: 'Գոռ', lastName: 'Մկրտչյան' } },
  },
  {
    id: 'b2',
    type: 'NEWCOMER_GIFT',
    status: 'ON_REVIEW',
    usage: 'COMMISSION_ONLY',
    amount: 1_000,
    reason: 'Подарок новичку за первые заказы',
    progressCurrent: 10,
    progressTarget: 10,
    createdAt: new Date(now - 7_200_000).toISOString(),
    driver: { id: 'd9', firstName: 'Նարեկ', lastName: 'Հովհաննիսյան', phone: '37477100001' },
    referral: {
      fraudFlags: ['PHONE_MATCH_EXISTING_DRIVER'],
      friend: { firstName: 'Նարեկ', lastName: 'Հովհաննիսյան' },
    },
  },
];

const ratingPeriods = [
  {
    id: 'p1',
    type: 'WEEK',
    startsAt: new Date(now - 7 * 86_400_000).toISOString(),
    endsAt: new Date(now).toISOString(),
    finalizedAt: new Date(now).toISOString(),
    _count: { results: 24 },
  },
  {
    id: 'p2',
    type: 'WEEK',
    startsAt: new Date(now - 14 * 86_400_000).toISOString(),
    endsAt: new Date(now - 7 * 86_400_000).toISOString(),
    finalizedAt: new Date(now - 7 * 86_400_000).toISOString(),
    _count: { results: 22 },
  },
];

const ratingResults = [
  {
    id: 'rr1',
    nomination: 'MOST_ORDERS',
    league: 'FULL_DAY',
    place: 1,
    metric: 94,
    awardAmount: 15_000,
    skipReason: null,
    approvedAt: null,
    driver: { id: 'd2', firstName: 'Վահե', lastName: 'Գրիգորյան', phone: '37477100002' },
    bonus: { id: 'b5', status: 'ON_REVIEW', amount: 15_000 },
  },
  {
    id: 'rr2',
    nomination: 'MOST_ORDERS',
    league: 'FULL_DAY',
    place: 2,
    metric: 81,
    awardAmount: 10_000,
    skipReason: null,
    approvedAt: new Date(now - 3_600_000).toISOString(),
    driver: { id: 'd1', firstName: 'Արամ', lastName: 'Հակոբյան', phone: '37477100001' },
    bonus: { id: 'b6', status: 'TRANSFERRED', amount: 10_000 },
  },
  {
    id: 'rr3',
    nomination: 'MOST_ORDERS',
    league: 'FULL_DAY',
    place: 3,
    metric: 77,
    awardAmount: 0,
    skipReason: 'Жалоба за неделю',
    approvedAt: null,
    driver: { id: 'd7', firstName: 'Տիգրան', lastName: 'Ավետիսյան', phone: '37477100007' },
    bonus: null,
  },
  {
    id: 'rr4',
    nomination: 'BEST_RATING',
    league: null,
    place: 1,
    metric: 4.93,
    awardAmount: 15_000,
    skipReason: null,
    approvedAt: null,
    driver: { id: 'd2', firstName: 'Վահե', lastName: 'Գրիգորյան', phone: '37477100002' },
    bonus: { id: 'b7', status: 'ON_REVIEW', amount: 15_000 },
  },
];

const races = [
  {
    id: 'race1',
    month: new Date(now - 25 * 86_400_000).toISOString(),
    heldAt: new Date(now + 9 * 86_400_000).toISOString(),
    place: 'Картинг-центр «Арарат», Ереван',
    videoUrl: null,
    isFinal: false,
    winner: null,
    invites: [
      {
        id: 'i1',
        status: 'ACCEPTED',
        queueOrder: 1,
        consentAt: new Date(now - 2 * 86_400_000).toISOString(),
        respondedAt: new Date(now - 2 * 86_400_000).toISOString(),
        expiresAt: null,
        driver: { id: 'd2', firstName: 'Վահե', lastName: 'Գրիգորյան', phone: '37477100002' },
      },
      {
        id: 'i2',
        status: 'INVITED',
        queueOrder: 2,
        consentAt: null,
        respondedAt: null,
        expiresAt: new Date(now + 2 * 86_400_000).toISOString(),
        driver: { id: 'd1', firstName: 'Արամ', lastName: 'Հակոբյան', phone: '37477100001' },
      },
      {
        id: 'i3',
        status: 'DECLINED',
        queueOrder: 3,
        consentAt: null,
        respondedAt: new Date(now - 86_400_000).toISOString(),
        expiresAt: null,
        driver: { id: 'd7', firstName: 'Տիգրան', lastName: 'Ավետիսյան', phone: '37477100007' },
      },
      {
        id: 'i4',
        status: 'QUEUED',
        queueOrder: 4,
        consentAt: null,
        respondedAt: null,
        expiresAt: null,
        driver: { id: 'd5', firstName: 'Դավիթ', lastName: 'Սարգսյան', phone: '37477100044' },
      },
    ],
  },
];

const workRules = [
  {
    id: 'wr1',
    fleetWorkRuleId: '16f35d65539946a49bd7d74b64bf8b28',
    name: 'Artax pro',
    isEnabled: true,
    commissionBp: null,
    driversCount: 96,
  },
  {
    id: 'wr2',
    fleetWorkRuleId: 'e26a3cf21acfe01198d50030487e046b',
    name: 'Штатный 3,5',
    isEnabled: true,
    commissionBp: 350,
    driversCount: 61,
  },
  {
    id: 'wr3',
    fleetWorkRuleId: '19a9fe8dca1b4ec19635668f2979bba6',
    name: '2%',
    isEnabled: true,
    commissionBp: 200,
    driversCount: 21,
  },
  {
    id: 'wr4',
    fleetWorkRuleId: '65f313a7f9c44b328f741b425f685146',
    name: '000',
    isEnabled: true,
    commissionBp: 0,
    driversCount: 6,
  },
];


const adminListings = [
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
    photos: ['https://images.unsplash.com/photo-1619767886558-efdc259cde1a?w=400'],
    contact: { telegram: 'aram_h', whatsapp: '+374 77 123456', phone: '+374 77 123456' },
    author: { firstName: 'Արամ', isParkDriver: true },
    createdAt: new Date(Date.now() - 3 * 3600_000).toISOString(),
    isMine: false,
    reports: [],
    hiddenReason: null,
  },
  {
    id: 'l2',
    kind: 'WANTED',
    status: 'ACTIVE',
    brand: null,
    model: null,
    year: null,
    price: 12_000,
    pricePeriod: 'DAY',
    terms: 'Ищу машину на смену, стаж 6 лет. Аккуратен, без аварий.',
    city: 'Երևան',
    photos: [],
    contact: { telegram: 'suren_v', whatsapp: null, phone: null },
    author: { firstName: 'Սուրեն', isParkDriver: true },
    createdAt: new Date(Date.now() - 26 * 3600_000).toISOString(),
    isMine: false,
    reports: [{ reason: 'Машина уже сдана, объявление висит', createdAt: new Date().toISOString() }],
    hiddenReason: null,
  },
];

const routes: Array<[RegExp, () => unknown]> = [
  [/\/api\/admin\/payouts\/available\/[^/]+$/, () => ({ available: 42_500, fleetBalance: 51_300, bonusesHeldInFleet: 3_800, pendingPayouts: 0, account: { accountMasked: '•••• 3456', provider: 'IDRAM' } })],
  [/\/api\/admin\/payouts\/send$/, () => ({ id: 'p-new', amount: 5_000, status: 'PAID' })],
  [/\/api\/admin\/auth\/refresh$/, () => ({ token: 'preview', role: 'PARK_OWNER', fullName: 'Владелец парка' })],
  [/\/api\/admin\/drivers\/[^/]+\/login-phone$/, () => ({ attachedNow: false })],
  [/\/api\/admin\/drivers/, () => driversList],
  [/\/api\/admin\/work-rules$/, () => workRules],
  [/\/api\/admin\/race$/, () => races],
  [/\/api\/admin\/rating\/periods\/[^/]+\/results$/, () => ratingResults],
  [/\/api\/admin\/rating\/periods$/, () => ratingPeriods],
  [/\/api\/admin\/referrals\/report$/, () => ({ paidOut: 34_600, accrued: 51_200, activeDrivers: 28, summary: '' })],
  [/\/api\/admin\/referrals$/, () => referrals],
  [/\/api\/admin\/bonuses$/, () => bonuses],
  [/\/api\/admin\/rent\/owners$/, () => rentOwners],
  [/\/api\/admin\/rent\/cars$/, () => rentCars],
  [/\/api\/admin\/rent\/contracts$/, () => rentContracts],
  [/\/api\/admin\/rent\/debts$/, () => rentDebts],
  [/\/api\/admin\/listings/, () => adminListings],
  [/\/api\/admin\/payouts$/, () => payouts],
  [/\/api\/admin\/payouts\?/, () => payouts],
  [/\/api\/admin\/applications/, () => applications],
  [/\/api\/admin\/audit\/verify$/, () => ({ ok: true, checked: audit.length })],
  [/\/api\/admin\/audit/, () => audit],
  [/\/api\/admin\/settings$/, () => settings],
  [/\/api\/admin\/fleet\/capabilities$/, () => fleet],
];

export function installMockApi(): void {
  window.fetch = async (input: RequestInfo | URL): Promise<Response> => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
    const route = routes.find(([pattern]) => pattern.test(url));
    await new Promise((r) => setTimeout(r, 100));

    if (!route) {
      return new Response(JSON.stringify({ code: 'NOT_FOUND', message: url }), { status: 404 });
    }
    return new Response(JSON.stringify(route[1]()), {
      status: 200,
      headers: { 'Content-Type': 'application/json' },
    });
  };
}
