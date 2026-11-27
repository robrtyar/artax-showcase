/**
 * Каталог настроек парка.
 *
 * Главное правило ТЗ: «Все суммы, пороги и сроки из этого ТЗ — настройки в админке,
 * а не числа в коде». Поэтому в коде нет магических чисел — есть этот каталог
 * со значениями по умолчанию, которыми сид наполняет таблицу settings.
 * Дальше значения меняет владелец парка в админке, перезапуск не нужен.
 */

export type SettingValueType = 'int' | 'money' | 'percent' | 'bool' | 'string' | 'json';

export interface SettingDefinition {
  key: string;
  type: SettingValueType;
  default: unknown;
  /** Подпись в админке (русский — админка на русском, раздел 10 ТЗ). */
  label: string;
  /** Пояснение оператору: что это меняет и где отражается. */
  hint?: string;
  group: SettingGroup;
  /** Менять может только владелец парка. */
  ownerOnly?: boolean;
}

export const SettingGroup = {
  PAYOUT: 'payout',
  FAILURE_MODE: 'failure_mode',
  BONUS: 'bonus',
  REFERRAL: 'referral',
  RATING: 'rating',
  RACE: 'race',
  RENT: 'rent',
  FLEET: 'fleet',
  GENERAL: 'general',
} as const;
export type SettingGroup = (typeof SettingGroup)[keyof typeof SettingGroup];

