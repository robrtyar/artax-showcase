import type { ReactNode } from 'react';

export function Centered({ children }: { children: ReactNode }) {
  return (
    <div className="app">
      <div className="center">{children}</div>
    </div>
  );
}

export function Spinner() {
  return <div className="spinner" aria-label="loading" />;
}

export function Card({
  children,
  hero = false,
  onClick,
}: {
  children: ReactNode;
  hero?: boolean;
  onClick?: () => void;
}) {
  const className = hero ? 'card card--hero' : 'card';
  // Нажимаемая карточка — это кнопка, а не див с обработчиком: иначе её
  // не выбрать с клавиатуры и не прочитает голосовой помощник.
  if (onClick) {
    return (
      <button
        type="button"
        className={className}
        style={{ textAlign: 'left', width: '100%' }}
        onClick={onClick}
      >
        {children}
      </button>
    );
  }
  return <div className={className}>{children}</div>;
}

export function Row({ label, value }: { label: ReactNode; value: ReactNode }) {
  return (
    <div className="row">
      <span className="row__label">{label}</span>
      <span className="row__value">{value}</span>
    </div>
  );
}

export function Banner({ children, kind = 'warn' }: { children: ReactNode; kind?: 'warn' | 'error' }) {
  return <div className={kind === 'error' ? 'banner banner--error' : 'banner'}>{children}</div>;
}

export function Progress({ current, target }: { current: number; target: number }) {
  const pct = target > 0 ? Math.min(100, Math.round((current / target) * 100)) : 0;
  return (
    <div className="progress">
      <div className="progress__fill" style={{ width: `${pct}%` }} />
    </div>
  );
}
