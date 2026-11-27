import { useEffect, useState } from 'react';
import { useIsFetching, useQueryClient } from '@tanstack/react-query';

import { refreshSession, session } from './api';
import { AuditPage } from './pages/AuditPage';
import { DriversPage } from './pages/DriversPage';
import { ApplicationsPage } from './pages/ApplicationsPage';
import { FleetPage } from './pages/FleetPage';
import { ListingsPage } from './pages/ListingsPage';
import { LoginPage } from './pages/LoginPage';
import { PayoutsPage } from './pages/PayoutsPage';
import { RatingPage } from './pages/RatingPage';
import { ReferralsPage } from './pages/ReferralsPage';
import { RentPage } from './pages/RentPage';
import { SettingsPage } from './pages/SettingsPage';

type Page =
  | 'payouts'
  | 'applications'
  | 'drivers'
  | 'rent'
  | 'referrals'
  | 'rating'
  | 'listings'
  | 'settings'
  | 'audit'
  | 'fleet';

const PAGES: Array<{ id: Page; title: string }> = [
  { id: 'payouts', title: 'Выплаты' },
  { id: 'applications', title: 'Регистрации и привязки' },
  { id: 'drivers', title: 'Водители' },
  { id: 'rent', title: 'Аренда' },
  { id: 'referrals', title: 'Рефералы и бонусы' },
  { id: 'rating', title: 'Рейтинг и гонка' },
  { id: 'listings', title: 'Объявления' },
  { id: 'audit', title: 'Журнал' },
  { id: 'settings', title: 'Настройки' },
  { id: 'fleet', title: 'Fleet API' },
];

export function App() {
  const [authed, setAuthed] = useState(Boolean(session.token()));
  const [page, setPage] = useState<Page>('payouts');
  const qc = useQueryClient();
  const fetching = useIsFetching();

  // Продлеваем вход при открытии, раз в 6 часов и когда вкладка снова в фокусе
  // (не чаще раза в час) — без этого админка выкидывала бы сама.
  useEffect(() => {
    if (!authed) return;
    let last = 0;
    const tick = () => {
      if (Date.now() - last < 3_600_000) return;
      last = Date.now();
      void refreshSession();
    };
    tick();
    const timer = setInterval(() => {
      last = 0;
      tick();
    }, 6 * 3_600_000);
    window.addEventListener('focus', tick);
    return () => {
      clearInterval(timer);
      window.removeEventListener('focus', tick);
    };
  }, [authed]);

  if (!authed) return <LoginPage onDone={() => setAuthed(true)} />;

  return (
    <div className="shell">
      <header className="topbar">
        <span className="brand">ARTAX</span>
        <nav className="tabs">
          {PAGES.map((p) => (
            <button
              key={p.id}
              className="tab"
              aria-current={page === p.id}
              onClick={() => setPage(p.id)}
            >
              {p.title}
            </button>
          ))}
        </nav>
        <button
          className="btn btn--primary"
          style={{ marginLeft: 'auto' }}
          disabled={fetching > 0}
          // Перезагрузить данные на открытой странице — автообновления нет.
          onClick={() => void qc.invalidateQueries()}
        >
          {fetching > 0 ? 'Обновляю…' : 'Обновить'}
        </button>
        <span className="muted">
          {session.name()}
        </span>
        <button
          className="btn"
          onClick={() => {
            session.clear();
            setAuthed(false);
          }}
        >
          Выйти
        </button>
      </header>

      <main className="content">
        {page === 'payouts' && <PayoutsPage />}
        {page === 'applications' && <ApplicationsPage />}
        {page === 'drivers' && <DriversPage />}
        {page === 'rent' && <RentPage />}
        {page === 'referrals' && <ReferralsPage />}
        {page === 'rating' && <RatingPage />}
        {page === 'listings' && <ListingsPage />}
        {page === 'audit' && <AuditPage />}
        {page === 'settings' && <SettingsPage />}
        {page === 'fleet' && <FleetPage />}
      </main>
    </div>
  );
}
