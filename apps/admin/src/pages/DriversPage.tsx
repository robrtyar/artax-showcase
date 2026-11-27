import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { formatDram } from '@artax/shared';

import { api, ApiFailure, type DriverRow } from '../api';

function phone(v: string | null | undefined): string {
  const d = (v ?? '').replace(/\D/g, '');
  return d ? `+${d}` : '—';
}

/**
 * Водители: поиск и «номер для входа».
 *
 * Номер для входа нужен, когда Telegram у водителя на другом номере, чем
 * профиль во Fleet, а завести Telegram на рабочий номер он не может.
 */
export function DriversPage() {
  const [q, setQ] = useState('');
  const [search, setSearch] = useState('');
  const drivers = useQuery({ queryKey: ['drivers', search], queryFn: () => api.drivers(search) });

  return (
    <>
      <div className="panel">
        <h2>Водители</h2>
        <form
          className="actions"
          onSubmit={(e) => {
            e.preventDefault();
            setSearch(q.trim());
          }}
        >
          <input
            style={{ flex: 1 }}
            placeholder="Фамилия, имя, телефон или госномер"
            value={q}
            onChange={(e) => setQ(e.target.value)}
          />
          <button className="btn btn--primary" type="submit">
            Найти
          </button>
        </form>
      </div>

      {drivers.isPending && <div className="panel">Загрузка…</div>}
      {drivers.data?.length === 0 && <div className="panel muted">Никого не нашли.</div>}
      {drivers.data?.map((d) => <DriverCard key={d.id} driver={d} />)}
    </>
  );
}

/**
 * Перевод водителю на Idram прямо из админки: сумма — подтверждение — деньги
 * уходят сразу, тем же путём, что и «Подтвердить» в «Выплатах».
 */
function SendPayout({ driverId, onClose }: { driverId: string; onClose: () => void }) {
  const qc = useQueryClient();
  // Ключ один на открытую форму: повторное нажатие не создаст второй перевод.
  const [key] = useState(() => `${driverId}-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`);
  const [amount, setAmount] = useState('');
  const [confirming, setConfirming] = useState(false);
  const info = useQuery({ queryKey: ['driver-available', driverId], queryFn: () => api.driverAvailable(driverId) });
  const send = useMutation({
    mutationFn: () => api.sendPayout(driverId, Number(amount), key),
    onSuccess: async () => {
      await qc.invalidateQueries({ queryKey: ['payouts'] });
    },
  });
  const value = Number(amount);
  const max = info.data?.available ?? 0;
  const failure = send.error as ApiFailure | null;

  if (send.isSuccess) {
    return (
      <div className="panel" style={{ marginTop: 12 }}>
        <p>
          {send.data.status === 'PAID'
            ? `Готово: ${formatDram(send.data.amount)} отправлено на Idram, водителю ушло уведомление.`
            : `Заявка на ${formatDram(send.data.amount)} создана, статус: ${send.data.status}. Проверьте её в «Выплатах».`}
        </p>
        <button className="btn" onClick={onClose}>
          Закрыть
        </button>
      </div>
    );
  }

  return (
    <div className="panel" style={{ marginTop: 12 }}>
      {info.isPending && <p className="muted">Проверяю баланс во Fleet…</p>}
      {info.data && (
        <table>
          <tbody>
            <tr>
              <td className="muted" style={{ width: 180 }}>Доступно к выводу</td>
              <td>
                <strong>{formatDram(info.data.available)}</strong>
              </td>
            </tr>
            <tr>
              <td className="muted">Баланс в Яндекс Про</td>
              <td>
                {formatDram(info.data.fleetBalance)}
                {info.data.bonusesHeldInFleet > 0 && (
                  <span className="muted"> · из них бонусы не для вывода {formatDram(info.data.bonusesHeldInFleet)}</span>
                )}
              </td>
            </tr>
            <tr>
              <td className="muted">Куда</td>
              <td>{info.data.account ? `Idram ${info.data.account.accountMasked}` : '— реквизиты не заданы'}</td>
            </tr>
          </tbody>
        </table>
      )}

      {!confirming ? (
        <>
          <label>
            <span>Сумма, ֏</span>
            <input
              inputMode="numeric"
              value={amount}
              onChange={(e) => setAmount(e.target.value.replace(/\D/g, '').slice(0, 7))}
              placeholder={max ? `до ${max}` : ''}
            />
          </label>
          {value > max && info.data && <p className="muted">Больше, чем доступно к выводу.</p>}
          <div className="actions">
            <button
              className="btn btn--primary"
              disabled={!info.data?.account || value <= 0 || value > max}
              onClick={() => setConfirming(true)}
            >
              Отправить {value > 0 ? formatDram(value) : ''}
            </button>
            <button className="btn" onClick={onClose}>
              Отмена
            </button>
          </div>
        </>
      ) : (
        <>
          <p>
            Перевести <strong>{formatDram(value)}</strong> на Idram {info.data?.account?.accountMasked}? Сумма спишется
            с баланса водителя в Яндекс Про и сразу уйдёт переводом. Отменить перевод после отправки нельзя.
          </p>
          <div className="actions">
            <button className="btn btn--primary" disabled={send.isPending} onClick={() => send.mutate()}>
              {send.isPending ? 'Отправляю…' : 'Да, перевести'}
            </button>
            <button className="btn" disabled={send.isPending} onClick={() => setConfirming(false)}>
              Назад
            </button>
          </div>
        </>
      )}
      {failure && <p style={{ color: 'var(--danger, #e5484d)' }}>{failure.message}</p>}
    </div>
  );
}

