import { useQuery } from '@tanstack/react-query';

import { api } from '../api';

/**
 * Первый этап разработки по ТЗ: проверить на реальном ключе, что из нужного
 * списка Fleet API отдаёт, а что нет. Эта страница и есть такой отчёт.
 */
export function FleetPage() {
  const data = useQuery({
    queryKey: ['fleet-capabilities'],
    queryFn: () => api.fleetCapabilities(),
    refetchInterval: false,
  });

  if (data.isPending) return <div className="panel">Проверяем доступ к платформе…</div>;
  if (data.isError) return <div className="panel error">Не удалось проверить доступ.</div>;

  return (
    <div className="panel">
      <h2>Доступ к Fleet API</h2>
      <p className="muted">
        Провайдер: {data.data.provider}
        {data.data.minutesSinceLastSuccess !== null &&
          ` · последний успешный ответ ${data.data.minutesSinceLastSuccess} мин назад`}
      </p>

      <table>
        <thead>
          <tr>
            <th>Метод</th>
            <th>Для чего</th>
            <th>Обязательность</th>
            <th>Доступен</th>
            <th>Примечание</th>
          </tr>
        </thead>
        <tbody>
          {data.data.capabilities.map((c) => (
            <tr key={c.method}>
              <td data-label="Метод">{c.method}</td>
              <td data-label="Для чего">{c.purpose}</td>
              <td data-label="Обязательность">
                {c.requirement === 'required' ? 'обязательно' : 'можно обойти'}
              </td>
              <td data-label="Доступен">
                <span
                  className={
                    c.available === true
                      ? 'pill pill--paid'
                      : c.available === false
                        ? 'pill pill--rejected'
                        : 'pill pill--progress'
                  }
                >
                  {c.available === true ? 'да' : c.available === false ? 'нет' : 'проверить вручную'}
                </span>
              </td>
              <td data-label="Примечание">{c.note ?? '—'}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
