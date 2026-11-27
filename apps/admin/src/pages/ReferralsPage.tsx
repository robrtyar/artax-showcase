import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { formatDram } from '@artax/shared';

import { api, ApiFailure } from '../api';

/** Человеческие подписи к признакам накрутки — оператор не должен читать коды. */
const FLAG_LABELS: Record<string, string> = {
  LICENSE_MATCH_EXISTING_DRIVER: 'ВУ совпадает с другим профилем в парке',
  PHONE_MATCH_EXISTING_DRIVER: 'Телефон совпадает с другим профилем в парке',
  PLATE_MATCH_EXISTING_DRIVER: 'Госномер уже был у другого водителя',
  LICENSE_MATCH_REFERRER: 'ВУ совпадает с пригласившим',
  PHONE_MATCH_REFERRER: 'Телефон совпадает с пригласившим',
  PAYOUT_ACCOUNT_MATCH_REFERRER: 'Реквизиты совпадают с пригласившим',
  CAR_MATCH_REFERRER: 'Машина та же, что у пригласившего',
};

const STATUS_LABELS: Record<string, string> = {
  REGISTERING: 'Регистрируется',
  ON_LINE: 'На линии',
  CONDITION_MET: 'Условие выполнено',
  REWARDED: 'Бонус начислен',
  EXPIRED: 'Срок истёк',
  BLOCKED: 'На проверке',
};

const BONUS_TYPE_LABELS: Record<string, string> = {
  NEWCOMER_GIFT: 'Подарок новичку',
  REFERRAL: 'За друга',
  RATING: 'За рейтинг',
  MANUAL: 'Ручное начисление',
};

const BONUS_STATUS_LABELS: Record<string, string> = {
  WAITING_CONDITION: 'Ждёт условия',
  ON_REVIEW: 'На проверке',
  GRANTED: 'Начислен',
  TRANSFERRED: 'Перечислен',
  CANCELLED: 'Отменён',
};

/**
 * Разделы «Рефералы» и «Бонусы» (раздел 9 ТЗ): связки с подсветкой совпадений
 * и очередь бонусов, которые ждут решения оператора.
 */
export function ReferralsPage() {
  const [section, setSection] = useState<'links' | 'bonuses'>('links');

  return (
    <>
      <div className="panel">
        <div className="tabs">
          <button className="tab" aria-current={section === 'links'} onClick={() => setSection('links')}>
            Связки
          </button>
          <button className="tab" aria-current={section === 'bonuses'} onClick={() => setSection('bonuses')}>
            Бонусы на проверке
          </button>
        </div>
      </div>

      {section === 'links' ? <Links /> : <Bonuses />}
    </>
  );
}

function Links() {
  const qc = useQueryClient();
  const referrals = useQuery({ queryKey: ['referrals'], queryFn: () => api.referrals() });
  const report = useQuery({ queryKey: ['referral-report'], queryFn: () => api.referralReport() });
  const [error, setError] = useState<string | null>(null);
  const [blocking, setBlocking] = useState<string | null>(null);
  const [reason, setReason] = useState('');

  const refresh = () => {
    void qc.invalidateQueries({ queryKey: ['referrals'] });
    void qc.invalidateQueries({ queryKey: ['referral-report'] });
  };

  const approve = useMutation({
    mutationFn: (id: string) => api.approveReferral(id),
    onSuccess: refresh,
    onError: (e) => setError(e instanceof ApiFailure ? e.message : 'Не удалось подтвердить'),
  });

  const block = useMutation({
    mutationFn: ({ id, reason }: { id: string; reason: string }) => api.blockReferral(id, reason),
    onSuccess: () => {
      setBlocking(null);
      setReason('');
      refresh();
    },
    onError: (e) => setError(e instanceof ApiFailure ? e.message : 'Не удалось отклонить'),
  });

  if (referrals.isPending) return <div className="panel">Загрузка…</div>;

  return (
    <>
      {error && <div className="panel error">{error}</div>}

      {report.data && (
        <div className="panel">
          <div className="stat">
            <div>
              <div className="muted">Выплачено бонусами</div>
              <div className="stat__value">{formatDram(report.data.paidOut)}</div>
            </div>
            <div>
              <div className="muted">Накоплено по связкам</div>
              <div className="stat__value">{formatDram(report.data.accrued)}</div>
            </div>
            <div>
              <div className="muted">Активных водителей</div>
              <div className="stat__value">{report.data.activeDrivers}</div>
            </div>
          </div>
        </div>
      )}

      <div className="panel">
        <h2>Связки «пригласивший — друг»</h2>
        {referrals.data?.length === 0 && <p className="muted">Связок пока нет.</p>}

        {referrals.data?.map((r) => (
          <div
            key={r.id}
            className="panel"
            style={{
              marginBottom: 12,
              borderColor: r.fraudFlags.length > 0 ? 'var(--warn)' : 'var(--border)',
            }}
          >
            <div className="stat" style={{ marginBottom: 10 }}>
              <div>
                <div className="muted">Пригласил</div>
                <div>
                  {r.referrer.lastName} {r.referrer.firstName}
                </div>
                <div className="muted">
                  {r.referrer.phone} · код {r.referrer.referralCode}
                </div>
              </div>
              <div>
                <div className="muted">Друг</div>
                <div>
                  {r.friend.lastName} {r.friend.firstName}
                </div>
                <div className="muted">{r.friend.phone}</div>
              </div>
              <div>
                <div className="muted">Прогресс</div>
                <div className="stat__value">
                  {r.ordersCounted} заказов
                  {r.expiresAt && <div className="muted">процент до {new Date(r.expiresAt).toLocaleDateString()}</div>}
                </div>
                <div className="muted">накоплено {formatDram(r.accruedBonus)}</div>
              </div>
              <div>
                <div className="muted">Статус</div>
                <span className={r.status === 'BLOCKED' ? 'pill pill--progress' : 'pill'}>
                  {STATUS_LABELS[r.status] ?? r.status}
                </span>
              </div>
            </div>

            {r.fraudFlags.length > 0 && (
              <div style={{ marginBottom: 10 }}>
                <div className="muted">Совпадения, которые стоит проверить:</div>
                <ul style={{ margin: '6px 0 0', paddingLeft: 18 }}>
                  {r.fraudFlags.map((f) => (
                    <li key={f} style={{ color: 'var(--warn)' }}>
                      {FLAG_LABELS[f] ?? f}
                    </li>
                  ))}
                </ul>
              </div>
            )}

            {r.blockedReason && <p className="muted">Причина: {r.blockedReason}</p>}

            {r.bonuses.length > 0 && (
              <p className="muted">
                Бонусы:{' '}
                {r.bonuses
                  .map((b) => `${BONUS_TYPE_LABELS[b.type] ?? b.type} ${formatDram(b.amount)} — ${BONUS_STATUS_LABELS[b.status] ?? b.status}`)
                  .join('; ')}
              </p>
            )}

            {blocking === r.id ? (
              <div>
                <input
                  placeholder="Причина отклонения — её увидит водитель"
                  value={reason}
                  onChange={(e) => setReason(e.target.value)}
                />
                <div className="actions" style={{ marginTop: 6 }}>
                  <button
                    className="btn btn--danger"
                    disabled={reason.trim().length < 3 || block.isPending}
                    onClick={() => block.mutate({ id: r.id, reason: reason.trim() })}
                  >
                    Отклонить
                  </button>
                  <button className="btn" onClick={() => setBlocking(null)}>
                    Отмена
                  </button>
                </div>
              </div>
            ) : (
              <div className="actions">
                {r.status === 'BLOCKED' && (
                  <button className="btn btn--primary" disabled={approve.isPending} onClick={() => approve.mutate(r.id)}>
                    Подтвердить связку
                  </button>
                )}
                <button className="btn btn--danger" onClick={() => setBlocking(r.id)}>
                  Отклонить
                </button>
              </div>
            )}
          </div>
        ))}
      </div>
    </>
  );
}