export const SETTINGS: readonly SettingDefinition[] = [
  // ── Общее ────────────────────────────────────────────────────────────────
  {
    key: 'general.park_name',
    type: 'string',
    default: 'ARTAX',
    label: 'Название парка',
    group: SettingGroup.GENERAL,
  },
  {
    key: 'general.bot_username',
    type: 'string',
    default: '',
    label: 'Имя бота парка, без @',
    hint: 'Из него собирается реферальная ссылка на экране «Друзья».',
    group: SettingGroup.GENERAL,
  },
  {
    key: 'registration.require_photos',
    type: 'bool',
    default: false,
    label: 'Требовать фото ВУ и техпаспорта в анкете',
    hint: 'Выключено: водитель заполняет только текстовые поля, документы оператор проверяет при звонке. Включение потребует загрузки файлов.',
    group: SettingGroup.GENERAL,
    ownerOnly: true,
  },
  {
    key: 'general.operator_phone',
    type: 'string',
    default: '',
    label: 'Телефон оператора',
    hint: 'Кнопка «Позвонить, чтобы сменить реквизиты» и экран «Не нашли вас».',
    group: SettingGroup.GENERAL,
  },

  // ── Выплаты (раздел 4) ───────────────────────────────────────────────────
  {
    key: 'payout.idram_test_mode',
    type: 'bool',
    default: true,
    label: 'Idram: тестовый режим',
    hint: 'Пока включён, Idram не переводит деньги и возвращает нулевой номер операции. Выключать только после проверки.',
    group: SettingGroup.PAYOUT,
    ownerOnly: true,
  },
  {
    key: 'payout.auto_enabled',
    type: 'bool',
    default: false,
    label: 'Автовыплаты без оператора',
    hint: 'Водитель жмёт «Вывести» — сумма списывается во Fleet и сразу уходит на его Idram. Работает только при подключённом Idram и выключенном тестовом режиме.',
    group: SettingGroup.PAYOUT,
    ownerOnly: true,
  },
  {
    key: 'payout.auto_daily_limit',
    type: 'money',
    default: 20000,
    label: 'Автовыплаты: не больше в день на водителя, ֏',
    hint: 'Считаются все выплаты водителя за день по Еревану. Заявка, которая не помещается в остаток, уходит оператору целиком.',
    group: SettingGroup.PAYOUT,
    ownerOnly: true,
  },
  {
    key: 'payout.quick_amounts',
    type: 'json',
    default: [10000, 25000],
    label: 'Быстрые суммы на экране выплаты',
    hint: 'Кнопки рядом с ручным вводом. Кнопка «Всё» добавляется сама.',
    group: SettingGroup.PAYOUT,
  },
  {
    key: 'payout.min_amount',
    type: 'money',
    default: 1000,
    label: 'Минимальная сумма заявки, ֏',
    group: SettingGroup.PAYOUT,
  },
  {
    key: 'payout.one_active_request',
    type: 'bool',
    default: true,
    label: 'Одна активная заявка на водителя',
    hint: 'Пункт ТЗ 4.3. Выключать не рекомендуется.',
    group: SettingGroup.PAYOUT,
  },
  {
    key: 'payout.block_on_negative_balance',
    type: 'bool',
    default: true,
    label: 'Запрещать вывод при отрицательном балансе',
    group: SettingGroup.PAYOUT,
  },
  {
    key: 'payout.daily_limit_enabled',
    type: 'bool',
    default: false,
    label: 'Дневной лимит на вывод',
    hint: 'В ТЗ пока выключен: «правила продумаем отдельно». Механика готова.',
    group: SettingGroup.PAYOUT,
  },
  {
    key: 'payout.daily_limit_amount',
    type: 'money',
    default: 100000,
    label: 'Дневной лимит на вывод, ֏',
    hint: 'Работает, только если лимит включён.',
    group: SettingGroup.PAYOUT,
  },
  {
    key: 'payout.daily_limit_count',
    type: 'int',
    default: 3,
    label: 'Сколько выплат в сутки разрешено',
    group: SettingGroup.PAYOUT,
  },

  // ── Режим сбоя платформы (раздел 4) ──────────────────────────────────────
  {
    key: 'failure.enabled',
    type: 'bool',
    default: false,
    label: 'Режим сбоя платформы',
    hint: 'Включает выплаты из средств парка и баннер водителям. Только владелец.',
    group: SettingGroup.FAILURE_MODE,
    ownerOnly: true,
  },
  {
    key: 'failure.min_tenure_days',
    type: 'int',
    default: 30,
    label: 'Минимальный стаж для выплаты из средств парка, дней',
    group: SettingGroup.FAILURE_MODE,
    ownerOnly: true,
  },
  {
    key: 'failure.max_payout_amount',
    type: 'money',
    default: 30000,
    label: 'Лимит одной выплаты из средств парка, ֏',
    group: SettingGroup.FAILURE_MODE,
    ownerOnly: true,
  },
  {
    key: 'failure.max_total_per_driver',
    type: 'money',
    default: 60000,
    label: 'Лимит на водителя за всё время режима сбоя, ֏',
    group: SettingGroup.FAILURE_MODE,
    ownerOnly: true,
  },

  // ── Бонусы (раздел 5) ────────────────────────────────────────────────────
  {
    key: 'bonus.newcomer_gift_amount',
    type: 'money',
    default: 2000,
    label: 'Подарок другу, пришедшему по приглашению, ֏',
    hint: 'Сразу при подключении. Ложится на баланс Яндекс Про, но вывести его нельзя, пока его не съедят комиссии за поездки.',
    group: SettingGroup.BONUS,
  },

  // ── Рефералы (раздел 6) ──────────────────────────────────────────────────
  {
    key: 'referral.referrer_percent_bp',
    type: 'percent',
    default: 100,
    label: 'Пригласившему — процент от суммы заказов друга, basis points',
    hint: '100 = 1%. Копится в «Друзьях» и 1-го числа уходит на баланс деньгами — их можно вывести.',
    group: SettingGroup.REFERRAL,
  },
  {
    key: 'referral.percent_days',
    type: 'int',
    default: 365,
    label: 'Сколько дней после подключения друга пригласившему идёт процент',
    hint: '365 — год. С суммы всех заказов друга за это время, без ограничения по числу заказов.',
    group: SettingGroup.REFERRAL,
  },
  {
    key: 'referral.link_window_days',
    type: 'int',
    default: 30,
    label: 'Сколько дней после приёма во Fleet водителя ещё можно связать с пригласившим',
    hint: 'Давно работающий водитель — не новичок: бонус за него не положен.',
    group: SettingGroup.REFERRAL,
  },

  // ── Рейтинг (раздел 7) ───────────────────────────────────────────────────
  {
    key: 'rating.league_boundary_orders',
    type: 'int',
    default: 40,
    label: 'Граница лиг: заказов за прошлую неделю',
    hint: 'Больше — лига «Полный день», меньше — «Подработка».',
    group: SettingGroup.RATING,
  },
  {
    key: 'rating.min_rating_for_award',
    type: 'json',
    default: 4.8,
    label: 'Минимальная оценка для награды',
    hint: 'Пока не работает: Fleet не отдаёт оценки и жалобы. Правило включится, когда появится источник данных.',
    group: SettingGroup.RATING,
  },
  {
    key: 'rating.best_rating_min_orders',
    type: 'int',
    default: 20,
    label: 'Минимум заказов для номинации «Лучшая оценка»',
    hint: 'Номинация отключена: Fleet не отдаёт оценки пассажиров.',
    group: SettingGroup.RATING,
  },
  {
    key: 'rating.growth_min_prev_orders',
    type: 'int',
    default: 20,
    label: 'Минимум заказов прошлой недели для номинации «Рост»',
    group: SettingGroup.RATING,
  },
  {
    key: 'rating.newbie_days',
    type: 'int',
    default: 30,
    label: 'Сколько дней водитель считается новичком',
    group: SettingGroup.RATING,
  },
  {
    key: 'rating.rewards',
    type: 'json',
    default: { first: 15000, second: 10000, third: 5000 },
    label: 'Награды за топ-3, ֏',
    hint: 'Суммы в ТЗ не зафиксированы — поставлены как значения по умолчанию.',
    group: SettingGroup.RATING,
  },
  {
    key: 'rating.week_start_day',
    type: 'int',
    default: 1,
    label: 'День начала недели (1 — понедельник)',
    group: SettingGroup.RATING,
  },

  // ── Гонка месяца (раздел 7) ──────────────────────────────────────────────
  {
    key: 'race.participants_count',
    type: 'int',
    default: 12,
    label: 'Сколько водителей едет на гонку',
    group: SettingGroup.RACE,
  },
  {
    key: 'race.invite_response_hours',
    type: 'int',
    default: 48,
    label: 'Сколько часов на ответ по приглашению',
    hint: 'Нет ответа — приглашение уходит следующему в рейтинге.',
    group: SettingGroup.RACE,
  },

  // ── Аренда (раздел 8) ────────────────────────────────────────────────────
  {
    key: 'rent.reserve_enabled',
    type: 'bool',
    default: false,
    label: 'Резерв на аренду',
    hint: 'Включено — неоплаченная аренда вычитается из «Доступно к выводу».',
    group: SettingGroup.RENT,
  },
  {
    key: 'rent.block_payout_on_debt',
    type: 'bool',
    default: false,
    label: 'Блокировать вывод при долге по аренде',
    group: SettingGroup.RENT,
  },
  {
    key: 'rent.notify_operator_after_days',
    type: 'int',
    default: 3,
    label: 'Через сколько дней долга уведомить оператора',
    group: SettingGroup.RENT,
  },
  {
    key: 'rent.park_percent_bp_default',
    type: 'percent',
    default: 0,
    label: 'Процент парка с аренды по умолчанию, basis points',
    hint: 'Сейчас 0. На каждом договоре можно задать свой.',
    group: SettingGroup.RENT,
  },
  {
    key: 'rent.due_reminder_hours',
    type: 'int',
    default: 24,
    label: 'За сколько часов до срока напомнить об оплате',
    group: SettingGroup.RENT,
  },

  // ── Fleet (раздел 11) ────────────────────────────────────────────────────
  {
    key: 'fleet.alert_after_minutes',
    type: 'int',
    default: 15,
    label: 'Молчание Fleet до уведомления владельцу, минут',
    group: SettingGroup.FLEET,
    ownerOnly: true,
  },
  {
    key: 'fleet.new_driver_work_rule_id',
    type: 'string',
    default: '',
    label: 'Условия работы для новичков (ID из Fleet)',
    hint: 'С ними кнопка «Подключить» заводит водителя во Fleet. Пусто — самые частые условия в парке.',
    group: SettingGroup.FLEET,
    ownerOnly: true,
  },
  {
    key: 'fleet.new_driver_balance_limit',
    type: 'money',
    default: 5,
    label: 'Лимит баланса для новичков, ֏',
    hint: 'Как у большинства водителей парка во Fleet.',
    group: SettingGroup.FLEET,
    ownerOnly: true,
  },
  {
    key: 'fleet.new_driver_block_orders_below_limit',
    type: 'bool',
    default: true,
    label: 'Не давать новичку заказы, если баланс ниже лимита',
    group: SettingGroup.FLEET,
    ownerOnly: true,
  },
  {
    key: 'fleet.stale_balance_warning_minutes',
    type: 'int',
    default: 10,
    label: 'Когда помечать баланс как устаревший, минут',
    hint: 'Водителю показывается время последнего обновления.',
    group: SettingGroup.FLEET,
  },
] as const;

export const SETTINGS_BY_KEY: ReadonlyMap<string, SettingDefinition> = new Map(
  SETTINGS.map((s) => [s.key, s]),
);

export type SettingKey = (typeof SETTINGS)[number]['key'];

export function defaultSettingValue(key: string): unknown {
  const def = SETTINGS_BY_KEY.get(key);
  if (!def) throw new Error(`Неизвестная настройка: ${key}`);
  return def.default;
}
