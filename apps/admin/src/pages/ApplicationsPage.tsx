import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';

import { YANDEX_TARIFF_NAMES, carTariffs } from '@artax/shared';

import { api, ApiFailure, type ApplicationRow } from '../api';

const COUNTRY: Record<string, string> = {
  ARM: 'Армения',
  RUS: 'Россия',
  GEO: 'Грузия',
  BLR: 'Беларусь',
  KAZ: 'Казахстан',
  UKR: 'Украина',
  KGZ: 'Киргизия',
  UZB: 'Узбекистан',
  OTHER: 'Другая',
};
const TRANSMISSION: Record<string, string> = {
  automatic: 'автомат',
  mechanical: 'механика',
  robotic: 'робот',
  variator: 'вариатор',
};
const FUEL: Record<string, string> = {
  petrol: 'бензин',
  propane: 'пропан',
  methane: 'метан',
  electricity: 'электро',
};
const COLOR: Record<string, string> = {
  white: 'Белый',
  black: 'Чёрный',
  gray: 'Серый',
  silver: 'Серебристый',
  blue: 'Синий',
  lightblue: 'Голубой',
  red: 'Красный',
  yellow: 'Жёлтый',
  green: 'Зелёный',
  brown: 'Коричневый',
  beige: 'Бежевый',
  orange: 'Оранжевый',
  purple: 'Фиолетовый',
  pink: 'Розовый',
};

/** 2026-03-05 → 05.03.2026 */
function date(v: unknown): string {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(v ?? ''));
  return m ? `${m[3]}.${m[2]}.${m[1]}` : String(v ?? '—');
}

/** В какие тарифы Яндекса проходит машина — по списку Яндекс Про для Еревана. */
function tariffLine(brand?: string, model?: string, year?: number): string {
  if (!brand || !model) return '—';
  const info = carTariffs(brand, model, year ?? null);
  if (!info.known) return 'Модели нет в списке Яндекса — уточните';
  const ok = info.tariffs.filter((x) => x.ok).map((x) => YANDEX_TARIFF_NAMES[x.tariff]);
  return ok.length ? ok.join(', ') : '⚠ Не проходит ни в один тариф';
}

function phone(v: unknown): string {
  const d = String(v ?? '').replace(/\D/g, '');
  return d ? `+${d}` : '—';
}

/**
 * Новые анкеты и заявки «Привязать Telegram» (раздел 9 ТЗ).
 * Оператор проверяет данные, в том числе что реквизиты принадлежат водителю,
 * звонит на номер из системы и подтверждает.
 */
export function ApplicationsPage() {
  const qc = useQueryClient();
  const apps = useQuery({ queryKey: ['applications'], queryFn: () => api.applications() });
  const refresh = () => qc.invalidateQueries({ queryKey: ['applications'] });

  const approve = useMutation({
    mutationFn: ({ id, fleetDriverId, workRuleId }: { id: string; fleetDriverId?: string; workRuleId?: string }) =>
      api.approveApplication(id, fleetDriverId, workRuleId),
    onSuccess: refresh,
  });
  const workRules = useQuery({ queryKey: ['work-rules'], queryFn: () => api.workRules() });
  const needsFix = useMutation({
    mutationFn: ({ id, reason }: { id: string; reason: string }) => api.needsFix(id, reason),
    onSuccess: refresh,
  });
  const callConfirmed = useMutation({
    mutationFn: (id: string) => api.callConfirmed(id),
    onSuccess: refresh,
  });
  const approveLink = useMutation({
    mutationFn: ({ id, driverId }: { id: string; driverId: string }) => api.approveLink(id, driverId),
    onSuccess: refresh,
  });

  if (apps.isPending) return <div className="panel">Загрузка…</div>;
  if (!apps.data?.length) return <div className="panel muted">Новых заявок нет.</div>;

  return (
    <>
      {apps.data.map((app) => (
        <ApplicationCard
          key={app.id}
          app={app}
          onApprove={(fleetDriverId, workRuleId) => approve.mutate({ id: app.id, fleetDriverId, workRuleId })}
          approving={approve.isPending && approve.variables?.id === app.id}
          approveError={
            approve.isError && approve.variables?.id === app.id ? (approve.error as ApiFailure).message : null
          }
          workRules={(workRules.data ?? []).filter((r) => r.isEnabled)}
          onNeedsFix={(reason) => needsFix.mutate({ id: app.id, reason })}
          onCallConfirmed={() => callConfirmed.mutate(app.id)}
          onApproveLink={(driverId) => approveLink.mutate({ id: app.id, driverId })}
        />
      ))}
    </>
  );
}

