import { useMemo, useState } from 'react';
import { useMutation } from '@tanstack/react-query';
import { formatDram } from '@artax/shared';

import { api, ApiFailure } from '../api';
import { Banner } from '../components/Layout';
import { errorText, t } from '../i18n';
import { haptic } from '../telegram';

/**
 * Заявка на выплату (раздел 4 ТЗ).
 *
 * Ключ идемпотентности создаётся один раз на открытие экрана: если связь
 * оборвётся и водитель нажмёт ещё раз, сервер вернёт ту же заявку,
 * а не создаст вторую.
 */
export function PayoutSheet({
  max,
  min,
  quickAmounts,
  instantMax,
  onClose,
}: {
  max: number;
  min: number;
  quickAmounts: number[];
  /** Сколько придёт сразу, без оператора. Ноль — всё идёт оператору. */
  instantMax: number;
  onClose: () => void;
}) {
  const [amount, setAmount] = useState<number>(0);
  const idempotencyKey = useMemo(() => crypto.randomUUID(), []);

  const create = useMutation({
    mutationFn: () => api.createPayout(amount, idempotencyKey),
    onSuccess: () => haptic('success'),
    onError: () => haptic('error'),
  });

  const valid = amount >= min && amount <= max;

  if (create.isSuccess) {
    // Автовыплата прошла — деньги уже ушли, оператор не нужен.
    const sent = create.data.status === 'PAID';
    return (
      <div className="screen">
        <div className="center">
          <div className="logo">✓</div>
          <h2>{t(sent ? 'payout.sent' : 'payout.created')}</h2>
          <p className="muted">{t(sent ? 'payout.sentText' : 'payout.createdText')}</p>
          <button className="btn btn--primary" onClick={onClose}>
            {t('common.back')}
          </button>
        </div>
      </div>
    );
  }

  return (
    <div className="screen">
      <h2>{t('payout.title')}</h2>

      <div className="field">
        <label className="field__label" htmlFor="amount">
          {t('payout.amount')}
        </label>
        <input
          id="amount"
          className="input"
          inputMode="numeric"
          value={amount === 0 ? '' : String(amount)}
          placeholder="0"
          onChange={(e) => {
            const digits = e.target.value.replace(/\D/g, '');
            setAmount(digits ? Number(digits) : 0);
          }}
        />
        <span className="muted">{t('payout.amountHint', { max: formatDram(max) })}</span>
        {instantMax >= min && (
          <span className="muted">
            {amount > instantMax
              ? t('payout.overInstant', { instant: formatDram(instantMax) })
              : t('payout.instantHint', { instant: formatDram(instantMax) })}
          </span>
        )}
      </div>

      <div className="btn-group">
        {quickAmounts
          .filter((q) => q <= max)
          .map((q) => (
            <button key={q} className="chip" aria-pressed={amount === q} onClick={() => setAmount(q)}>
              {formatDram(q, { withSymbol: false })}
            </button>
          ))}
        <button className="chip" aria-pressed={amount === max} onClick={() => setAmount(max)}>
          {t('common.all')}
        </button>
      </div>

      {create.isError && (
        <Banner kind="error">
          {errorText((create.error as ApiFailure).code, (create.error as Error).message)}
        </Banner>
      )}

      <button
        className="btn btn--primary"
        disabled={!valid || create.isPending}
        onClick={() => create.mutate()}
      >
        {create.isPending
          ? t('common.loading')
          : t(amount > 0 && amount <= instantMax ? 'payout.submitInstant' : 'payout.submit')}
      </button>
      <button className="btn btn--secondary" onClick={onClose} disabled={create.isPending}>
        {t('common.cancel')}
      </button>
    </div>
  );
}