function DriverCard({ driver: d }: { driver: DriverRow }) {
  const [paying, setPaying] = useState(false);
  const qc = useQueryClient();
  const [open, setOpen] = useState(false);
  const [newPhone, setNewPhone] = useState('');
  const [comment, setComment] = useState('');

  const save = useMutation({
    mutationFn: (phoneValue: string | null) => api.setLoginPhone(d.id, phoneValue, comment.trim()),
    onSuccess: async () => {
      setNewPhone('');
      setComment('');
      setOpen(false);
      await qc.invalidateQueries({ queryKey: ['drivers'] });
    },
  });
  const failure = save.error as ApiFailure | null;

  return (
    <div className="panel">
      <h2>
        {d.lastName} {d.firstName} <span className="muted">· {d.status}</span>
      </h2>
      <table>
        <tbody>
          <tr>
            <td className="muted" style={{ width: 180 }}>Телефон во Fleet</td>
            <td>{phone(d.phone)}</td>
          </tr>
          <tr>
            <td className="muted" style={{ width: 180 }}>Номер для входа</td>
            <td>
              {d.loginPhone ? phone(d.loginPhone) : <span className="muted">не задан — входит по номеру из Fleet</span>}
            </td>
          </tr>
          <tr>
            <td className="muted" style={{ width: 180 }}>Telegram</td>
            <td>
              {d.user ? (
                <>
                  привязан{d.user.telegramUsername ? ` · @${d.user.telegramUsername}` : ''}
                  {d.user.phone ? ` · ${phone(d.user.phone)}` : ''}
                </>
              ) : (
                <span className="muted">не привязан</span>
              )}
            </td>
          </tr>
          <tr>
            <td className="muted" style={{ width: 180 }}>Машина</td>
            <td>
              {d.car ? `${d.car.brand} ${d.car.model}, ${d.car.plate}` : <span className="muted">нет</span>}
            </td>
          </tr>
        </tbody>
      </table>

      {!open ? (
        <div className="actions">
          <button className="btn btn--primary" onClick={() => setPaying(true)} disabled={paying}>
            Перевести на Idram
          </button>
          <button className="btn" onClick={() => setOpen(true)}>
            {d.loginPhone ? 'Изменить номер для входа' : 'Задать номер для входа'}
          </button>
        </div>
      ) : (
        <>
          <label>
            <span>Номер, на котором у водителя Telegram</span>
            <input placeholder="+374 77 123456" value={newPhone} onChange={(e) => setNewPhone(e.target.value)} />
          </label>
          <label>
            <span>Комментарий: кто звонил и что подтвердили</span>
            <input value={comment} onChange={(e) => setComment(e.target.value)} />
          </label>
          <p className="muted">
            Водитель будет входить с этого номера — в Telegram и на сайте. Если сейчас привязан Telegram с другим номером,
            он отвяжется: у водителя может быть только один Telegram.
          </p>
          <div className="actions">
            <button
              className="btn btn--primary"
              disabled={save.isPending || newPhone.replace(/\D/g, '').length < 8 || comment.trim().length < 3}
              onClick={() => save.mutate(newPhone)}
            >
              Сохранить
            </button>
            {d.loginPhone && (
              <button
                className="btn btn--danger"
                disabled={save.isPending || comment.trim().length < 3}
                onClick={() => save.mutate(null)}
              >
                Убрать номер для входа
              </button>
            )}
            <button className="btn" onClick={() => setOpen(false)}>
              Отмена
            </button>
          </div>
          {failure && <p style={{ color: 'var(--danger, #e5484d)' }}>{failure.message}</p>}
        </>
      )}
      {paying && <SendPayout driverId={d.id} onClose={() => setPaying(false)} />}
      {save.isSuccess && save.data.attachedNow && (
        <p className="muted">Telegram с этим номером уже открывал бота — привязан сразу, водителю ушло сообщение.</p>
      )}
    </div>
  );
}
