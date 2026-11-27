import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';

import { api, ApiFailure } from '../api';

const GROUP_TITLES: Record<string, string> = {
  general: 'Общее',
  payout: 'Выплаты',
  failure_mode: 'Режим сбоя платформы',
  bonus: 'Бонусы',
  referral: 'Рефералы',
  rating: 'Рейтинг',
  race: 'Гонка месяца',
  rent: 'Аренда',
  fleet: 'Платформа',
};

/**
 * Все суммы, пороги и сроки из ТЗ — здесь, а не в коде.
 * Настройки с пометкой «только владелец» сервер не даст изменить оператору.
 */
export function SettingsPage() {
  const qc = useQueryClient();
  const settings = useQuery({ queryKey: ['settings'], queryFn: () => api.settings() });
  const [error, setError] = useState<string | null>(null);

  const save = useMutation({
    mutationFn: ({ key, value }: { key: string; value: unknown }) => api.setSetting(key, value),
    onSuccess: () => {
      setError(null);
      void qc.invalidateQueries({ queryKey: ['settings'] });
    },
    onError: (e) => setError(e instanceof ApiFailure ? e.message : 'Не удалось сохранить'),
  });

  if (settings.isPending) return <div className="panel">Загрузка…</div>;

  const groups = new Map<string, typeof settings.data>();
  for (const s of settings.data ?? []) {
    const list = groups.get(s.group) ?? [];
    list.push(s);
    groups.set(s.group, list);
  }

  return (
    <>
      {error && <div className="panel error">{error}</div>}
      <WorkRules />
      {[...groups.entries()].map(([group, items]) => (
        <div className="panel" key={group}>
          <h2>{GROUP_TITLES[group] ?? group}</h2>
          {items?.map((s) => (
            <SettingField
              key={s.key}
              setting={s}
              onSave={(value) => save.mutate({ key: s.key, value })}
              busy={save.isPending}
            />
          ))}
        </div>
      ))}
    </>
  );
}

function SettingField({
  setting,
  onSave,
  busy,
}: {
  setting: { key: string; label: string; hint?: string; type: string; value: unknown; ownerOnly?: boolean };
  onSave: (value: unknown) => void;
  busy: boolean;
}) {
  const [draft, setDraft] = useState(() =>
    setting.type === 'json' ? JSON.stringify(setting.value) : String(setting.value ?? ''),
  );

  if (setting.type === 'bool') {
    return (
      <label style={{ display: 'flex', gap: 10, alignItems: 'flex-start' }}>
        <input
          type="checkbox"
          style={{ width: 'auto', marginTop: 3 }}
          checked={Boolean(setting.value)}
          disabled={busy}
          onChange={(e) => onSave(e.target.checked)}
        />
        <span style={{ margin: 0 }}>
          {setting.label}
          {setting.ownerOnly && <span className="pill" style={{ marginLeft: 6 }}>только владелец</span>}
          {setting.hint && <div className="muted">{setting.hint}</div>}
        </span>
      </label>
    );
  }

  const changed =
    draft !== (setting.type === 'json' ? JSON.stringify(setting.value) : String(setting.value ?? ''));

  return (
    <label>
      <span>
        {setting.label}
        {setting.ownerOnly && <span className="pill" style={{ marginLeft: 6 }}>только владелец</span>}
      </span>
      <div style={{ display: 'flex', gap: 8 }}>
        <input value={draft} onChange={(e) => setDraft(e.target.value)} />
        <button
          className="btn btn--primary"
          disabled={!changed || busy}
          onClick={() =>
            onSave(setting.type === 'json' ? safeJson(draft) : numericTypes.has(setting.type) ? Number(draft) : draft)
          }
        >
          Сохранить
        </button>
      </div>
      {setting.hint && <div className="muted">{setting.hint}</div>}
    </label>
  );
}

const numericTypes = new Set(['int', 'money', 'percent']);

function safeJson(raw: string): unknown {
  try {
    return JSON.parse(raw);
  } catch {
    return raw;
  }
}