function Bonuses() {
  const qc = useQueryClient();
  const bonuses = useQuery({ queryKey: ['bonuses'], queryFn: () => api.bonuses() });
  const [error, setError] = useState<string | null>(null);
  const [cancelling, setCancelling] = useState<string | null>(null);
  const [reason, setReason] = useState('');

  const refresh = () => void qc.invalidateQueries({ queryKey: ['bonuses'] });

  const transfer = useMutation({
    mutationFn: (id: string) => api.transferBonus(id),
    onSuccess: refresh,
    onError: (e) => setError(e instanceof ApiFailure ? e.message : 'Не удалось перечислить'),
  });

  const cancel = useMutation({
    mutationFn: ({ id, reason }: { id: string; reason: string }) => api.cancelBonus(id, reason),
    onSuccess: () => {
      setCancelling(null);
      setReason('');
      refresh();
    },
    onError: (e) => setError(e instanceof ApiFailure ? e.message : 'Не удалось отменить'),
  });

  if (bonuses.isPending) return <div className="panel">Загрузка…</div>;
  if (!bonuses.data?.length) return <div className="panel muted">Бонусов на проверке нет.</div>;

  return (
    <>
      {error && <div className="panel error">{error}</div>}
      <div className="panel">
        <h2>Бонусы</h2>
        <table>
          <thead>
            <tr>
              <th>Водитель</th>
              <th>Бонус</th>
              <th className="num">Сумма</th>
              <th>Куда</th>
              <th>Статус</th>
              <th>Действия</th>
            </tr>
          </thead>
          <tbody>
            {bonuses.data.map((b) => (
              <tr key={b.id}>
                <td data-label="Водитель">
                  {b.driver.lastName} {b.driver.firstName}
                  <div className="muted">{b.driver.phone}</div>
                </td>
                <td data-label="Бонус">
                  {BONUS_TYPE_LABELS[b.type] ?? b.type}
                  {b.reason && <div className="muted">{b.reason}</div>}
                  {b.referral && b.referral.fraudFlags.length > 0 && (
                    <div style={{ color: 'var(--warn)' }}>
                      {b.referral.fraudFlags.map((f) => FLAG_LABELS[f] ?? f).join('; ')}
                    </div>
                  )}
                </td>
                <td data-label="Сумма" className="num">
                  {formatDram(b.amount)}
                </td>
                <td data-label="Куда">
                  <span className="pill">
                    {b.usage === 'COMMISSION_ONLY' ? 'только на комиссии' : 'можно вывести'}
                  </span>
                </td>
                <td data-label="Статус">
                  <span className="pill">{BONUS_STATUS_LABELS[b.status] ?? b.status}</span>
                </td>
                <td data-label="Действия">
                  {cancelling === b.id ? (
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
                          onClick={() => cancel.mutate({ id: b.id, reason: reason.trim() })}
                        >
                          Отменить
                        </button>
                        <button className="btn" onClick={() => setCancelling(null)}>
                          Назад
                        </button>
                      </div>
                    </div>
                  ) : (
                    <div className="actions">
                      <button
                        className="btn btn--primary"
                        disabled={transfer.isPending}
                        onClick={() => transfer.mutate(b.id)}
                      >
                        Перечислить во Fleet
                      </button>
                      <button className="btn btn--danger" onClick={() => setCancelling(b.id)}>
                        Отменить
                      </button>
                    </div>
                  )}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </>
  );
}
