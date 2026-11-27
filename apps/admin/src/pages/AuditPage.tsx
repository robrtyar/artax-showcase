import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';

import { api } from '../api';

/**
 * Журнал: все действия с деньгами, бонусами и реквизитами.
 * Записи нельзя менять и удалять — проверка целостности показывает,
 * что цепочка хэшей не нарушена.
 */
export function AuditPage() {
  const [action, setAction] = useState('');
  const [entityId, setEntityId] = useState('');
  const entries = useQuery({
    queryKey: ['audit', action, entityId],
    queryFn: () => api.audit({ action: action || undefined, entityId: entityId || undefined }),
  });
  const [verify, setVerify] = useState<{ ok: boolean; checked: number; brokenAtId?: string } | null>(null);

  return (
    <>
      <div className="panel">
        <div style={{ display: 'flex', gap: 12, flexWrap: 'wrap', alignItems: 'flex-end' }}>
          <label style={{ flex: 1, minWidth: 180, margin: 0 }}>
            <span>Действие</span>
            <input value={action} onChange={(e) => setAction(e.target.value)} placeholder="PAYOUT_PAID" />
          </label>
          <label style={{ flex: 1, minWidth: 180, margin: 0 }}>
            <span>ID объекта</span>
            <input value={entityId} onChange={(e) => setEntityId(e.target.value)} />
          </label>
          <button
            className="btn"
            onClick={async () => setVerify(await api.auditVerify())}
          >
            Проверить целостность
          </button>
        </div>
        {verify && (
          <p className={verify.ok ? 'muted' : 'error'} style={{ marginBottom: 0 }}>
            {verify.ok
              ? `Цепочка в порядке, проверено записей: ${verify.checked}`
              : `Цепочка нарушена на записи ${verify.brokenAtId}`}
          </p>
        )}
      </div>

      <div className="panel">
        <h2>Записи</h2>
        {entries.isPending && <p className="muted">Загрузка…</p>}
        {entries.data?.length === 0 && <p className="muted">Ничего не найдено.</p>}
        {entries.data && entries.data.length > 0 && (
          <table>
            <thead>
              <tr>
                <th>Когда</th>
                <th>Кто</th>
                <th>Действие</th>
                <th>Что произошло</th>
                <th>Почему</th>
              </tr>
            </thead>
            <tbody>
              {entries.data.map((e) => (
                <tr key={e.id}>
                  <td data-label="Когда">{new Date(e.at).toLocaleString()}</td>
                  <td data-label="Кто">
                    {e.actorName ?? e.actorType}
                    <div className="muted">{e.actorType}</div>
                  </td>
                  <td data-label="Действие">
                    <span className="pill">{e.action}</span>
                  </td>
                  <td data-label="Что произошло">
                    {e.summary}
                    <div className="muted">
                      {e.entityType} {e.entityId ?? ''}
                    </div>
                  </td>
                  <td data-label="Почему">{e.reason ?? '—'}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </div>
    </>
  );
}