/**
 * Условия работы из Fleet и ставки комиссии парка по каждому.
 *
 * Fleet отдаёт только названия («2%», «Штатный 3,5»), самого процента в API
 * нет. Поэтому ставку проставляет владелец парка здесь, и именно от неё
 * считается реферальный бонус для водителей на этом условии. Пока ставка
 * не задана, бонус по таким водителям не начисляется — это честнее, чем
 * считать по чужому проценту.
 */
function WorkRules() {
  const qc = useQueryClient();
  const rules = useQuery({ queryKey: ['work-rules'], queryFn: () => api.workRules() });
  const [draft, setDraft] = useState<Record<string, string>>({});
  const [error, setError] = useState<string | null>(null);

  const refresh = () => void qc.invalidateQueries({ queryKey: ['work-rules'] });

  const sync = useMutation({
    mutationFn: () => api.syncWorkRules(),
    onSuccess: refresh,
    onError: (e) => setError(e instanceof ApiFailure ? e.message : 'Не удалось обновить список'),
  });

  const save = useMutation({
    mutationFn: ({ id, bp }: { id: string; bp: number | null }) => api.setWorkRuleCommission(id, bp),
    onSuccess: () => {
      setError(null);
      refresh();
    },
    onError: (e) => setError(e instanceof ApiFailure ? e.message : 'Не удалось сохранить ставку'),
  });

  if (rules.isPending) return <div className="panel">Загрузка условий работы…</div>;

  return (
    <div className="panel">
      <h2>Условия работы и комиссия</h2>
      <p className="muted">
        Список приходит из Fleet. Процент комиссии Fleet не отдаёт — задайте его здесь:
        от него считается реферальный бонус. Для ставки 3,5% введите 3,5.
      </p>

      {error && <p className="error">{error}</p>}

      {rules.data?.length === 0 ? (
        <p className="muted">Список пуст — нажмите «Обновить из Fleet».</p>
      ) : (
        <table>
          <thead>
            <tr>
              <th>Условие</th>
              <th className="num">Водителей</th>
              <th>Комиссия, %</th>
              <th>Статус</th>
            </tr>
          </thead>
          <tbody>
            {rules.data?.map((r) => {
              const current = r.commissionBp === null ? '' : String(r.commissionBp / 100);
              const value = draft[r.id] ?? current;
              const changed = value !== current;

              return (
                <tr key={r.id}>
                  <td data-label="Условие">
                    {r.name}
                    {!r.isEnabled && <div className="muted">выключено во Fleet</div>}
                  </td>
                  <td data-label="Водителей" className="num">
                    {r.driversCount}
                  </td>
                  <td data-label="Комиссия, %">
                    <div style={{ display: 'flex', gap: 8 }}>
                      <input
                        value={value}
                        inputMode="decimal"
                        placeholder="не задана"
                        onChange={(e) => setDraft({ ...draft, [r.id]: e.target.value })}
                      />
                      <button
                        className="btn btn--primary"
                        disabled={!changed || save.isPending}
                        onClick={() => {
                          const normalized = value.replace(',', '.').trim();
                          const bp = normalized === '' ? null : Math.round(Number(normalized) * 100);
                          if (bp !== null && (!Number.isFinite(bp) || bp < 0 || bp > 10_000)) {
                            setError('Процент должен быть от 0 до 100');
                            return;
                          }
                          save.mutate({ id: r.id, bp });
                        }}
                      >
                        Сохранить
                      </button>
                    </div>
                  </td>
                  <td data-label="Статус">
                    {r.commissionBp === null ? (
                      <span className="pill pill--progress">бонус не начисляется</span>
                    ) : (
                      <span className="pill pill--paid">{r.commissionBp / 100}%</span>
                    )}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      )}

      <button className="btn" style={{ marginTop: 12 }} disabled={sync.isPending} onClick={() => sync.mutate()}>
        Обновить из Fleet
      </button>
    </div>
  );
}
