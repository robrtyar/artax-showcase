import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { formatDram } from '@artax/shared';

import { api } from '../api';
import { Banner, Card, Row, Spinner } from '../components/Layout';
import { dateLocale, t } from '../i18n';

/**
 * Кабинет владельца машины (раздел 8 ТЗ).
 *
 * Владелец видит, работал ли водитель, что с арендой и сколько парк должен
 * ему перечислить. Заработок водителя здесь не показывается — ни общий,
 * ни по дням: сервер его просто не отдаёт.
 */
export function CarOwnerScreen() {
  const overview = useQuery({ queryKey: ['owner'], queryFn: () => api.ownerOverview() });
  const [openCarId, setOpenCarId] = useState<string | null>(null);

  if (overview.isPending) {
    return (
      <div className="app">
        <div className="screen">
          <div className="center">
            <Spinner />
          </div>
        </div>
      </div>
    );
  }

  if (!overview.data) {
    return (
      <div className="app">
        <div className="screen">
          <Banner kind="error">{t('errors.INTERNAL')}</Banner>
        </div>
      </div>
    );
  }

  const { cars, pendingPayout, payouts } = overview.data;

  return (
    <div className="app">
      <div className="screen" style={{ paddingBottom: 'var(--gap)' }}>
        <Card hero>
          <div className="hero__label">{t('owner.pendingPayout')}</div>
          <div className="hero__amount">{formatDram(pendingPayout)}</div>
        </Card>

        <div className="section-title">{t('owner.title')}</div>

        {cars.length === 0 && (
          <Card>
            <p className="muted">{t('owner.noCars')}</p>
          </Card>
        )}

        {cars.map((car) => (
          <Card key={car.carId}>
            <Row
              label={
                <>
                  {car.brand} {car.model}
                  <br />
                  <span className="muted">{car.plate}</span>
                </>
              }
              value={
                car.driver ? (
                  <span className={car.driver.onLineToday ? 'badge badge--ok' : 'badge'}>
                    {car.driver.onLineToday ? t('owner.onLine') : t('owner.notOnLine')}
                  </span>
                ) : (
                  <span className="badge">{t('owner.noDriver')}</span>
                )
              }
            />

            {car.driver && <Row label={t('owner.driver')} value={car.driver.name} />}

            {car.contract && (
              <>
                <Row label={t('rent.accrued')} value={formatDram(car.contract.accrued)} />
                <Row label={t('rent.paidShort')} value={formatDram(car.contract.paid)} />
                {car.contract.debt > 0 && (
                  <Row
                    label={t('rent.debt')}
                    value={<span style={{ color: 'var(--danger)' }}>{formatDram(car.contract.debt)}</span>}
                  />
                )}
                {car.contract.nextDueAt && (
                  <Row
                    label={t('owner.nextDue')}
                    value={new Date(car.contract.nextDueAt).toLocaleDateString(dateLocale())}
                  />
                )}
              </>
            )}

            <Row
              label={t('owner.quality')}
              value={
                <>
                  {car.quality.avgRating !== null ? car.quality.avgRating.toFixed(2) : '—'}
                  {car.quality.complaints > 0 && (
                    <span style={{ color: 'var(--danger)' }}>
                      {' '}
                      · {t('owner.complaints')}: {car.quality.complaints}
                    </span>
                  )}
                </>
              }
            />

            <button
              className="btn btn--secondary"
              style={{ marginTop: 12 }}
              onClick={() => setOpenCarId(openCarId === car.carId ? null : car.carId)}
            >
              {t('owner.days')}
            </button>

            {openCarId === car.carId && <CarDays carId={car.carId} />}
          </Card>
        ))}

        <div className="section-title">{t('owner.payouts')}</div>
        <Card>
          {payouts.length > 0 ? (
            payouts.map((p) => (
              <Row
                key={p.id}
                label={
                  <>
                    {new Date(p.periodStart).toLocaleDateString(dateLocale())} —{' '}
                    {new Date(p.periodEnd).toLocaleDateString(dateLocale())}
                    <br />
                    <span className="muted">{p.paidAt ? new Date(p.paidAt).toLocaleDateString(dateLocale()) : ''}</span>
                  </>
                }
                value={formatDram(p.amount)}
              />
            ))
          ) : (
            <p className="muted">{t('rent.noPayments')}</p>
          )}
        </Card>
      </div>
    </div>
  );
}

/** По дням: был ли водитель на линии, сколько часов и заказов. */
function CarDays({ carId }: { carId: string }) {
  const days = useQuery({ queryKey: ['owner-days', carId], queryFn: () => api.ownerDays(carId) });

  if (days.isPending) return <Spinner />;
  if (!days.data?.days.length) return <p className="muted">{t('owner.noDays')}</p>;

  return (
    <div style={{ marginTop: 12 }}>
      {days.data.days.map((d) => (
        <Row
          key={d.date}
          label={new Date(d.date).toLocaleDateString(dateLocale())}
          value={
            d.onLine ? (
              <span className="muted">
                {t('owner.minutes', { count: d.onlineMinutes })} ·{' '}
                {t('owner.ordersShort', { count: d.ordersCount })}
              </span>
            ) : (
              <span className="badge">{t('owner.offDay')}</span>
            )
          }
        />
      ))}
    </div>
  );
}
