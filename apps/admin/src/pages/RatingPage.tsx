import { useEffect, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { formatDram } from '@artax/shared';

import { api, ApiFailure } from '../api';

const NOMINATION_LABELS: Record<string, string> = {
  MOST_ORDERS: 'Больше заказов',
  BEST_RATING: 'Лучшая оценка',
  NEWCOMER: 'Новичок',
  GROWTH: 'Рост',
  RECRUITER_OF_MONTH: 'Рекрутер месяца',
};

const LEAGUE_LABELS: Record<string, string> = {
  FULL_DAY: 'Полный день',
  PART_TIME: 'Подработка',
};

/**
 * Раздел «Рейтинг» в админке (раздел 9 ТЗ): итоги недели и подтверждение
 * наград. Итоги подводятся автоматически, но деньги начисляет человек.
 */
export function RatingPage() {
  const [section, setSection] = useState<'results' | 'race'>('results');

  return (
    <>
      <div className="panel">
        <div className="tabs">
          <button className="tab" aria-current={section === 'results'} onClick={() => setSection('results')}>
            Итоги недели
          </button>
          <button className="tab" aria-current={section === 'race'} onClick={() => setSection('race')}>
            Гонка месяца
          </button>
        </div>
      </div>

      {section === 'results' ? <WeekResults /> : <RacePanel />}
    </>
  );
}

function WeekResults() {
  const qc = useQueryClient();
  const periods = useQuery({ queryKey: ['rating-periods'], queryFn: () => api.ratingPeriods() });
  const [periodId, setPeriodId] = useState<string>('');
  const [error, setError] = useState<string | null>(null);
  const [rejecting, setRejecting] = useState<string | null>(null);
  const [reason, setReason] = useState('');

  // Открываем последнюю подведённую неделю, чтобы не выбирать её руками.
  useEffect(() => {
    if (!periodId && periods.data?.length) setPeriodId(periods.data[0]?.id ?? '');
  }, [periods.data, periodId]);

  const results = useQuery({
    queryKey: ['rating-results', periodId],
    queryFn: () => api.ratingResults(periodId),
    enabled: Boolean(periodId),
  });

  const refresh = () => void qc.invalidateQueries({ queryKey: ['rating-results', periodId] });

  const approve = useMutation({
    mutationFn: (id: string) => api.approveAward(id),
    onSuccess: refresh,
    onError: (e) => setError(e instanceof ApiFailure ? e.message : 'Не удалось подтвердить награду'),
  });

  const reject = useMutation({
    mutationFn: ({ id, reason }: { id: string; reason: string }) => api.rejectAward(id, reason),
    onSuccess: () => {
      setRejecting(null);
      setReason('');
      refresh();
    },
    onError: (e) => setError(e instanceof ApiFailure ? e.message : 'Не удалось отклонить'),
  });

  if (periods.isPending) return <div className="panel">Загрузка…</div>;
  if (!periods.data?.length) {
    return <div className="panel muted">Итоги недель ещё не подводились.</div>;
  }

  return (
    <>
      {error && <div className="panel error">{error}</div>}

      <div className="panel">
        <label style={{ margin: 0, maxWidth: 420 }}>
          <span>Неделя</span>
          <select value={periodId} onChange={(e) => setPeriodId(e.target.value)}>
            {periods.data.map((p) => (
              <option key={p.id} value={p.id}>
                {new Date(p.startsAt).toLocaleDateString()} — {new Date(p.endsAt).toLocaleDateString()}
                {p.finalizedAt ? '' : ' (не подведена)'}
              </option>
            ))}
          </select>
        </label>
      </div>

      <div className="panel">
        <h2>Награды на подтверждение</h2>
        {results.isPending && <p className="muted">Загрузка…</p>}
        {results.data?.length === 0 && <p className="muted">Призовых мест за эту неделю нет.</p>}

        {results.data && results.data.length > 0 && (
          <table>
            <thead>
              <tr>
                <th>Номинация</th>
                <th>Место</th>
                <th>Водитель</th>
                <th className="num">Результат</th>
                <th className="num">Награда</th>
                <th>Статус</th>
                <th>Действия</th>
              </tr>
            </thead>
            <tbody>
              {results.data.map((r) => (
                <tr key={r.id}>
                  <td data-label="Номинация">
                    {NOMINATION_LABELS[r.nomination] ?? r.nomination}
                    {r.league && <div className="muted">{LEAGUE_LABELS[r.league] ?? r.league}</div>}
                  </td>
                  <td data-label="Место">{r.place}</td>
                  <td data-label="Водитель">
                    {r.driver.lastName} {r.driver.firstName}
                    <div className="muted">{r.driver.phone}</div>
                  </td>
                  <td data-label="Результат" className="num">
                    {r.metric}
                  </td>
                  <td data-label="Награда" className="num">
                    {r.awardAmount > 0 ? formatDram(r.awardAmount) : '—'}
                    {r.skipReason && <div style={{ color: 'var(--warn)' }}>{r.skipReason}</div>}
                  </td>
                  <td data-label="Статус">
                    <span className={r.approvedAt ? 'pill pill--paid' : 'pill pill--new'}>
                      {r.approvedAt ? 'подтверждена' : r.awardAmount > 0 ? 'ждёт решения' : 'без награды'}
                    </span>
                  </td>
                  <td data-label="Действия">
                    {r.awardAmount > 0 && !r.approvedAt && rejecting !== r.id && (
                      <div className="actions">
                        <button
                          className="btn btn--primary"
                          disabled={approve.isPending}
                          onClick={() => approve.mutate(r.id)}
                        >
                          Подтвердить
                        </button>
                        <button className="btn btn--danger" onClick={() => setRejecting(r.id)}>
                          Отклонить
                        </button>
                      </div>
                    )}
                    {rejecting === r.id && (
                      <div>
                        <input
                          placeholder="Причина — её увидит водитель"
                          value={reason}
                          onChange={(e) => setReason(e.target.value)}
                        />
                        <div className="actions" style={{ marginTop: 6 }}>
                          <button
                            className="btn btn--danger"
                            disabled={reason.trim().length < 3}
                            onClick={() => reject.mutate({ id: r.id, reason: reason.trim() })}
                          >
                            Отклонить
                          </button>
                          <button className="btn" onClick={() => setRejecting(null)}>
                            Назад
                          </button>
                        </div>
                      </div>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </div>
    </>
  );
}

const INVITE_STATUS_LABELS: Record<string, string> = {
  QUEUED: 'в резерве',
  INVITED: 'приглашён',
  ACCEPTED: 'подтвердил',
  DECLINED: 'отказался',
  EXPIRED: 'не ответил',
};

/**
 * Гонка месяца: список отобранных и их ответы, дата, место и ссылка
 * на видео. Чемпиона можно назначить только из подтвердивших участие.
 */
function RacePanel() {
  const qc = useQueryClient();
  const races = useQuery({ queryKey: ['races'], queryFn: () => api.races() });
  const [error, setError] = useState<string | null>(null);
  const [draft, setDraft] = useState<Record<string, { heldAt: string; place: string; videoUrl: string }>>({});

  const refresh = () => void qc.invalidateQueries({ queryKey: ['races'] });

  const update = useMutation({
    mutationFn: ({ id, body }: { id: string; body: Record<string, string> }) => api.updateRace(id, body),
    onSuccess: () => {
      setError(null);
      refresh();
    },
    onError: (e) => setError(e instanceof ApiFailure ? e.message : 'Не удалось сохранить'),
  });

  const quarterFinal = useMutation({
    mutationFn: () => api.createQuarterFinal(),
    onSuccess: refresh,
    onError: (e) => setError(e instanceof ApiFailure ? e.message : 'Не удалось собрать финал'),
  });

  if (races.isPending) return <div className="panel">Загрузка…</div>;
  if (!races.data?.length) {
    return (
      <div className="panel">
        <p className="muted">Гонок пока нет — отбор запускается после подведения итогов месяца.</p>
        <button className="btn" onClick={() => quarterFinal.mutate()}>
          Собрать квартальный финал
        </button>
      </div>
    );
  }

  return (
    <>
      {error && <div className="panel error">{error}</div>}

      <div className="panel">
        <button className="btn" onClick={() => quarterFinal.mutate()} disabled={quarterFinal.isPending}>
          Собрать квартальный финал
        </button>
        <p className="muted" style={{ marginBottom: 0 }}>
          В финал приглашаются чемпионы последних трёх месяцев.
        </p>
      </div>

      {races.data.map((race) => {
        const d = draft[race.id] ?? {
          heldAt: race.heldAt?.slice(0, 10) ?? '',
          place: race.place ?? '',
          videoUrl: race.videoUrl ?? '',
        };
        const accepted = race.invites.filter((i) => i.status === 'ACCEPTED');

        return (
          <div className="panel" key={race.id}>
            <h2>
              {new Date(race.month).toLocaleDateString(undefined, { month: 'long', year: 'numeric' })}
              {race.isFinal && ' · квартальный финал'}
            </h2>

            <label>
              <span>Дата гонки</span>
              <input
                type="date"
                value={d.heldAt}
                onChange={(e) => setDraft({ ...draft, [race.id]: { ...d, heldAt: e.target.value } })}
              />
            </label>
            <label>
              <span>Место проведения</span>
              <input
                value={d.place}
                onChange={(e) => setDraft({ ...draft, [race.id]: { ...d, place: e.target.value } })}
              />
            </label>
            <label>
              <span>Ссылка на видео</span>
              <input
                value={d.videoUrl}
                placeholder="https://"
                onChange={(e) => setDraft({ ...draft, [race.id]: { ...d, videoUrl: e.target.value } })}
              />
            </label>
            <button
              className="btn btn--primary"
              disabled={update.isPending}
              onClick={() =>
                update.mutate({
                  id: race.id,
                  body: {
                    ...(d.heldAt ? { heldAt: new Date(d.heldAt).toISOString() } : {}),
                    ...(d.place ? { place: d.place } : {}),
                    ...(d.videoUrl ? { videoUrl: d.videoUrl } : {}),
                  },
                })
              }
            >
              Сохранить
            </button>

            <label style={{ marginTop: 16 }}>
              <span>Чемпион — только из подтвердивших участие</span>
              <select
                value={race.winner?.id ?? ''}
                onChange={(e) =>
                  e.target.value &&
                  update.mutate({ id: race.id, body: { winnerDriverId: e.target.value } })
                }
              >
                <option value="">— не назначен —</option>
                {accepted.map((i) => (
                  <option key={i.driver.id} value={i.driver.id}>
                    {i.driver.lastName} {i.driver.firstName}
                  </option>
                ))}
              </select>
            </label>

            <h2 style={{ marginTop: 16 }}>Отобранные</h2>
            <table>
              <thead>
                <tr>
                  <th>Очередь</th>
                  <th>Водитель</th>
                  <th>Статус</th>
                  <th>Согласие на съёмку</th>
                  <th>Срок ответа</th>
                </tr>
              </thead>
              <tbody>
                {race.invites.map((i) => (
                  <tr key={i.id}>
                    <td data-label="Очередь">{i.queueOrder}</td>
                    <td data-label="Водитель">
                      {i.driver.lastName} {i.driver.firstName}
                      <div className="muted">{i.driver.phone}</div>
                    </td>
                    <td data-label="Статус">
                      <span className={i.status === 'ACCEPTED' ? 'pill pill--paid' : 'pill'}>
                        {INVITE_STATUS_LABELS[i.status] ?? i.status}
                      </span>
                    </td>
                    <td data-label="Согласие на съёмку">
                      {i.consentAt ? new Date(i.consentAt).toLocaleString() : '—'}
                    </td>
                    <td data-label="Срок ответа">
                      {i.expiresAt ? new Date(i.expiresAt).toLocaleString() : '—'}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        );
      })}
    </>
  );
}
