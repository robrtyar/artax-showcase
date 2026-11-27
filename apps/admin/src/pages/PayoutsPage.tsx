import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { formatDram } from '@artax/shared';

import { api, type ApiFailure, type PayoutRow } from '../api';

const STATUS_PILL: Record<string, string> = {
  NEW: 'pill--new',
  IN_PROGRESS: 'pill--progress',
  PAID: 'pill--paid',
  REJECTED: 'pill--rejected',
};

const STATUS_TITLE: Record<string, string> = {
  NEW: 'Новая',
  IN_PROGRESS: 'В работе',
  PAID: 'Выплачено',
  REJECTED: 'Отклонено',
};

/** Очередь заявок на выплату (раздел 9 ТЗ). */
export function PayoutsPage() {
  const [status, setStatus] = useState<string>('');
  const qc = useQueryClient();
  const payouts = useQuery({ queryKey: ['payouts', status], queryFn: () => api.payouts(status || undefined) });

  const refresh = () => qc.invalidateQueries({ queryKey: ['payouts'] });

  const take = useMutation({ mutationFn: (id: string) => api.payoutTake(id), onSuccess: refresh });
  const paid = useMutation({ mutationFn: (id: string) => api.payoutPaid(id), onSuccess: refresh });
  const reject = useMutation({
    mutationFn: ({ id, reason }: { id: string; reason: string }) => api.payoutReject(id, reason),
    onSuccess: refresh,
  });
  const outcome = useMutation({
    mutationFn: ({ id, value }: { id: string; value: 'sent' | 'not_sent' }) => api.payoutTransferOutcome(id, value),
    onSuccess: refresh,
  });
  // Ошибку показываем: отказ Idram или «перевод уже запускался» оператор
  // должен увидеть, а не гадать, почему заявка не закрылась.
  const failed = [take, paid, reject, outcome].find((m) => m.isError);

  return (
    <>
      <div className="panel">
        <div className="stat">
          <div>
            <div className="muted">Выплачено за сегодня</div>
            <div className="stat__value">{formatDram(payouts.data?.today.amount ?? 0)}</div>
          </div>
          <div>
            <div className="muted">Заявок закрыто</div>
            <div className="stat__value">{payouts.data?.today.count ?? 0}</div>
          </div>
          <div style={{ marginLeft: 'auto', minWidth: 180 }}>
            <label style={{ margin: 0 }}>
              <span>Статус</span>
              <select value={status} onChange={(e) => setStatus(e.target.value)}>
                <option value="">Новые и в работе</option>
                <option value="NEW">Новые</option>
                <option value="IN_PROGRESS">В работе</option>
                <option value="PAID">Выплаченные</option>
                <option value="REJECTED">Отклонённые</option>
              </select>
            </label>
          </div>
        </div>
      </div>

      <div className="panel">
        <h2>Заявки</h2>
        {failed && <p className="error">{(failed.error as ApiFailure).message}</p>}
        {payouts.isPending && <p className="muted">Загрузка…</p>}
        {payouts.data?.items.length === 0 && <p className="muted">Очередь пуста.</p>}

        {payouts.data && payouts.data.items.length > 0 && (
          <table>
            <thead>
              <tr>
                <th>Водитель</th>
                <th>Реквизиты</th>
                <th className="num">Сумма</th>
                <th className="num">Баланс</th>
                <th>Статус</th>
                <th>Создана</th>
                <th>Действия</th>
              </tr>
            </thead>
            <tbody>
              {payouts.data.items.map((p) => (
                <PayoutRowView
                  key={p.id}
                  row={p}
                  busy={take.isPending || paid.isPending || reject.isPending || outcome.isPending}
                  onTake={() => take.mutate(p.id)}
                  onPaid={() => paid.mutate(p.id)}
                  onOutcome={(value) => {
                    const text =
                      value === 'sent'
                        ? 'Перевод есть в кабинете Idram? Заявка закроется как выплаченная, второй перевод не уйдёт.'
                        : 'Перевода в кабинете Idram нет? После этого заявку можно выплатить заново или отклонить.';
                    if (window.confirm(text)) outcome.mutate({ id: p.id, value });
                  }}
                  onReject={(reason) => reject.mutate({ id: p.id, reason })}
                />
              ))}
            </tbody>
          </table>
        )}
      </div>
    </>
  );
}

function PayoutRowView({
  row,
  busy,
  onTake,
  onPaid,
  onOutcome,
  onReject,
}: {
  row: PayoutRow;
  busy: boolean;
  onTake: () => void;
  onPaid: () => void;
  onOutcome: (value: 'sent' | 'not_sent') => void;
  onReject: (reason: string) => void;
}) {
  const [rejecting, setRejecting] = useState(false);
  const [reason, setReason] = useState('');
  const open = row.status === 'NEW' || row.status === 'IN_PROGRESS';
  // Перевод ушёл, а ответа от Idram нет: обычные кнопки тут опасны,
  // оператор сначала сверяется с кабинетом.
  const unknownTransfer = open && row.transferStartedAt !== null && row.externalTxId === null;

  return (
    <tr>
      <td data-label="Водитель">
        {row.driver.lastName} {row.driver.firstName}
        <div className="muted">{row.driver.phone}</div>
      </td>
      <td data-label="Реквизиты">
        {row.payoutAccount?.accountMasked ?? '—'}
        <div className="muted">{row.payoutAccount?.provider ?? ''}</div>
      </td>
      <td data-label="Сумма" className="num">
        {formatDram(row.amount)}
        {row.source === 'PARK_FUNDS' && <div className="muted">из средств парка</div>}
      </td>
      <td data-label="Баланс" className="num">
        {formatDram(row.driver.lastBalance)}
      </td>
      <td data-label="Статус">
        <span className={`pill ${STATUS_PILL[row.status] ?? ''}`}>
          {STATUS_TITLE[row.status] ?? row.status}
        </span>
        {row.autoApproved && (
          <div className="muted">{open ? 'автовыплата не прошла' : 'автовыплата'}</div>
        )}
        {open && row.rejectionReason && <div className="muted">{row.rejectionReason}</div>}
      </td>
      <td data-label="Создана">{new Date(row.createdAt).toLocaleString()}</td>
      <td data-label="Действия">
        {unknownTransfer && (
          <div className="actions">
            <button className="btn btn--primary" disabled={busy} onClick={() => onOutcome('sent')}>
              Деньги дошли
            </button>
            <button className="btn" disabled={busy} onClick={() => onOutcome('not_sent')}>
              Не дошли
            </button>
          </div>
        )}
        {open && !unknownTransfer && !rejecting && (
          <div className="actions">
            {row.status === 'NEW' && (
              <button className="btn" disabled={busy} onClick={onTake}>
                В работу
              </button>
            )}
            <button className="btn btn--primary" disabled={busy} onClick={onPaid}>
              Подтвердить
            </button>
            <button className="btn btn--danger" disabled={busy} onClick={() => setRejecting(true)}>
              Отклонить
            </button>
          </div>
        )}
        {rejecting && (
          <div>
            <input
              placeholder="Причина — её увидит водитель"
              value={reason}
              onChange={(e) => setReason(e.target.value)}
            />
            <div className="actions" style={{ marginTop: 6 }}>
              <button
                className="btn btn--danger"
                disabled={reason.trim().length < 3 || busy}
                onClick={() => {
                  onReject(reason.trim());
                  setRejecting(false);
                  setReason('');
                }}
              >
                Отклонить
              </button>
              <button className="btn" onClick={() => setRejecting(false)}>
                Отмена
              </button>
            </div>
          </div>
        )}
      </td>
    </tr>
  );
}
