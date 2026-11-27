import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { LOCALES, type Locale } from '@artax/shared';

import { api } from '../api';
import { CarTariffs } from '../components/CarTariffs';
import { InstallCard } from '../components/InstallCard';
import { Card, Spinner } from '../components/Layout';
import { ActionRow, HeroBanner, IconTile, Segmented } from '../components/ui';
import { dateLocale, getLocale, setLocale, t } from '../i18n';
import { CarChangeScreen } from './CarChangeScreen';

const LOCALE_NAMES: Record<Locale, string> = { hy: 'Հայերեն', ru: 'Русский', en: 'English' };

export function ProfileScreen() {
  const profile = useQuery({ queryKey: ['profile'], queryFn: () => api.profile() });
  // Значок «Чемпион месяца» виден и в профиле, и в рейтинге (раздел 7 ТЗ).
  const badges = useQuery({ queryKey: ['race-badges'], queryFn: () => api.raceBadges() });
  const [changingCar, setChangingCar] = useState(false);

  if (changingCar) return <CarChangeScreen onClose={() => setChangingCar(false)} />;

  if (profile.isPending) {
    return (
      <div className="screen">
        <div className="center">
          <Spinner />
        </div>
      </div>
    );
  }
  if (!profile.data) {
    return (
      <div className="screen">
        <p className="muted">{t('errors.INTERNAL')}</p>
      </div>
    );
  }

  const p = profile.data;

  return (
    <div className="screen">
      <HeroBanner
        variant="profile"
        label={t('profile.heroLabel')}
        title={`${p.lastName} ${p.firstName}`}
        subtitle={p.hiredAt ? t('profile.tenure', { date: new Date(p.hiredAt).toLocaleDateString(dateLocale()) }) : undefined}
      />

      {badges.data && badges.data.length > 0 && (
        <Card>
          {badges.data.map((b) => (
            <div key={b.month} className="list-item">
              <IconTile icon="trophy" />
              <div className="list-item__text">
                <div style={{ fontWeight: 700 }}>{b.isFinal ? t('rating.raceFinal') : t('rating.raceChampion')}</div>
                <div className="list-item__sub">
                  {new Date(b.month).toLocaleDateString(dateLocale(), { month: 'long', year: 'numeric' })}
                </div>
              </div>
            </div>
          ))}
        </Card>
      )}

      <Card>
        <div className="card-head">
          <IconTile icon="car" size="lg" />
          <div className="card-head__text">
            <div className="card-head__label">{t('profile.carLabel')}</div>
            {p.car ? (
              <>
                <div className="card-head__title">
                  {[`${p.car.brand} ${p.car.model}`, p.car.year || null].filter(Boolean).join(', ')}
                </div>
                <div className="card-head__sub">
                  {t('registration.carPlate')}: {p.car.plate}
                </div>
              </>
            ) : (
              <div className="card-head__sub">{t('carChange.noCar')}</div>
            )}
          </div>
        </div>
        <div style={{ marginTop: 14 }}>
          <ActionRow
            icon="swap"
            title={p.car ? t('carChange.button') : t('carChange.add')}
            onClick={() => setChangingCar(true)}
          />
        </div>
      </Card>

      {p.car && <CarTariffs brand={p.car.brand} model={p.car.model} year={p.car.year || null} />}

      <Card>
        <div className="card-title">{t('profile.payoutAccount')}</div>
        <div className="card-head">
          <IconTile icon="card" />
          <div className="card-head__text">
            <div style={{ fontWeight: 700 }}>Idram</div>
            <div className="card-head__title" style={{ letterSpacing: '0.04em' }}>
              {p.payoutAccount?.masked ?? '—'}
            </div>
            <div className="card-head__sub">{t('profile.changeAccountHint')}</div>
          </div>
        </div>
        <div style={{ marginTop: 14 }}>
          {p.operatorPhone ? (
            <ActionRow
              icon="phone"
              tone="yellow"
              title={t('profile.changeAccount')}
              subtitle={p.operatorPhone}
              href={`tel:${p.operatorPhone.replace(/[^\d+]/g, '')}`}
            />
          ) : (
            <button className="btn btn--secondary" disabled>
              {t('profile.changeAccount')}
            </button>
          )}
        </div>
      </Card>

      <InstallCard />

      <div className="section-title">{t('profile.language')}</div>
      <Segmented
        value={getLocale()}
        onChange={(loc: Locale) => {
          setLocale(loc);
          void api.setLocale(loc);
          void profile.refetch();
        }}
        options={LOCALES.map((loc) => ({ value: loc, label: LOCALE_NAMES[loc] }))}
      />

      <Card>
        <div className="code-box">
          <span className="muted" style={{ flex: 1 }}>
            {t('friends.yourCode')}
          </span>
          <span className="code-box__code" style={{ flex: 'none', fontSize: 22 }}>
            {p.referralCode}
          </span>
        </div>
      </Card>

      <p className="muted">{t('profile.notificationsMandatory')}</p>
    </div>
  );
}
