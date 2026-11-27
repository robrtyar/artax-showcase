import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { formatDram } from '@artax/shared';

import { api } from '../api';
import { Banner, Card, Progress, Row, Spinner } from '../components/Layout';
import { HeroBanner, Icon, IconTile, InfoPill } from '../components/ui';
import { dateLocale, errorText, t } from '../i18n';
import { haptic, tg } from '../telegram';

/**
 * Экран «Друзья» (раздел 6 ТЗ).
 *
 * Показываем свой код и ссылку, счётчики и список друзей с прогрессом.
 * Обороты и заработок друга не показываются — их нет и в ответе сервера.
 */
export function FriendsScreen() {
  const friends = useQuery({ queryKey: ['friends'], queryFn: () => api.friends() });
  const [copied, setCopied] = useState<'code' | 'link' | null>(null);

  if (friends.isPending) {
    return (
      <div className="screen">
        <div className="center">
          <Spinner />
        </div>
      </div>
    );
  }

  if (friends.isError || !friends.data) {
    return (
      <div className="screen">
        <Banner kind="error">{errorText((friends.error as { code?: string })?.code)}</Banner>
        <button className="btn btn--secondary" onClick={() => friends.refetch()}>
          {t('common.retry')}
        </button>
      </div>
    );
  }

  const { code, botUsername, rules, counters, friends: list } = friends.data;
  const link = botUsername ? `https://t.me/${botUsername}?start=${code}` : null;
  const inviteText = t('friends.inviteText', { code });

  async function copy(value: string, what: 'code' | 'link') {
    try {
      await navigator.clipboard.writeText(value);
      setCopied(what);
      haptic('success');
      setTimeout(() => setCopied(null), 2000);
    } catch {
      // Буфер обмена может быть недоступен — код всё равно виден на экране.
    }
  }

  function share() {
    if (!link) return;
    const url = `https://t.me/share/url?url=${encodeURIComponent(link)}&text=${encodeURIComponent(inviteText)}`;
    tg()?.openTelegramLink?.(url) ?? window.open(url, '_blank');
  }

  const period = rules.periodDays === 365 ? t('friends.periodYear') : t('friends.periodDays', { days: rules.periodDays });

  return (
    <div className="screen">
      <HeroBanner
        variant="friends"
        title={t('friends.heroTitle')}
        subtitle={t('friends.heroSubtitle', { percent: rules.percent, period })}
      />

      <Card>
        <div className="stat">
          <div className="stat__body">
            <div className="stat__label">{t('friends.earned')}</div>
            <div className="stat__amount">{formatDram(counters.earned)}</div>
            <div className="stat__note">
              {t('friends.invited')}: {counters.invited} • {t('friends.onLine')}: {counters.onLine}
            </div>
          </div>
          <IconTile icon="users" size="lg" />
        </div>
      </Card>

      {/* Процент копится здесь и 1-го числа сам уходит на баланс деньгами. */}
      <div className="tiles">
        <div className="tile tile--soft">
          <div className="tile__title">{t('friends.claimable')}</div>
          <div className="tile__foot">
            <span className="tile__amount">{formatDram(counters.claimable)}</span>
            <IconTile icon="coins" />
          </div>
        </div>
        <div className="tile">
          <div className="tile__title">{t('friends.nextPayoutShort')}</div>
          <div className="tile__foot">
            <span className="tile__amount" style={{ fontSize: 18 }}>
              {new Date(rules.nextPayoutAt).toLocaleDateString(dateLocale(), { day: 'numeric', month: 'long' })}
            </span>
            <IconTile icon="calendar" tone="grey" />
          </div>
        </div>
      </div>

      <InfoPill tone="yellow">
        {t('friends.rulesShort', { gift: formatDram(rules.giftAmount), percent: rules.percent, period })}
      </InfoPill>

      <div className="section-title">{t('friends.yourCode')}</div>
      <Card>
        <div className="code-box">
          <span className="code-box__code">{code}</span>
          <button
            type="button"
            className="code-box__btn"
            data-done={copied === 'code'}
            aria-label={t('common.copy')}
            onClick={() => copy(code, 'code')}
          >
            <Icon name={copied === 'code' ? 'check' : 'copy'} />
          </button>
          {link && (
            <button
              type="button"
              className="code-box__btn"
              data-done={copied === 'link'}
              aria-label={t('friends.copyLink')}
              onClick={() => copy(link, 'link')}
            >
              <Icon name={copied === 'link' ? 'check' : 'link'} />
            </button>
          )}
          {link && (
            <button type="button" className="code-box__btn" aria-label={t('common.share')} onClick={share}>
              <Icon name="share" />
            </button>
          )}
        </div>
        {copied && <p className="muted" style={{ margin: '10px 0 0' }}>{t('common.copied')}</p>}
        {!link && (
          <p className="muted" style={{ margin: '10px 0 0' }}>
            {t('friends.noBot')}
          </p>
        )}
      </Card>

      {link && (
        <button className="btn btn--primary btn--icon" onClick={share}>
          <Icon name="userPlus" size={24} />
          {t('friends.invite')}
          <Icon name="arrowRight" size={24} />
        </button>
      )}

      <div className="section-title">{t('friends.title')}</div>
      {list.length === 0 ? (
        <Card>
          <p className="muted" style={{ margin: 0 }}>{t('friends.empty')}</p>
        </Card>
      ) : (
        list.map((f) => (
          <Card key={f.id}>
            <Row
              label={<strong style={{ color: 'var(--text)', fontSize: 16 }}>{f.name}</strong>}
              value={<span className={statusClass(f.status)}>{t(`friends.status${f.status}`)}</span>}
            />
            <div className="muted" style={{ margin: '10px 0 8px' }}>
              {t('friends.ordersLine', { orders: f.ordersCounted, date: new Date(f.until).toLocaleDateString(dateLocale()) })}
            </div>
            {/* Полоска — сколько из срока процента уже прошло. */}
            <Progress
              current={Math.min(Date.now(), new Date(f.until).getTime()) - new Date(f.startedAt).getTime()}
              target={new Date(f.until).getTime() - new Date(f.startedAt).getTime()}
            />
            {f.accruedBonus > 0 && (
              <p className="muted" style={{ margin: '8px 0 0' }}>
                {t('friends.progressBonus', { amount: formatDram(f.accruedBonus) })}
              </p>
            )}
          </Card>
        ))
      )}

      <p className="muted">{t('friends.protection')}</p>
    </div>
  );
}

function statusClass(status: string): string {
  if (status === 'REWARDED' || status === 'CONDITION_MET') return 'badge badge--ok';
  if (status === 'BLOCKED') return 'badge badge--warn';
  if (status === 'EXPIRED') return 'badge badge--danger';
  return 'badge';
}
