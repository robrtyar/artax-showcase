import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { formatDram, type Listing, type ListingPeriod } from '@artax/shared';

import { api, ApiFailure } from '../api';

const STATUS_LABELS: Record<string, string> = {
  ACTIVE: 'На доске',
  CLOSED: 'Снято автором',
  HIDDEN: 'Скрыто оператором',
};

const PERIOD_LABELS: Record<ListingPeriod, string> = {
  DAY: 'день',
  WEEK: 'неделя',
  MONTH: 'месяц',
};

type AdminListing = Listing & {
  reports: Array<{ reason: string; createdAt: string }>;
  hiddenReason: string | null;
};

/**
 * Доска объявлений глазами оператора.
 *
 * Объявления публикуются сразу, без проверки: иначе оператор становится
 * узким местом и доска, ради которой всё затевалось, не наполнится. Его дело
 * здесь — разбирать жалобы и убирать мусор задним числом.
 */
export function ListingsPage() {
  const queryClient = useQueryClient();
  const [onlyReported, setOnlyReported] = useState(true);

  const q = useQuery({
    queryKey: ['admin-listings', onlyReported],
    queryFn: () => api.listings(onlyReported),
  });

  const hide = useMutation({
    mutationFn: ({ id, reason }: { id: string; reason: string }) => api.hideListing(id, reason),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: ['admin-listings'] }),
  });

  const restore = useMutation({
    mutationFn: (id: string) => api.restoreListing(id),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: ['admin-listings'] }),
  });

  return (
    <section>
      <h2>Объявления</h2>

      <label className="muted" style={{ display: 'inline-flex', alignItems: 'center', gap: 8, marginBottom: 16 }}>
        <input
          type="checkbox"
          checked={onlyReported}
          onChange={(e) => setOnlyReported(e.target.checked)}
        />
        только с жалобами
      </label>

      {q.isPending && <p className="muted">Загружаем…</p>}
      {q.isError && <p className="error">{(q.error as ApiFailure).message}</p>}
      {q.data?.length === 0 && (
        <p className="muted">{onlyReported ? 'Жалоб нет.' : 'Объявлений пока нет.'}</p>
      )}

      {q.data?.map((l: AdminListing) => (
        <article key={l.id} className="panel" style={{ marginBottom: 16 }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 12, marginBottom: 6 }}>
            <strong style={{ fontSize: 17 }}>
              {[l.brand, l.model, l.year].filter(Boolean).join(' ') || 'Без названия'}
            </strong>
            <span className="pill">{STATUS_LABELS[l.status] ?? l.status}</span>
          </div>

          <div className="muted">
            {l.kind === 'OFFER' ? 'Сдают' : 'Ищут'}
            {l.price !== null && ` · ${formatDram(l.price)} / ${PERIOD_LABELS[l.pricePeriod]}`}
            {l.city && ` · ${l.city}`}
            {` · ${l.author.firstName}`}
            {l.author.isParkDriver ? ' (водитель парка)' : ''}
          </div>

          {l.photos.length > 0 && (
            <div style={{ display: 'flex', gap: 6, margin: '8px 0', flexWrap: 'wrap' }}>
              {l.photos.map((url) => (
                <img
                  key={url}
                  src={url}
                  alt=""
                  style={{ width: 120, height: 90, objectFit: 'cover', borderRadius: 8 }}
                />
              ))}
            </div>
          )}

          <p style={{ whiteSpace: 'pre-wrap' }}>{l.terms}</p>

          <div className="muted">
            Связь:{' '}
            {[
              l.contact.telegram && `Telegram @${l.contact.telegram}`,
              l.contact.whatsapp && `WhatsApp ${l.contact.whatsapp}`,
              l.contact.phone && `тел. ${l.contact.phone}`,
            ]
              .filter(Boolean)
              .join(' · ')}
          </div>

          {l.reports.length > 0 && (
            <div className="error" style={{ marginTop: 8 }}>
              <strong>Жалобы ({l.reports.length}):</strong>
              <ul>
                {l.reports.map((r, i) => (
                  <li key={i}>{r.reason}</li>
                ))}
              </ul>
            </div>
          )}

          {l.hiddenReason && <p className="muted">Причина скрытия: {l.hiddenReason}</p>}

          <div className="actions" style={{ marginTop: 12 }}>
            {l.status === 'HIDDEN' ? (
              <button
                className="btn"
                disabled={restore.isPending}
                onClick={() => restore.mutate(l.id)}
              >
                Вернуть на доску
              </button>
            ) : (
              <button
                className="btn btn--danger"
                disabled={hide.isPending}
                onClick={() => {
                  const reason = window.prompt('Почему скрываем? Автор увидит эту причину.');
                  if (reason && reason.trim().length >= 3) {
                    hide.mutate({ id: l.id, reason: reason.trim() });
                  }
                }}
              >
                Скрыть
              </button>
            )}
          </div>
        </article>
      ))}

      {(hide.isError || restore.isError) && (
        <p className="error">{((hide.error ?? restore.error) as ApiFailure).message}</p>
      )}
    </section>
  );
}
