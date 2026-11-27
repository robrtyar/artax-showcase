import { useEffect, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import type { Locale, SessionUser } from '@artax/shared';

import { api } from './api';
import { BottomNav, type Tab } from './components/BottomNav';
import { Card, Centered, Spinner } from './components/Layout';
import { SHOW_PARK_RENT, SHOW_RATING } from './features';
import { setLocale, t } from './i18n';
import { CarOwnerScreen } from './screens/CarOwnerScreen';
import { FriendsScreen } from './screens/FriendsScreen';
import { ListingsScreen } from './screens/ListingsScreen';
import { MoneyScreen } from './screens/MoneyScreen';
import { OnboardingScreen } from './screens/OnboardingScreen';
import { RegistrationScreen } from './screens/RegistrationScreen';
import { ProfileScreen } from './screens/ProfileScreen';
import { RatingScreen } from './screens/RatingScreen';
import { RentScreen } from './screens/RentScreen';
import { StatusScreen } from './screens/StatusScreen';
import { WebLoginScreen } from './screens/WebLoginScreen';
import { ApiFailure } from './api';

export function App() {
  const [tab, setTab] = useState<Tab>('money');

  const auth = useQuery({
    queryKey: ['auth'],
    queryFn: () => api.login(),
    retry: false,
  });

  useEffect(() => {
    if (auth.data?.user.locale) setLocale(auth.data.user.locale as Locale);
  }, [auth.data?.user.locale]);

  if (auth.isPending) {
    return <Waking />;
  }

  if (auth.isError && auth.error instanceof ApiFailure && auth.error.code === 'WEB_LOGIN_REQUIRED') {
    // Открыто в браузере, а не в Telegram: вход по номеру с кодом от бота.
    return <WebLoginScreen onDone={() => void auth.refetch()} />;
  }

  if (auth.isError) {
    // Таймаут и неудачную подпись путать нельзя: первое лечится повтором,
    // второе — нет, и предлагать «попробовать ещё раз» было бы издевательством.
    const timedOut = (auth.error as Error)?.name === 'TimeoutError';
    return (
      <Centered>
        <div className="logo">ARTAX</div>
        <p className="muted">
          {timedOut ? t('common.tooLong') : t('errors.TELEGRAM_SIGNATURE_INVALID')}
        </p>
        <button className="btn btn--secondary" onClick={() => auth.refetch()}>
          {t('common.retry')}
        </button>
      </Centered>
    );
  }

  return <Routed user={auth.data.user} tab={tab} onTab={setTab} />;
}

/**
 * Экран ожидания. Через несколько секунд объясняет, почему так долго:
 * бесплатный тариф усыпляет сервис, и первый запрос его будит. Молчащий
 * кружок водитель читает как «сломалось», и это честно исправляется
 * одной строкой текста, а не ускорением сервера.
 */
function Waking() {
  const [slow, setSlow] = useState(false);

  useEffect(() => {
    const id = setTimeout(() => setSlow(true), 4000);
    return () => clearTimeout(id);
  }, []);

  return (
    <Centered>
      <div className="logo">ARTAX</div>
      <Spinner />
      {slow && <p className="muted">{t('common.wakingUp')}</p>}
    </Centered>
  );
}

/**
 * Куда пускать водителя, решает сервер полем entry: мини-апп только
 * показывает соответствующий экран.
 */
function Routed({
  user,
  tab,
  onTab,
}: {
  user: SessionUser;
  tab: Tab;
  onTab: (tab: Tab) => void;
}) {
  const [session, setSession] = useState<SessionUser>(user);
  // Гость нажал «Присоединиться к парку». Это состояние клиента, а не
  // сервера: в контракте такого entry нет и быть не должно.
  const [joining, setJoining] = useState(false);

  if (joining) {
    return (
      <RegistrationScreen
        onDone={(u) => {
          setJoining(false);
          setSession(u);
        }}
        onBack={() => setJoining(false)}
        pendingReferralCode={session.pendingReferralCode ?? null}
        defaultFirstName={session.firstName}
        defaultLastName={session.lastName ?? ''}
        defaultPhone={session.phone ?? null}
      />
    );
  }

  switch (session.entry) {
    case 'ONBOARDING':
      return <OnboardingScreen onDone={setSession} />;
    case 'WAITING_LINK_CONFIRMATION':
      return <StatusScreen titleKey="onboarding.waitingTitle" textKey="onboarding.waitingText" />;
    case 'REGISTRATION_PENDING':
      // Заявка на рассмотрении — но доска остаётся открытой: ждать
      // неизвестно сколько перед пустым экраном незачем.
      return <GuestShell session={session} pending />;
    case 'REGISTRATION_NEEDS_FIX':
      return (
        <StatusScreen
          titleKey="registration.statusNeedsFix"
          text={session.entryReason ?? undefined}
          onRetry={() => setJoining(true)}
        />
      );
    case 'NOT_FOUND':
      return <StatusScreen titleKey="onboarding.notFoundTitle" textKey="onboarding.notFoundText" />;
    case 'GUEST':
      // Человека нет в парке — и это нормально: доска открыта ему тоже.
      // Ради таких она и сделана, а заодно у парка остаётся его контакт.
      return <GuestShell session={session} onJoin={() => setJoining(true)} />;
    case 'BLOCKED':
      return <StatusScreen titleKey="errors.FORBIDDEN" />;
    case 'CAR_OWNER_HOME':
      return <CarOwnerScreen />;
    default:
      break;
  }

  return (
    <div className="app">
      {tab === 'money' && <MoneyScreen />}
      {tab === 'rent' && (SHOW_PARK_RENT ? <RentScreen /> : <ListingsScreen />)}
      {tab === 'rating' && SHOW_RATING && <RatingScreen />}
      {tab === 'friends' && <FriendsScreen />}
      {tab === 'profile' && <ProfileScreen />}
      {/* Доска нужна всем, а не только тем, у кого договор с парком. */}
      <BottomNav current={tab} onChange={onTab} showRent={!SHOW_PARK_RENT || session.hasRentContract} />
    </div>
  );
}

/**
 * Что видит гость: доску объявлений и приглашение в парк.
 *
 * Денег, заказов и рейтинга у него нет, поэтому и вкладок нет — показывать
 * пустые экраны было бы издевательством.
 */
function GuestShell({
  session,
  onJoin,
  pending = false,
}: {
  session: SessionUser;
  onJoin?: () => void;
  pending?: boolean;
}) {
  const [tab, setTab] = useState<Tab>('rent');

  return (
    <div className="app">
      {tab === 'rent' ? (
        <ListingsScreen />
      ) : (
        <div className="screen">
          <Card hero>
            <div className="hero__label">
              {pending ? t('registration.pendingTitle') : t('registration.joinTitle')}
            </div>
            <p className="hero__note">
              {pending ? t('registration.pendingText') : t('registration.joinText')}
            </p>
          </Card>
          {!pending && onJoin && (
            <button className="btn btn--primary" onClick={onJoin}>
              {t('registration.joinButton')}
            </button>
          )}
        </div>
      )}
      {/* Вкладки те же, что у водителя: человек должен видеть, что его
          ждёт, а не гадать, есть ли в приложении что-то кроме доски. */}
      <BottomNav current={tab} onChange={setTab} showRent />
    </div>
  );
}
