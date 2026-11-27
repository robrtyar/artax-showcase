import { useMemo, useState } from 'react';
import { useMutation, useQuery } from '@tanstack/react-query';
import { formatDram, type RentScreen as RentScreenData } from '@artax/shared';

import { api, ApiFailure } from '../api';
import { Banner, Card, Progress, Row, Spinner } from '../components/Layout';
import { dateLocale, errorText, t } from '../i18n';
import { haptic } from '../telegram';
import { SoonScreen } from './SoonScreen';

/**
 * Экран «Аренда» (раздел 8 ТЗ).
 *
 * Две шкалы рядом: сколько водитель заработал за текущий период и сколько
 * из аренды уже оплачено. Когда заработок догоняет аренду — отметка
 * «Хватает на аренду». Автосписания нет: платит сам кнопкой.
 */
export function RentScreen() {
  const rent = useQuery({ queryKey: ['rent'], queryFn: () => api.rent() });

  if (rent.isPending) {
    return (
      <div className="screen">
        <div className="center">
          <Spinner />
        </div>
      </div>
    );
  }

  if (rent.isError) {
    return (
      <div className="screen">
        <Banner kind="error">{errorText((rent.error as ApiFailure).code)}</Banner>
        <button className="btn btn--secondary" onClick={() => rent.refetch()}>
          {t('common.retry')}
        </button>
      </div>
    );
  }

  if (!rent.data) return <SoonScreen titleKey="rent.noContract" />;

  return <RentContent data={rent.data} onPaid={() => void rent.refetch()} />;
}

function RentContent({ data, onPaid }: { data: RentScreenData; onPaid: () => void }) {
  const { contract, current, debt, payableNow } = data;
  const [amount, setAmount] = useState<number>(0);
  const idempotencyKey = useMemo(() => crypto.randomUUID(), [current?.invoiceId]);

  const pay = useMutation({
    mutationFn: () => api.payRent(current!.invoiceId, amount, idempotencyKey),
    onSuccess: () => {
      haptic('success');
      setAmount(0);
      onPaid();
    },
    onError: () => haptic('error'),
  });

  const remaining = current ? Math.max(0, current.amountDue - current.amountPaid) : 0;
  const maxPayable = Math.min(remaining, payableNow);
  const canPay = amount > 0 && amount <= maxPayable && !pay.isPending;

  return (
    <div className="screen">
      <Card hero>
        <div className="hero__label">
          {contract.car.brand} {contract.car.model} · {contract.car.year}
        </div>
        <div className="hero__amount" style={{ fontSize: 28 }}>
          {contract.car.plate}
        </div>
        <div className="hero__note">
          {formatDram(contract.amount)} {t(`rent.period${contract.period}`)} · {t('rent.owner')}:{' '}
          {contract.ownerName}
        </div>
      </Card>

      {debt > 0 && (
        <Banner kind="error">
          {t('rent.debt')}: {formatDram(debt)}
        </Banner>
      )}

      {current && (
        <>
          {/* Шкала заработка за текущий период аренды. */}
          <Card>
            <Row label={t('rent.earnedBar')} value={formatDram(current.earned)} />
            <div style={{ marginTop: 10 }}>
              <Progress current={current.earned} target={current.amountDue} />
            </div>
            {current.enough && (
              <p className="muted" style={{ marginTop: 8, color: 'var(--ok)' }}>
                ✓ {t('rent.enough')}
              </p>
            )}
          </Card>

          {/* Шкала аренды: сколько к оплате и сколько уже внесено. */}
          <Card>
            <Row
              label={t('rent.rentBar')}
              value={t('rent.paidOf', {
                paid: formatDram(current.amountPaid, { withSymbol: false }),
                total: formatDram(current.amountDue),
              })}
            />
            <div style={{ marginTop: 10 }}>
              <Progress current={current.amountPaid} target={current.amountDue} />
            </div>
            <p className="muted" style={{ marginTop: 8 }}>
              {current.isOverdue
                ? t('rent.overdue')
                : t('rent.dueAt', { date: new Date(current.dueAt).toLocaleString(dateLocale()) })}
            </p>
          </Card>

          {remaining > 0 && (
            <>
              <div className="field">
                <label className="field__label">{t('rent.payAmount')}</label>
                <input
                  className="input"
                  inputMode="numeric"
                  value={amount === 0 ? '' : String(amount)}
                  placeholder="0"
                  onChange={(e) => {
                    const digits = e.target.value.replace(/\D/g, '');
                    setAmount(digits ? Number(digits) : 0);
                  }}
                />
              </div>

              <div className="btn-group">
                <button
                  className="chip"
                  aria-pressed={amount === maxPayable && maxPayable === remaining}
                  disabled={maxPayable < remaining}
                  onClick={() => setAmount(remaining)}
                >
                  {t('rent.payAll')}
                </button>
                {maxPayable > 0 && maxPayable < remaining && (
                  <button
                    className="chip"
                    aria-pressed={amount === maxPayable}
                    onClick={() => setAmount(maxPayable)}
                  >
                    {formatDram(maxPayable, { withSymbol: false })}
                  </button>
                )}
              </div>

              {maxPayable < remaining && <p className="muted">{t('rent.notEnoughBalance')}</p>}

              {pay.isError && (
                <Banner kind="error">
                  {errorText((pay.error as ApiFailure).code, (pay.error as Error).message)}
                </Banner>
              )}

              <button className="btn btn--primary" disabled={!canPay} onClick={() => pay.mutate()}>
                {pay.isPending ? t('common.loading') : t('rent.pay')}
              </button>
            </>
          )}
        </>
      )}

      <div className="section-title">{t('rent.payments')}</div>
      <Card>
        {data.payments.length > 0 ? (
          data.payments.map((p) => (
            <Row
              key={p.id}
              label={
                <>
                  {new Date(p.periodStart).toLocaleDateString(dateLocale())}
                  <br />
                  <span className="muted">
                    {p.paidAt ? new Date(p.paidAt).toLocaleString(dateLocale()) : t('common.loading')}
                  </span>
                </>
              }
              value={formatDram(p.amount)}
            />
          ))
        ) : (
          <p className="muted">{t('rent.noPayments')}</p>
        )}
      </Card>
    </div>
  );
}