function ApplicationCard({
  app,
  onApprove,
  onNeedsFix,
  onCallConfirmed,
  onApproveLink,
  approving,
  approveError,
  workRules,
}: {
  app: ApplicationRow;
  onApprove: (fleetDriverId?: string, workRuleId?: string) => void;
  onNeedsFix: (reason: string) => void;
  onCallConfirmed: () => void;
  onApproveLink: (driverId: string) => void;
  approving: boolean;
  approveError: string | null;
  workRules: Array<{ fleetWorkRuleId: string; name: string; driversCount: number }>;
}) {
  const [workRuleId, setWorkRuleId] = useState('');
  const [fleetDriverId, setFleetDriverId] = useState('');
  const [driverId, setDriverId] = useState('');
  const [reason, setReason] = useState('');
  const isLink = app.kind === 'TELEGRAM_LINK';
  const p = app.payload as Record<string, string | number | null>;
  const car = (
    app.payload as {
      car?: {
        brand?: string;
        model?: string;
        year?: number;
        plate?: string;
        color?: string;
        vin?: string;
        sts?: string;
        transmission?: string;
        fuel?: string;
        custom?: boolean;
      } | null;
    }
  ).car;
  const phoneDiffers = Boolean(p.telegramPhone) && phone(p.telegramPhone) !== phone(p.phone);

  return (
    <div className="panel">
      <h2>
        {isLink ? 'Привязка Telegram' : 'Анкета нового водителя'}{' '}
        <span className="muted">· {new Date(app.createdAt).toLocaleString()}</span>
      </h2>

      {isLink ? (
        <table>
          <tbody>
            <tr>
              <td data-label="Telegram">
                {app.user.firstName} {app.user.lastName ?? ''}{' '}
                {app.user.telegramUsername ? `@${app.user.telegramUsername}` : ''}
              </td>
            </tr>
            <tr>
              <td data-label="Назвал номер">{app.claimedPhone}</td>
            </tr>
            <tr>
              <td data-label="Госномер">{app.claimedPlate}</td>
            </tr>
            <tr>
              <td data-label="Звонок">
                {app.callConfirmedAt
                  ? `Подтверждён ${new Date(app.callConfirmedAt).toLocaleString()}`
                  : 'Ещё не звонили'}
              </td>
            </tr>
          </tbody>
        </table>
      ) : (
        <table>
          <tbody>
            <tr>
              <td data-label="ФИО">
                {String(p.lastName ?? '')} {String(p.firstName ?? '')} {String(p.middleName ?? '')}
              </td>
            </tr>
            <tr>
              <td data-label="Телефон">
                {phone(p.phone)}
                {phoneDiffers && (
                  <div className="muted">⚠ В Telegram подтверждён другой номер: {phone(p.telegramPhone)}</div>
                )}
                {app.phoneMatch && (
                  <div className="muted">
                    ⚠ Этот номер уже у водителя парка: {app.phoneMatch.name}
                    {app.phoneMatch.since ? `, в парке с ${new Date(app.phoneMatch.since).toLocaleDateString()}` : ''}
                    {app.phoneMatch.linked ? ', Telegram привязан' : ''}
                  </div>
                )}
              </td>
            </tr>
            {p.licenseNumber ? (
              <tr>
                <td data-label="ВУ, серия и номер">{String(p.licenseNumber)}</td>
              </tr>
            ) : null}
            {p.licenseCountry ? (
              <tr>
                <td data-label="ВУ выдано">
                  {COUNTRY[String(p.licenseCountry)] ?? String(p.licenseCountry)}, {date(p.licenseIssuedAt)}
                </td>
              </tr>
            ) : null}
            {p.licenseExpiresAt ? (
              <tr>
                <td data-label="ВУ действует до">{date(p.licenseExpiresAt)}</td>
              </tr>
            ) : null}
            {/* Кошелёк в анкете больше не спрашивают, но старые заявки
                с ним ещё лежат в базе, и читать их должно быть можно. */}
            {p.idramAccount ? (
              <tr>
                <td data-label="Кошелёк Idram">{String(p.idramAccount)}</td>
              </tr>
            ) : null}
            {car ? (
              <>
                <tr>
                  <td data-label="Машина">
                    {[car.brand, car.model, car.year].filter(Boolean).join(' ')}
                    {car.color ? `, ${(COLOR[car.color] ?? car.color).toLowerCase()}` : ''}
                    {car.custom && (
                      <div className="muted">⚠ Марки или модели не было в списке — водитель вписал сам, уточните</div>
                    )}
                  </td>
                </tr>
                <tr>
                  <td data-label="Тарифы Яндекса">{tariffLine(car.brand, car.model, car.year)}</td>
                </tr>
                <tr>
                  <td data-label="Госномер">{car.plate ?? '—'}</td>
                </tr>
                {car.vin ? (
                  <tr>
                    <td data-label="VIN">{car.vin}</td>
                  </tr>
                ) : null}
                {car.sts ? (
                  <tr>
                    <td data-label="СТС">{car.sts}</td>
                  </tr>
                ) : null}
                {car.transmission ? (
                  <tr>
                    <td data-label="Коробка, топливо">
                      {TRANSMISSION[car.transmission] ?? car.transmission}, {FUEL[car.fuel ?? ''] ?? car.fuel ?? '—'}
                    </td>
                  </tr>
                ) : null}
              </>
            ) : null}
            <tr>
              <td data-label="Реферальный код">{String(p.referralCode ?? '—')}</td>
            </tr>
          </tbody>
        </table>
      )}

      {isLink ? (
        <>
          <div className="actions" style={{ marginBottom: 12 }}>
            <button className="btn" onClick={onCallConfirmed} disabled={Boolean(app.callConfirmedAt)}>
              Позвонил, подтвердил
            </button>
          </div>
          <label>
            <span>ID водителя в нашей базе</span>
            <input value={driverId} onChange={(e) => setDriverId(e.target.value)} />
          </label>
          <div className="actions">
            <button
              className="btn btn--primary"
              disabled={!app.callConfirmedAt || driverId.length < 5}
              onClick={() => onApproveLink(driverId)}
            >
              Привязать
            </button>
          </div>
          {!app.callConfirmedAt && (
            <p className="muted">Сначала позвоните на номер из системы парка и подтвердите личность.</p>
          )}
        </>
      ) : (
        <>
          <label>
            <span>Условия работы во Fleet</span>
            <select value={workRuleId} onChange={(e) => setWorkRuleId(e.target.value)}>
              <option value="">По умолчанию — из настроек или самые частые у новичков</option>
              {workRules.map((r) => (
                <option key={r.fleetWorkRuleId} value={r.fleetWorkRuleId}>
                  {r.name} ({r.driversCount} вод.)
                </option>
              ))}
            </select>
          </label>
          <label>
            <span>ID профиля во Fleet — только если уже завели водителя в кабинете вручную</span>
            <input value={fleetDriverId} onChange={(e) => setFleetDriverId(e.target.value)} />
          </label>
          <div className="actions">
            <button
              className="btn btn--primary"
              disabled={approving}
              onClick={() => onApprove(fleetDriverId.trim() || undefined, workRuleId || undefined)}
            >
              {approving ? 'Подключаю…' : fleetDriverId.trim() ? 'Подключить' : 'Подключить и завести во Fleet'}
            </button>
          </div>
          {approveError && <p className="muted" style={{ color: 'var(--danger, #e5484d)' }}>{approveError}</p>}
          <p className="muted">
            Без ID приложение само заведёт во Fleet машину и водителя с данными из анкеты. Если водитель с этим
            номером во Fleet уже есть — просто привяжет его.
          </p>
          <label style={{ marginTop: 12 }}>
            <span>Вернуть на исправление — причину увидит водитель</span>
            <input value={reason} onChange={(e) => setReason(e.target.value)} />
          </label>
          <button className="btn btn--danger" disabled={reason.trim().length < 3} onClick={() => onNeedsFix(reason.trim())}>
            Нужно исправить
          </button>
        </>
      )}
    </div>
  );
}
