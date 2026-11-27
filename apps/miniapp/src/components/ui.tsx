import type { ReactNode } from 'react';

// Баннеры — целиком из макетов владельца (форма, вырез, рисунок), текст
// с них стёрт и рисуется поверх живым. ~10 КБ каждый, лежат в /assets
// с хэшем в имени — телефон запоминает их надолго.
import heroFriends from '../assets/hero-friends.webp';
import heroMoney from '../assets/hero-money.webp';
import heroProfile from '../assets/hero-profile.webp';
import heroRent from '../assets/hero-rent.webp';

const HEROES = {
  money: { src: heroMoney, ratio: '783 / 260' },
  friends: { src: heroFriends, ratio: '881 / 288' },
  rent: { src: heroRent, ratio: '923 / 332' },
  profile: { src: heroProfile, ratio: '805 / 231' },
} as const;

export type HeroVariant = keyof typeof HEROES;

/**
 * Элементы нового дизайна: линейные иконки, жёлтые баннеры с рисунком,
 * плитки-иконки, сегментный переключатель.
 */

const PATHS: Record<string, ReactNode> = {
  wallet: (
    <>
      <path d="M4 7.5A2.5 2.5 0 0 1 6.5 5H18a1 1 0 0 1 1 1v2" />
      <rect x="3.5" y="7.5" width="17" height="12" rx="2.5" />
      <path d="M16 13.5h1.5" />
    </>
  ),
  car: (
    <>
      <path d="M5 16.5V12l1.8-4.2A2 2 0 0 1 8.6 6.5h6.8a2 2 0 0 1 1.8 1.3L19 12v4.5" />
      <rect x="3.5" y="11.5" width="17" height="5.5" rx="1.8" />
      <path d="M6 17v1.5M18 17v1.5M7 14.2h1.5M15.5 14.2H17" />
    </>
  ),
  users: (
    <>
      <circle cx="9" cy="8.5" r="3" />
      <path d="M3.5 19a5.5 5.5 0 0 1 11 0" />
      <circle cx="16.5" cy="9" r="2.5" />
      <path d="M15.5 14.2A4.8 4.8 0 0 1 20.5 19" />
    </>
  ),
  user: (
    <>
      <circle cx="12" cy="8" r="3.5" />
      <path d="M5 20a7 7 0 0 1 14 0" />
    </>
  ),
  gift: (
    <>
      <rect x="4" y="9" width="16" height="11" rx="2" />
      <path d="M3 9h18M12 9v11M12 9c-1-3-5-4-5-1.5S10 9 12 9zm0 0c1-3 5-4 5-1.5S14 9 12 9z" />
    </>
  ),
  arrowRight: <path d="M5 12h13M13 6l6 6-6 6" />,
  check: <path d="M5 12.5l4.5 4.5L19 7.5" />,
  chevronRight: <path d="M9.5 6l6 6-6 6" />,
  chevronDown: <path d="M6 9.5l6 6 6-6" />,
  info: (
    <>
      <circle cx="12" cy="12" r="8.5" />
      <path d="M12 11v5M12 8h.01" />
    </>
  ),
  copy: (
    <>
      <rect x="8.5" y="8.5" width="11" height="11" rx="2.5" />
      <path d="M15.5 8.5V6.5a2 2 0 0 0-2-2h-7a2 2 0 0 0-2 2v7a2 2 0 0 0 2 2h2" />
    </>
  ),
  link: (
    <>
      <path d="M10 14a4 4 0 0 0 5.7 0l2.8-2.8a4 4 0 0 0-5.7-5.7l-1.2 1.2" />
      <path d="M14 10a4 4 0 0 0-5.7 0l-2.8 2.8a4 4 0 0 0 5.7 5.7l1.2-1.2" />
    </>
  ),
  share: (
    <>
      <path d="M12 15V4M8 8l4-4 4 4" />
      <path d="M5 12.5V18a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2v-5.5" />
    </>
  ),
  userPlus: (
    <>
      <circle cx="10" cy="8.5" r="3.5" />
      <path d="M3.5 20a6.5 6.5 0 0 1 13 0M19 8v6M16 11h6" />
    </>
  ),
  coins: (
    <>
      <ellipse cx="12" cy="7" rx="6.5" ry="2.8" />
      <path d="M5.5 7v5c0 1.5 2.9 2.8 6.5 2.8s6.5-1.3 6.5-2.8V7" />
      <path d="M5.5 12v5c0 1.5 2.9 2.8 6.5 2.8s6.5-1.3 6.5-2.8v-5" />
    </>
  ),
  calendar: (
    <>
      <rect x="4" y="5.5" width="16" height="14.5" rx="2.5" />
      <path d="M4 10h16M8.5 3.5v4M15.5 3.5v4" />
    </>
  ),
  swap: <path d="M5 8.5h13l-3.5-3.5M19 15.5H6l3.5 3.5" />,
  card: (
    <>
      <rect x="3.5" y="6" width="17" height="12.5" rx="2.5" />
      <path d="M3.5 10.5h17M7 15h3" />
    </>
  ),
  phone: (
    <path d="M6.5 4h3l1.5 4-2 1.3a10 10 0 0 0 5.7 5.7l1.3-2 4 1.5v3a2 2 0 0 1-2.2 2A16 16 0 0 1 4.5 6.2 2 2 0 0 1 6.5 4z" />
  ),
  megaphone: (
    <>
      <path d="M4 10v4a1 1 0 0 0 1 1h2l8 4V5L7 9H5a1 1 0 0 0-1 1z" />
      <path d="M7 15l1.5 4.5M18.5 9.5a3.5 3.5 0 0 1 0 5" />
    </>
  ),
  plus: (
    <>
      <circle cx="12" cy="12" r="8.5" />
      <path d="M12 8v8M8 12h8" />
    </>
  ),
  arrowDown: <path d="M12 5v14M6 13l6 6 6-6" />,
  arrowUp: <path d="M12 19V5M6 11l6-6 6 6" />,
  trendUp: <path d="M7 17L17 7M9 7h8v8" />,
  globe: (
    <>
      <circle cx="12" cy="12" r="8.5" />
      <path d="M3.5 12h17M12 3.5c2.5 2.5 2.5 14.5 0 17M12 3.5c-2.5 2.5-2.5 14.5 0 17" />
    </>
  ),
  download: (
    <>
      <path d="M12 4v11M8 11l4 4 4-4" />
      <path d="M5 19h14" />
    </>
  ),
  logout: <path d="M14 5h3a2 2 0 0 1 2 2v10a2 2 0 0 1-2 2h-3M10 16l-4-4 4-4M6 12h9" />,
  trophy: (
    <>
      <path d="M8 4h8v5a4 4 0 0 1-8 0V4zM8 6H5v1.5A3 3 0 0 0 8 10.5M16 6h3v1.5a3 3 0 0 1-3 3" />
      <path d="M12 13v3.5M8.5 20h7M9.5 16.5h5V20h-5z" />
    </>
  ),
  shield: <path d="M12 3.5l7 3v5c0 4.5-3 7.8-7 9-4-1.2-7-4.5-7-9v-5l7-3z" />,
};

