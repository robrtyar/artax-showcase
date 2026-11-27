/**
 * Что нам нужно от Yandex Fleet (раздел 11 ТЗ).
 *
 * Весь код приложения ходит во Fleet только через этот интерфейс. Благодаря
 * этому первый этап разработки — проверка, что из списка реально доступно по
 * ключу парка, — не блокирует остальную работу: до проверки и там, где Fleet
 * чего-то не отдаёт, подставляется мок или ручная загрузка отчёта в админке.
 *
 * Каждый метод помечен, насколько он обязателен:
 *   required  — без него продукт не работает;
 *   optional  — есть запасной путь (оператор делает руками / отчёт файлом).
 */

export interface FleetDriverProfile {
  fleetDriverId: string;
  firstName: string;
  lastName: string;
  middleName?: string | null;
  phone: string;
  licenseNumber?: string | null;
  /** Работает ли сейчас. Уволенные тоже отдаются: нужны для проверки рефералов. */
  isActive: boolean;
  hiredAt?: Date | null;
  firedAt?: Date | null;
  /**
   * Условия работы во Fleet. От них зависит ставка комиссии парка, а значит
   * и реферальный бонус: у разных водителей она разная.
   */
  workRuleId?: string | null;
  /**
   * Курьер, а не водитель такси. Fleet отдаёт их в том же списке, отличить
   * можно по идентификатору машины вида COURIER…
   */
  isCourier: boolean;
  /**
   * Кошелёк Idram из комментария к профилю во Fleet: парк годами записывает
   * его туда, и это единственный источник реквизитов. Пусто — значит выплаты
   * этому водителю недоступны, пока оператор не внесёт номер.
   */
  idramAccount?: string | null;
  car?: {
    fleetCarId?: string | null;
    brand?: string | null;
    model?: string | null;
    year?: number | null;
    plate?: string | null;
  } | null;
}

export interface FleetBalance {
  fleetDriverId: string;
  /** Баланс в драмах, целое. Может быть отрицательным. */
  balance: number;
  fetchedAt: Date;
}

export interface FleetOrder {
  fleetOrderId: string;
  fleetDriverId: string;
  fleetCarId?: string | null;
  status: string;
  completedAt: Date | null;
  price: number;
  /** Комиссия парка по этому заказу — из неё считается реферальный бонус. */
  parkCommission: number;
  isFixedCommission: boolean;
  tariff?: string | null;
  rating?: number | null;
  hasComplaint: boolean;
  isCancelled: boolean;
  raw?: unknown;
}

export interface FleetWorkTime {
  fleetDriverId: string;
  date: Date;
  onlineMinutes: number;
  ordersCount: number;
  earnings: number;
  avgRating?: number | null;
}

export interface FleetTransactionRecord {
  fleetTxId: string;
  fleetDriverId: string;
  amount: number;
  category?: string | null;
  happenedAt: Date;
  raw?: unknown;
}

/**
 * Условия работы водителя во Fleet. Ставку комиссии API не отдаёт — она
 * зашита в название («2%», «Штатный 3,5»), поэтому процент задаёт владелец
 * парка в админке, а отсюда берутся только список и названия.
 */
export interface FleetWorkRule {
  fleetWorkRuleId: string;
  name: string;
  isEnabled: boolean;
}

/** Результат проверки доступности метода на реальном ключе (этап 1 ТЗ). */
export interface FleetCapability {
  method: string;
  purpose: string;
  requirement: 'required' | 'optional';
  available: boolean | 'unknown';
  note?: string;
}

export interface FleetProvider {
  readonly name: string;

  /** required — вход, проверка рефералов, стаж. */
  listDrivers(params?: { updatedSince?: Date }): Promise<FleetDriverProfile[]>;
  findDriverByPhone(phone: string): Promise<FleetDriverProfile | null>;

  /** required — «Доступно к выводу». */
  getBalances(fleetDriverIds: string[]): Promise<FleetBalance[]>;

  /** required — ставка комиссии парка у конкретного водителя. */
  listWorkRules(): Promise<FleetWorkRule[]>;

  /** required — рейтинг, рефералы, шкала заработка аренды. */
  listOrders(params: { from: Date; to: Date; fleetDriverId?: string }): Promise<FleetOrder[]>;

  /** optional — кабинет владельца машины и лиги рейтинга. */
  listWorkTime(params: { from: Date; to: Date }): Promise<FleetWorkTime[]>;

  /** optional — сверка выплат, аренды и бонусов. */
  listTransactions(params: { from: Date; to: Date; fleetDriverId?: string }): Promise<FleetTransactionRecord[]>;

  /**
   * required для выплат — списание с баланса водителя.
   * externalRef обязан быть идемпотентным ключом на стороне Fleet:
   * повторный вызов с тем же ref не должен списать дважды.
   */
  chargeDriver(params: {
    fleetDriverId: string;
    amount: number;
    externalRef: string;
    description: string;
  }): Promise<{ fleetTxId: string }>;

  /** required для бонусов — начисление на баланс Яндекс Про. */
  creditDriver(params: {
    fleetDriverId: string;
    amount: number;
    externalRef: string;
    description: string;
  }): Promise<{ fleetTxId: string }>;

  /**
   * optional — заводит машину в парке. idempotencyKey — наш постоянный ключ
   * (например, id заявки): повтор после обрыва связи не создаст вторую машину.
   */
  createCar?(params: FleetNewCar & { idempotencyKey: string }): Promise<{ fleetCarId: string }>;

  /** optional — ищет машину парка по госномеру; null — такой во Fleet нет. */
  findCarByPlate?(plate: string): Promise<string | null>;

  /** optional — закрепляет машину за водителем. */
  bindCar?(params: { fleetDriverId: string; fleetCarId: string }): Promise<void>;

  /** optional — подключение новичка из анкеты; иначе оператор делает это в кабинете Fleet. */
  createDriver?(params: FleetNewDriver & { idempotencyKey: string }): Promise<{ fleetDriverId: string }>;

  /** Проверка, что из списка доступно на этом ключе. */
  probeCapabilities(): Promise<FleetCapability[]>;
}

export const FLEET_PROVIDER = Symbol('FLEET_PROVIDER');

/** Машина для заведения во Fleet. Значения — в том виде, как их ждёт API Fleet. */
export interface FleetNewCar {
  brand: string;
  model: string;
  year: number;
  /** Название цвета по-русски из списка Fleet: «Белый», «Черный»… */
  color: string;
  /**
   * Коробку и топливо в анкете не спрашиваем (решение владельца парка),
   * а Fleet без них машину не заводит — по умолчанию «автомат» и «бензин»,
   * оператор поправит в кабинете Fleet, если нужно.
   */
  transmission?: 'automatic' | 'mechanical' | 'robotic' | 'variator';
  fuelType?: 'petrol' | 'propane' | 'methane' | 'electricity';
  plate: string;
  vin?: string | null;
  /** Номер СТС. */
  registrationCertificate?: string | null;
}

/** Водитель для заведения во Fleet. */
export interface FleetNewDriver {
  firstName: string;
  lastName: string;
  middleName?: string | null;
  /** В международном виде: +37477123456. */
  phone: string;
  license: {
    number: string;
    /** Трёхбуквенный код страны в нижнем регистре: arm, rus… */
    country: string;
    issuedAt: string;
    expiresAt: string;
  };
  hireDate: string;
  workRuleId: string;
  balanceLimit: number;
  blockOrdersBelowLimit: boolean;
  fleetCarId?: string | null;
}
