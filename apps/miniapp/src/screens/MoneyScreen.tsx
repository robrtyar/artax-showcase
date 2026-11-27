import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { formatDram } from '@artax/shared';

import { api } from '../api';
import { Banner, Card, Progress, Row, Spinner } from '../components/Layout';
import { ActionRow, HeroBanner, Icon, IconTile, InfoPill, Segmented } from '../components/ui';
import { dateLocale, errorText, t } from '../i18n';
import { PayoutSheet } from './PayoutSheet';

/**
 * Главный экран «Деньги» (раздел 3 ТЗ).
 * Водитель сразу видит, сколько может вывести, и отдельно — сколько бонусов.
 * Все цифры приходят с сервера уже посчитанными.
 */
export function MoneyScreen() {
  const [payoutOpen, setPayoutOpen] = useState(false);
  const [tab, setTab] = useState<'MONEY' | 'BONUS'>('MONEY');
  const [details, setDetails] = useState<'balance' | 'bonus' | null>(null);

  const money = useQuery({ queryKey: ['money'], queryFn: () => api.money() });
  const history = useQuery({ queryKey: ['history', tab], queryFn: () => api.history(tab) });

  if (money.isPending) {
    return (
      <div className="screen">
        <div className="center">
          <Spinner />
        </div>
      </div>
    );
  }

  if (money.isError || !money.data) {
    return (
      <div className="screen">
        <Banner kind="error">{errorText((money.error as { code?: string })?.code)}</Banner>
        <button className="btn btn--secondary" onClick={() => money.refetch()}>
          {t('common.retry')}
        </button>
      </div>
    );
  }

  const m = money.data;
  const blocked = m.payoutLimits.blockedReason;

  // Заявка на выплату занимает весь экран, а не дорисовывается под балансом:
  // в момент ввода суммы ничего другого на экране быть не должно.
  if (payoutOpen) {
    return (
      <PayoutSheet
        max={m.payoutLimits.max}
        min={m.payoutLimits.min}
        quickAmounts={m.payoutLimits.quickAmounts}
        instantMax={m.payoutLimits.instantMax}
        onClose={() => {
          setPayoutOpen(false);
          void money.refetch();
          void history.refetch();
        }}
      />
    );
  }

  const bonusTotal = m.bonusWallet.granted + m.bonusWallet.onBalance.reduce((sum, b) => sum + b.remaining, 0);
  const bonusEmpty = bonusTotal === 0 && m.bonusWallet.waiting.length === 0;

  return (
    <div className="screen">
      {m.failureMode.enabled && <Banner>{t('failureMode.banner')}</Banner>}

      <HeroBanner
        variant="money"
        label={t('money.available')}
        title={formatDram(m.available)}
        big
        subtitle={m.fleetBalanceIsStale ? t('money.staleBalance') : undefined}
      />

      <button className="btn btn--dark" disabled={Boolean(blocked)} onClick={() => setPayoutOpen(true)}>
        <span>{t('money.getPayout')}</span>
        <Icon name="arrowRight" size={26} />
      </button>
      {blocked && (
        <>
          <InfoPill>{errorText(blocked)}</InfoPill>
          {/* Реквизиты водитель не вводит сам — их меняет оператор по звонку.
              Поэтому к «нет реквизитов» нужен номер, а не только совет. */}
          {blocked === 'PAYOUT_NO_ACCOUNT' && m.payoutLimits.operatorPhone && (
            <ActionRow
              icon="phone"
              tone="yellow"
              title={t('money.callOperator')}
              subtitle={m.payoutLimits.operatorPhone}
              href={`tel:${m.payoutLimits.operatorPhone.replace(/[^\d+]/g, '')}`}
            />
          )}
        </>
      )}

      {/* Две плитки: баланс в Яндекс Про и бонусы. По нажатию — подробности. */}
      <div className="tiles">
        <button
          type="button"
          className="tile"
          aria-expanded={details === 'balance'}
          onClick={() => setDetails(details === 'balance' ? null : 'balance')}
        >
          <div className="tile__head">
            <IconTile icon="wallet" />
            <div>
              <div className="tile__title">{t('money.fleetBalance')}</div>
              <div className="tile__sub">{t('common.updatedAt', { time: formatTime(m.fleetBalanceUpdatedAt) })}</div>
            </div>
          </div>
          <div className="tile__foot">
            <span className="tile__amount">{formatDram(m.breakdown.fleetBalance)}</span>
            <Icon name={details === 'balance' ? 'chevronDown' : 'chevronRight'} size={20} />
          </div>
        </button>
        <button
          type="button"
          className="tile"
          aria-expanded={details === 'bonus'}
          onClick={() => setDetails(details === 'bonus' ? null : 'bonus')}
        >
          <div className="tile__head">
            <IconTile icon="gift" />
            <div>
              <div className="tile__title">{t('money.bonusTile')}</div>
              <div className="tile__sub">{bonusEmpty ? t('money.noHistory') : t('money.bonusTileSub')}</div>
            </div>
          </div>
          <div className="tile__foot">
            <span className="tile__amount">{formatDram(bonusTotal)}</span>
            <Icon name={details === 'bonus' ? 'chevronDown' : 'chevronRight'} size={20} />
          </div>
        </button>
      </div>

      {details === 'balance' && (
        <Card>
          <div className="card-title">{t('money.breakdownTitle')}</div>
          <Row label={t('money.fleetBalance')} value={formatDram(m.breakdown.fleetBalance)} />
          {m.breakdown.pendingPayouts > 0 && (
            <Row label={t('money.breakdownPending')} value={`−${formatDram(m.breakdown.pendingPayouts, { withSymbol: false })}`} />
          )}
          {m.breakdown.bonusesHeldInFleet > 0 && (
            <Row
              label={t('money.breakdownBonusInFleet')}
              value={`−${formatDram(m.breakdown.bonusesHeldInFleet, { withSymbol: false })}`}
            />
          )}
          {m.breakdown.rentReserve > 0 && (
            <Row
              label={t('money.breakdownRentReserve')}
              value={`−${formatDram(m.breakdown.rentReserve, { withSymbol: false })}`}
            />
          )}
          <Row label={<strong>{t('money.available')}</strong>} value={formatDram(m.available)} />
        </Card>
      )}

      {details === 'bonus' && (
        <Card>
          <div className="card-title">{t('money.bonuses')}</div>
          {/* Бонусы на балансе Яндекс Про: сначала их съедают комиссии за поездки. */}
          {m.bonusWallet.onBalance.map((b) => (
            <div key={b.id} style={{ marginBottom: 14 }}>
              <Row label={t(`bonus.type${b.type}`)} value={formatDram(b.remaining)} />
              <div className="muted" style={{ margin: '6px 0' }}>
                {t('money.bonusOnBalance', {
                  spent: formatDram(b.amount - b.remaining),
                  amount: formatDram(b.amount),
                })}
              </div>
              <Progress current={b.amount - b.remaining} target={b.amount} />
            </div>
          ))}
          {m.bonusWallet.granted > 0 && <Row label={t('money.bonusWallet')} value={formatDram(m.bonusWallet.granted)} />}
          {m.bonusWallet.waiting.map((b) => (
            <div key={b.id} style={{ marginTop: 12 }}>
              <Row label={t(`bonus.type${b.type}`)} value={formatDram(b.amount)} />
              <div className="muted" style={{ margin: '6px 0' }}>
                {t('money.bonusProgress', { current: b.progressCurrent, target: b.progressTarget })}
              </div>
              <Progress current={b.progressCurrent} target={b.progressTarget} />
            </div>
          ))}
          {bonusEmpty && <p className="muted" style={{ margin: 0 }}>{t('money.noHistory')}</p>}
        </Card>
      )}

      <div className="section-title">{t('money.history')}</div>
      <Segmented
        value={tab}
        onChange={setTab}
        options={[
          { value: 'MONEY', label: t('money.historyMoney') },
          { value: 'BONUS', label: t('money.historyBonuses') },
        ]}
      />

      <Card>
        {history.data && history.data.length > 0 ? (
          history.data.map((e) => (
            <div key={e.id} className="list-item">
              <span className="list-item__icon">
                <Icon name={e.amount < 0 ? 'arrowDown' : 'arrowUp'} size={22} />
              </span>
              <div className="list-item__text">
                <div className="list-item__title">{historyLabel(e)}</div>
                <div className="list-item__sub">{formatDate(e.createdAt)}</div>
              </div>
              <span className="list-item__value">{formatDram(e.amount)}</span>
            </div>
          ))
        ) : (
          <p className="muted" style={{ margin: 0 }}>{t('money.noHistory')}</p>
        )}
      </Card>
    </div>
  );
}

function historyLabel(e: {
  type: string;
  payout: { status: string; minutesToPay: number | null; rejectionReason: string | null } | null;
  bonus: { type: string; status: string } | null;
}): string {
  if (e.payout) {
    const status = t(`payout.status${e.payout.status}`);
    if (e.payout.status === 'PAID' && e.payout.minutesToPay !== null) {
      return `${status} · ${t('payout.paidIn', { minutes: e.payout.minutesToPay })}`;
    }
    return status;
  }
  if (e.bonus) return t(`bonus.type${e.bonus.type}`);
  return t(`ledger.${e.type}`);
}

function formatTime(iso: string): string {
  const d = new Date(iso);
  return Number.isNaN(d.getTime())
    ? '—'
    : d.toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit' });
}

function formatDate(iso: string): string {
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? '—' : d.toLocaleDateString(dateLocale());
}
