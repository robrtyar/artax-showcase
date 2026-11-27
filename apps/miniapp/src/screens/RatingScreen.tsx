import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { formatDram, type RatingScreen as RatingScreenData } from '@artax/shared';

import { api } from '../api';
import { Banner, Card, Row, Spinner } from '../components/Layout';
import { dateLocale, errorText, plural, t } from '../i18n';
import { RaceBlock } from './RaceBlock';

const MEDALS = ['🥇', '🥈', '🥉'];

/**
 * Экран «Рейтинг» (раздел 7 ТЗ): переключатели номинации и лиги, срок до
 * итогов недели, пьедестал с суммами наград, список, карточка «Ваше место»
 * с подсказкой и архив наград.
 *
 * Заработок водителей здесь не показывается — его нет и в ответе сервера.
 */
export function RatingScreen() {
  const [nomination, setNomination] = useState('MOST_ORDERS');
  const [league, setLeague] = useState<string | null>(null);
  const [showArchive, setShowArchive] = useState(false);

  const rating = useQuery({
    queryKey: ['rating', nomination, league],
    queryFn: () => api.rating(nomination, league ?? undefined),
  });

  if (rating.isPending) {
    return (
      <div className="screen">
        <div className="center">
          <Spinner />
        </div>
      </div>
    );
  }

  if (rating.isError || !rating.data) {
    return (
      <div className="screen">
        <Banner kind="error">{errorText((rating.error as { code?: string })?.code)}</Banner>
        <button className="btn btn--secondary" onClick={() => rating.refetch()}>
          {t('common.retry')}
        </button>
      </div>
    );
  }

  const data = rating.data;

  return (
    <div className="screen">
      <div className="btn-group">
        {data.nominations.map((n) => (
          <button
            key={n}
            className="chip"
            aria-pressed={n === data.nomination}
            onClick={() => {
              setNomination(n);
              setLeague(null);
            }}
          >
            {t(`rating.nomination${n}`)}
          </button>
        ))}
      </div>

      {data.leagues.length > 0 && (
        <div className="btn-group">
          {data.leagues.map((l) => (
            <button
              key={l}
              className="chip"
              aria-pressed={l === data.league}
              onClick={() => setLeague(l)}
            >
              {t(`rating.league${l}`)}
            </button>
          ))}
        </div>
      )}

      <p className="muted" style={{ margin: 0 }}>
        {countdown(data.periodEndsAt)}
      </p>

      {data.podium.length === 0 ? (
        <Card>
          <p className="muted">{t('rating.noResults')}</p>
        </Card>
      ) : (
        <>
          <div className="section-title">{t('rating.podium')}</div>
          {data.podium.map((row) => (
            <Card key={row.driverId}>
              <Row
                label={
                  <>
                    <span style={{ fontSize: 20, marginRight: 8 }}>{MEDALS[row.place - 1]}</span>
                    {row.name}
                    <br />
                    <span className="muted">{metricLabel(row.metric, data.nomination, row)}</span>
                  </>
                }
                value={
                  row.award > 0 ? (
                    <span style={{ color: 'var(--accent)' }}>{formatDram(row.award)}</span>
                  ) : (
                    <span className="badge badge--warn">
                      {t('rating.noAward', { reason: row.skipReason ?? '' })}
                    </span>
                  )
                }
              />
            </Card>
          ))}
        </>
      )}

      {data.me && (
        <>
          <div className="section-title">{t('rating.yourPlace')}</div>
          <Card hero>
            <div className="hero__amount" style={{ fontSize: 32 }}>
              {data.me.place} {t('rating.place')}
            </div>
            <div className="hero__note">{metricLabel(data.me.metric, data.nomination, data.me)}</div>
            {data.hint && (
              <div className="hero__note" style={{ marginTop: 6 }}>
                {t('rating.toPlace', {
                  place: data.hint.targetPlace,
                  orders: data.hint.ordersNeeded,
                })}
              </div>
            )}
            {!data.me.awardEligible && data.me.skipReason && (
              <div className="hero__note" style={{ color: 'var(--warn)', marginTop: 6 }}>
                {t('rating.noAward', { reason: data.me.skipReason })}
              </div>
            )}
          </Card>
        </>
      )}

      {data.standings.length > 3 && (
        <Card>
          {data.standings.slice(3).map((row) => (
            <Row
              key={row.driverId}
              label={
                <>
                  {row.place}. {row.name}
                </>
              }
              value={<span className="muted">{metricLabel(row.metric, data.nomination, row)}</span>}
            />
          ))}
        </Card>
      )}

      <RaceBlock />

      <button className="btn btn--secondary" onClick={() => setShowArchive((v) => !v)}>
        {t('rating.archive')}
      </button>
      {showArchive && <Archive />}
    </div>
  );
}

function Archive() {
  const archive = useQuery({ queryKey: ['rating-archive'], queryFn: () => api.ratingArchive() });

  if (archive.isPending) return <Spinner />;
  if (!archive.data?.awards.length) {
    return (
      <Card>
        <p className="muted">{t('rating.archiveEmpty')}</p>
      </Card>
    );
  }

  return (
    <Card>
      {archive.data.awards.map((a) => (
        <Row
          key={a.id}
          label={
            <>
              {t(`rating.nomination${a.nomination}`)}, {a.place} {t('rating.place')}
              <br />
              <span className="muted">
                {t('rating.weekOf', { date: new Date(a.periodStart).toLocaleDateString(dateLocale()) })}
              </span>
            </>
          }
          value={
            a.awardAmount > 0 ? (
              formatDram(a.awardAmount)
            ) : (
              <span className="badge badge--warn">{a.skipReason ?? '—'}</span>
            )
          }
        />
      ))}
    </Card>
  );
}

/** Подпись к метрике зависит от номинации: заказы, оценка или прирост. */
function metricLabel(
  metric: number,
  nomination: string,
  row: { orders: number; avgRating: number | null },
): string {
  switch (nomination) {
    case 'BEST_RATING':
      return `${metric.toFixed(2)} ${t('rating.ratingUnit')} · ${plural(row.orders, 'rating.ordersUnit')}`;
    case 'GROWTH':
      return `+${Math.round(metric)}${t('rating.growthUnit')} · ${plural(row.orders, 'rating.ordersUnit')}`;
    case 'RECRUITER_OF_MONTH':
      return plural(metric, 'rating.recruiters');
    default:
      return plural(row.orders, 'rating.ordersUnit');
  }
}

/** Сколько осталось до итогов недели. */
function countdown(iso: string): string {
  const left = new Date(iso).getTime() - Date.now();
  if (left <= 0) return t('rating.endsSoon', { hours: 0 });

  const hours = Math.floor(left / 3_600_000);
  const days = Math.floor(hours / 24);
  return days > 0
    ? t('rating.ends', { days, hours: hours % 24 })
    : t('rating.endsSoon', { hours });
}
