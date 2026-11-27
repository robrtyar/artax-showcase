import { SHOW_RATING } from '../features';
import { t } from '../i18n';
import { haptic } from '../telegram';
import { Icon, type IconName } from './ui';

export type Tab = 'money' | 'rent' | 'rating' | 'friends' | 'profile';

const ITEMS: Array<{ tab: Tab; icon: IconName; labelKey: string }> = [
  { tab: 'money', icon: 'wallet', labelKey: 'nav.money' },
  { tab: 'rent', icon: 'car', labelKey: 'nav.rent' },
  { tab: 'rating', icon: 'trophy', labelKey: 'nav.rating' },
  { tab: 'friends', icon: 'users', labelKey: 'nav.friends' },
  { tab: 'profile', icon: 'user', labelKey: 'nav.profile' },
];

/**
 * Вкладка «Аренда» есть только у водителей с договором (раздел 1 ТЗ),
 * а «Рейтинг» пока скрыт целиком — см. features.ts.
 */
export function BottomNav({
  current,
  onChange,
  showRent,
}: {
  current: Tab;
  onChange: (tab: Tab) => void;
  showRent: boolean;
}) {
  const items = ITEMS.filter(
    (i) => (i.tab !== 'rent' || showRent) && (i.tab !== 'rating' || SHOW_RATING),
  );

  return (
    <nav className="nav">
      {items.map((item) => (
        <button
          key={item.tab}
          className="nav__item"
          aria-current={current === item.tab}
          onClick={() => {
            haptic('tap');
            onChange(item.tab);
          }}
        >
          <span className="nav__icon">
            <Icon name={item.icon} size={26} />
          </span>
          <span>{t(item.labelKey)}</span>
        </button>
      ))}
    </nav>
  );
}
