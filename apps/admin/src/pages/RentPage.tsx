import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { formatDram } from '@artax/shared';

import { api, ApiFailure } from '../api';

type Section = 'contracts' | 'debts' | 'owners';

/**
 * Раздел «Аренда» (раздел 9 ТЗ): машины и владельцы, договоры, долги,
 * выплаты владельцам. Договор заключают водитель и владелец между собой —
 * парк только ведёт учёт, поэтому здесь нет ничего про подписание.
 */
export function RentPage() {
  const [section, setSection] = useState<Section>('contracts');

  return (
    <>
      <div className="panel">
        <div className="tabs">
          <button className="tab" aria-current={section === 'contracts'} onClick={() => setSection('contracts')}>
            Договоры
          </button>
          <button className="tab" aria-current={section === 'debts'} onClick={() => setSection('debts')}>
            Долги
          </button>
          <button className="tab" aria-current={section === 'owners'} onClick={() => setSection('owners')}>
            Владельцы и машины
          </button>
        </div>
      </div>

      {section === 'contracts' && <Contracts />}
      {section === 'debts' && <Debts />}
      {section === 'owners' && <Owners />}
    </>
  );
}

// ── Договоры ─────────────────────────────────────────────────────────────────

function Contracts() {
  const qc = useQueryClient();
  const contracts = useQuery({ queryKey: ['rent-contracts'], queryFn: () => api.rentContracts() });
  const owners = useQuery({ queryKey: ['rent-owners'], queryFn: () => api.rentOwners() });
  const cars = useQuery({ queryKey: ['rent-cars'], queryFn: () => api.rentCars() });
  const drivers = useQuery({ queryKey: ['drivers'], queryFn: () => api.driversList() });

  const [form, setForm] = useState({
    driverId: '',
    ownerId: '',
    carId: '',
    amount: '',
    period: 'DAY' as 'DAY' | 'WEEK',
    dueHours: '24',
    startsAt: new Date().toISOString().slice(0, 10),
    parkPercentBp: '',
  });
  const [error, setError] = useState<string | null>(null);

  const create = useMutation({
    mutationFn: () =>
      api.createContract({
        driverId: form.driverId,
        ownerId: form.ownerId,
        carId: form.carId,
        amount: Number(form.amount),
        period: form.period,
        dueHours: Number(form.dueHours),
        startsAt: new Date(form.startsAt).toISOString(),
        parkPercentBp: form.parkPercentBp ? Number(form.parkPercentBp) : undefined,
      }),
    onSuccess: () => {
      setError(null);
      setForm({ ...form, driverId: '', carId: '', amount: '' });
      void qc.invalidateQueries({ queryKey: ['rent-contracts'] });
    },
    onError: (e) => setError(e instanceof ApiFailure ? e.message : 'Не удалось создать договор'),
  });

  const ready = form.driverId && form.ownerId && form.carId && Number(form.amount) > 0;

  return (
    <>
      <div className="panel">
        <h2>Новый договор</h2>
        <label>
          <span>Водитель</span>
          <select value={form.driverId} onChange={(e) => setForm({ ...form, driverId: e.target.value })}>
            <option value="">— выберите —</option>
            {drivers.data?.map((d) => (
              <option key={d.id} value={d.id}>
                {d.lastName} {d.firstName} · {d.phone}
              </option>
            ))}
          </select>
        </label>

        <label>
          <span>Владелец машины</span>
          <select value={form.ownerId} onChange={(e) => setForm({ ...form, ownerId: e.target.value })}>
            <option value="">— выберите —</option>
            {owners.data?.map((o) => (
              <option key={o.id} value={o.id}>
                {o.fullName} · {o.phone}
              </option>
            ))}
          </select>
        </label>

        <label>
          <span>Машина</span>
          <select value={form.carId} onChange={(e) => setForm({ ...form, carId: e.target.value })}>
            <option value="">— выберите —</option>
            {cars.data
              ?.filter((c) => !form.ownerId || c.owner?.id === form.ownerId)
              .map((c) => (
                <option key={c.id} value={c.id} disabled={c.rentContracts.length > 0}>
                  {c.plate} · {c.brand} {c.model}
                  {c.rentContracts.length > 0 ? ' (занята)' : ''}
                </option>
              ))}
          </select>
        </label>

        <label>
          <span>Сумма аренды, ֏</span>
          <input
            value={form.amount}
            inputMode="numeric"
            onChange={(e) => setForm({ ...form, amount: e.target.value.replace(/\D/g, '') })}
          />
        </label>

        <label>
          <span>Период</span>
          <select
            value={form.period}
            onChange={(e) => setForm({ ...form, period: e.target.value as 'DAY' | 'WEEK' })}
          >
            <option value="DAY">День</option>
            <option value="WEEK">Неделя</option>
          </select>
        </label>

        <label>
          <span>Часов на оплату с начала периода</span>
          <input
            value={form.dueHours}
            inputMode="numeric"
            onChange={(e) => setForm({ ...form, dueHours: e.target.value.replace(/\D/g, '') })}
          />
        </label>

        <label>
          <span>Дата начала</span>
          <input
            type="date"
            value={form.startsAt}
            onChange={(e) => setForm({ ...form, startsAt: e.target.value })}
          />
        </label>

        <label>
          <span>Процент парка, basis points (пусто — общий по умолчанию)</span>
          <input
            value={form.parkPercentBp}
            inputMode="numeric"
            placeholder="350 = 3,5%"
            onChange={(e) => setForm({ ...form, parkPercentBp: e.target.value.replace(/\D/g, '') })}
          />
        </label>

        {error && <p className="error">{error}</p>}
        <button className="btn btn--primary" disabled={!ready || create.isPending} onClick={() => create.mutate()}>
          Создать договор
        </button>
      </div>

      <div className="panel">
        <h2>Действующие договоры</h2>
        {contracts.isPending && <p className="muted">Загрузка…</p>}
        {contracts.data?.length === 0 && <p className="muted">Договоров пока нет.</p>}
        {contracts.data && contracts.data.length > 0 && (
          <table>
            <thead>
              <tr>
                <th>Машина</th>
                <th>Водитель</th>
                <th>Владелец</th>
                <th className="num">Аренда</th>
                <th className="num">Начислено</th>
                <th className="num">Оплачено</th>
                <th className="num">Долг</th>
                <th>Статус</th>
              </tr>
            </thead>
            <tbody>
              {contracts.data.map((c) => {
                const accrued = c.invoices.reduce((s, i) => s + i.amountDue, 0);
                const paid = c.invoices.reduce((s, i) => s + i.amountPaid, 0);
                const debt = Math.max(0, accrued - paid);
                return (
                  <tr key={c.id}>
                    <td data-label="Машина">
                      {c.car.plate}
                      <div className="muted">
                        {c.car.brand} {c.car.model}
                      </div>
                    </td>
                    <td data-label="Водитель">
                      {c.driver.lastName} {c.driver.firstName}
                      <div className="muted">{c.driver.phone}</div>
                    </td>
                    <td data-label="Владелец">{c.owner.fullName}</td>
                    <td data-label="Аренда" className="num">
                      {formatDram(c.amount)}
                      <div className="muted">{c.period === 'WEEK' ? 'за неделю' : 'за день'}</div>
                    </td>
                    <td data-label="Начислено" className="num">
                      {formatDram(accrued)}
                    </td>
                    <td data-label="Оплачено" className="num">
                      {formatDram(paid)}
                    </td>
                    <td data-label="Долг" className="num">
                      {debt > 0 ? <span style={{ color: 'var(--danger)' }}>{formatDram(debt)}</span> : '—'}
                    </td>
                    <td data-label="Статус">
                      <span className="pill">{c.status}</span>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        )}
      </div>
    </>
  );
}

// ── Долги ────────────────────────────────────────────────────────────────────

function Debts() {
  const debts = useQuery({ queryKey: ['rent-debts'], queryFn: () => api.rentDebts() });

  if (debts.isPending) return <div className="panel">Загрузка…</div>;
  if (!debts.data?.length) return <div className="panel muted">Долгов нет.</div>;

  return (
    <div className="panel">
      <h2>Просроченная аренда</h2>
      <table>
        <thead>
          <tr>
            <th>Машина</th>
            <th>Водитель</th>
            <th>Владелец</th>
            <th className="num">Долг</th>
            <th>Срок был</th>
            <th className="num">Дней</th>
          </tr>
        </thead>
        <tbody>
          {debts.data.map((d) => (
            <tr key={d.invoiceId}>
              <td data-label="Машина">{d.plate}</td>
              <td data-label="Водитель">
                {d.driverName}
                <div className="muted">{d.driverPhone}</div>
              </td>
              <td data-label="Владелец">{d.ownerName}</td>
              <td data-label="Долг" className="num">
                <span style={{ color: 'var(--danger)' }}>{formatDram(d.amountLeft)}</span>
              </td>
              <td data-label="Срок был">{new Date(d.dueAt).toLocaleString()}</td>
              <td data-label="Дней" className="num">
                {d.daysOverdue}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

// ── Владельцы и машины ───────────────────────────────────────────────────────

function Owners() {
  const qc = useQueryClient();
  const owners = useQuery({ queryKey: ['rent-owners'], queryFn: () => api.rentOwners() });
  const cars = useQuery({ queryKey: ['rent-cars'], queryFn: () => api.rentCars() });

  const [owner, setOwner] = useState({ fullName: '', phone: '', note: '' });
  const [car, setCar] = useState({ brand: '', model: '', year: '', plate: '', ownerId: '' });
  const [error, setError] = useState<string | null>(null);

  const refresh = () => {
    void qc.invalidateQueries({ queryKey: ['rent-owners'] });
    void qc.invalidateQueries({ queryKey: ['rent-cars'] });
  };

  const createOwner = useMutation({
    mutationFn: () => api.createOwner({ ...owner, note: owner.note || undefined }),
    onSuccess: () => {
      setOwner({ fullName: '', phone: '', note: '' });
      refresh();
    },
    onError: (e) => setError(e instanceof ApiFailure ? e.message : 'Не удалось добавить владельца'),
  });

  const createCar = useMutation({
    mutationFn: () =>
      api.createCar({
        brand: car.brand,
        model: car.model,
        year: Number(car.year),
        plate: car.plate,
        ownerId: car.ownerId || undefined,
      }),
    onSuccess: () => {
      setCar({ brand: '', model: '', year: '', plate: '', ownerId: '' });
      refresh();
    },
    onError: (e) => setError(e instanceof ApiFailure ? e.message : 'Не удалось добавить машину'),
  });

  const payOwner = useMutation({
    mutationFn: (ownerId: string) => api.payOwner(ownerId),
    onSuccess: refresh,
    onError: (e) => setError(e instanceof ApiFailure ? e.message : 'Не удалось отметить выплату'),
  });

  return (
    <>
      {error && <div className="panel error">{error}</div>}

      <div className="panel">
        <h2>Новый владелец машины</h2>
        <p className="muted">
          Вход он получит сам: откроет бота и поделится этим же номером — роль выдастся по совпадению.
        </p>
        <label>
          <span>ФИО</span>
          <input value={owner.fullName} onChange={(e) => setOwner({ ...owner, fullName: e.target.value })} />
        </label>
        <label>
          <span>Телефон</span>
          <input
            value={owner.phone}
            placeholder="+374 77 123456"
            onChange={(e) => setOwner({ ...owner, phone: e.target.value })}
          />
        </label>
        <label>
          <span>Заметка</span>
          <input value={owner.note} onChange={(e) => setOwner({ ...owner, note: e.target.value })} />
        </label>
        <button
          className="btn btn--primary"
          disabled={owner.fullName.length < 2 || owner.phone.replace(/\D/g, '').length < 8}
          onClick={() => createOwner.mutate()}
        >
          Добавить
        </button>
      </div>

      <div className="panel">
        <h2>Новая машина</h2>
        <label>
          <span>Марка</span>
          <input value={car.brand} onChange={(e) => setCar({ ...car, brand: e.target.value })} />
        </label>
        <label>
          <span>Модель</span>
          <input value={car.model} onChange={(e) => setCar({ ...car, model: e.target.value })} />
        </label>
        <label>
          <span>Год</span>
          <input
            value={car.year}
            inputMode="numeric"
            onChange={(e) => setCar({ ...car, year: e.target.value.replace(/\D/g, '').slice(0, 4) })}
          />
        </label>
        <label>
          <span>Госномер</span>
          <input value={car.plate} onChange={(e) => setCar({ ...car, plate: e.target.value })} />
        </label>
        <label>
          <span>Владелец</span>
          <select value={car.ownerId} onChange={(e) => setCar({ ...car, ownerId: e.target.value })}>
            <option value="">— без владельца —</option>
            {owners.data?.map((o) => (
              <option key={o.id} value={o.id}>
                {o.fullName}
              </option>
            ))}
          </select>
        </label>
        <button
          className="btn btn--primary"
          disabled={!car.brand || !car.model || Number(car.year) < 1990 || car.plate.length < 5}
          onClick={() => createCar.mutate()}
        >
          Добавить
        </button>
      </div>

      <div className="panel">
        <h2>Владельцы</h2>
        {owners.data?.length === 0 && <p className="muted">Владельцев пока нет.</p>}
        {owners.data && owners.data.length > 0 && (
          <table>
            <thead>
              <tr>
                <th>ФИО</th>
                <th>Телефон</th>
                <th>Машины</th>
                <th>Telegram</th>
                <th className="num">К выплате</th>
                <th>Действия</th>
              </tr>
            </thead>
            <tbody>
              {owners.data.map((o) => (
                <tr key={o.id}>
                  <td data-label="ФИО">{o.fullName}</td>
                  <td data-label="Телефон">{o.phone}</td>
                  <td data-label="Машины">{o.cars.map((c) => c.plate).join(', ') || '—'}</td>
                  <td data-label="Telegram">
                    <span className={o.linked ? 'pill pill--paid' : 'pill'}>
                      {o.linked ? 'привязан' : 'не входил'}
                    </span>
                  </td>
                  <td data-label="К выплате" className="num">
                    {formatDram(o.pendingPayout)}
                  </td>
                  <td data-label="Действия">
                    <button
                      className="btn btn--primary"
                      disabled={o.pendingPayout <= 0 || payOwner.isPending}
                      onClick={() => payOwner.mutate(o.id)}
                    >
                      Выплачено
                    </button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </div>

      <div className="panel">
        <h2>Машины</h2>
        {cars.data?.length === 0 && <p className="muted">Машин пока нет.</p>}
        {cars.data && cars.data.length > 0 && (
          <table>
            <thead>
              <tr>
                <th>Госномер</th>
                <th>Машина</th>
                <th>Владелец</th>
                <th>Договор</th>
              </tr>
            </thead>
            <tbody>
              {cars.data.map((c) => (
                <tr key={c.id}>
                  <td data-label="Госномер">{c.plate}</td>
                  <td data-label="Машина">
                    {c.brand} {c.model} · {c.year}
                  </td>
                  <td data-label="Владелец">{c.owner?.fullName ?? '—'}</td>
                  <td data-label="Договор">
                    <span className={c.rentContracts.length > 0 ? 'pill pill--paid' : 'pill'}>
                      {c.rentContracts.length > 0 ? 'действует' : 'свободна'}
                    </span>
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