export type IconName = keyof typeof PATHS;

export function Icon({ name, size = 22 }: { name: IconName; size?: number }) {
  return (
    <svg
      className="icon"
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={1.9}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      {PATHS[name]}
    </svg>
  );
}

/** Жёлтый баннер вверху экрана — картинка из макета, текст поверх. */
export function HeroBanner({
  variant,
  label,
  title,
  subtitle,
  big = false,
}: {
  variant: HeroVariant;
  label?: ReactNode;
  title: ReactNode;
  subtitle?: ReactNode;
  /** Крупная сумма вместо заголовка — для «Доступно к выводу». */
  big?: boolean;
}) {
  const hero = HEROES[variant];
  const long = big && typeof title === 'string' && title.length > 8;
  return (
    <div
      className={`hero-img hero-img--${variant}`}
      style={{ backgroundImage: `url(${hero.src})`, aspectRatio: hero.ratio }}
    >
      <div className="hero-img__body">
        {label && <div className="hero-img__label">{label}</div>}
        <div className={big ? (long ? 'hero-img__amount hero-img__amount--long' : 'hero-img__amount') : 'hero-img__title'}>
          {title}
        </div>
        {subtitle && <div className="hero-img__subtitle">{subtitle}</div>}
      </div>
    </div>
  );
}

/** Квадратная плитка с иконкой: жёлтая или серая. */
export function IconTile({ icon, tone = 'yellow', size = 'md' }: { icon: IconName; tone?: 'yellow' | 'grey'; size?: 'md' | 'lg' }) {
  return (
    <span className={`icon-tile icon-tile--${tone} icon-tile--${size}`}>
      <Icon name={icon} size={size === 'lg' ? 28 : 22} />
    </span>
  );
}

/** Сегментный переключатель: «Деньги / Бонусы», «Сдают / Ищут / Мои». */
export function Segmented<T extends string>({
  options,
  value,
  onChange,
}: {
  options: Array<{ value: T; label: ReactNode }>;
  value: T;
  onChange: (value: T) => void;
}) {
  return (
    <div className="segmented" role="tablist">
      {options.map((o) => (
        <button
          key={o.value}
          type="button"
          role="tab"
          className="segmented__item"
          aria-selected={o.value === value}
          onClick={() => onChange(o.value)}
        >
          {o.label}
        </button>
      ))}
    </div>
  );
}

/** Серая плашка-подсказка с иконкой «i». */
export function InfoPill({ children, tone = 'grey' }: { children: ReactNode; tone?: 'grey' | 'yellow' }) {
  return (
    <div className={`info-pill info-pill--${tone}`}>
      <Icon name="info" size={20} />
      <span>{children}</span>
    </div>
  );
}

/** Строка-кнопка в карточке: иконка, текст, стрелка. */
export function ActionRow({
  icon,
  title,
  subtitle,
  onClick,
  href,
  tone = 'grey',
}: {
  icon: IconName;
  title: ReactNode;
  subtitle?: ReactNode;
  onClick?: () => void;
  href?: string;
  tone?: 'grey' | 'yellow';
}) {
  const inner = (
    <>
      <Icon name={icon} size={24} />
      <span className="action-row__text">
        <span className="action-row__title">{title}</span>
        {subtitle && <span className="action-row__subtitle">{subtitle}</span>}
      </span>
      {!href && <Icon name="chevronRight" size={20} />}
    </>
  );
  if (href) {
    return (
      <a className={`action-row action-row--${tone}`} href={href}>
        {inner}
      </a>
    );
  }
  return (
    <button type="button" className={`action-row action-row--${tone}`} onClick={onClick}>
      {inner}
    </button>
  );
}
