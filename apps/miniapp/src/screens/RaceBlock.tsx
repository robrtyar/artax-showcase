import { useState } from 'react';
import { useMutation, useQuery } from '@tanstack/react-query';

import { api, ApiFailure } from '../api';
import { Banner, Card, Row } from '../components/Layout';
import { dateLocale, errorText, t } from '../i18n';
import { haptic } from '../telegram';

/**
 * Блок «Гонка месяца» на экране рейтинга (раздел 7 ТЗ): дата и место,
 * кто уже прошёл отбор, сколько осталось до квалификации, и — для
 * приглашённых — подтверждение с согласием на съёмку.
 */
export function RaceBlock() {
  const race = useQuery({ queryKey: ['race'], queryFn: () => api.race() });
  const [consent, setConsent] = useState(false);

  const respond = useMutation({
    mutationFn: (accept: boolean) => api.raceRespond(accept, consent),
    onSuccess: () => {
      haptic('success');
      void race.refetch();
    },
    onError: () => haptic('error'),
  });

  if (race.isPending || !race.data) return null;
  const data = race.data;

  return (
    <>
      <div className="section-title">{data.isFinal ? t('rating.raceFinal') : t('rating.race')}</div>

      <Card>
        <Row
          label={t('rating.raceDate')}
          value={data.heldAt ? new Date(data.heldAt).toLocaleDateString(dateLocale()) : t('rating.raceTbd')}
        />
        {data.place && <Row label={t('rating.racePlace')} value={data.place} />}
        <Row
          label={t('rating.raceSeats', { taken: data.seatsTaken, total: data.seatsTotal })}
          value=""
        />

        {data.qualified.length > 0 && (
          <p className="muted" style={{ marginTop: 10 }}>
            {data.qualified.join(', ')}
          </p>
        )}

        {data.videoUrl && (
          <a className="btn btn--secondary" style={{ marginTop: 12, display: 'block', textAlign: 'center', textDecoration: 'none' }} href={data.videoUrl} target="_blank" rel="noreferrer">
            {t('rating.raceVideo')}
          </a>
        )}
      </Card>

      {data.isChampion && (
        <Banner>🏆 {t('rating.raceChampionYou')}</Banner>
      )}
      {!data.isChampion && data.champion && (
        <Card>
          <Row label={t('rating.raceChampion')} value={`🏆 ${data.champion}`} />
        </Card>
      )}

      {/* Приглашение: без согласия на съёмку участие невозможно. */}
      {data.myInvite?.status === 'INVITED' && (
        <Card>
          <p style={{ marginTop: 0 }}>{t('rating.raceQualified')}</p>
          {data.myInvite.expiresAt && (
            <p className="muted">
              {t('rating.raceInvitePending', {
                date: new Date(data.myInvite.expiresAt).toLocaleString(dateLocale()),
              })}
            </p>
          )}

          <label
            style={{ display: 'flex', gap: 10, alignItems: 'flex-start', margin: '12px 0' }}
          >
            <input
              type="checkbox"
              checked={consent}
              style={{ width: 'auto', marginTop: 4 }}
              onChange={(e) => setConsent(e.target.checked)}
            />
            <span className="muted">{t('rating.raceConsent')}</span>
          </label>

          {respond.isError && (
            <Banner kind="error">
              {errorText((respond.error as ApiFailure).code, (respond.error as Error).message)}
            </Banner>
          )}

          <button
            className="btn btn--primary"
            disabled={!consent || respond.isPending}
            onClick={() => respond.mutate(true)}
          >
            {t('rating.raceAccept')}
          </button>
          <button
            className="btn btn--secondary"
            style={{ marginTop: 8 }}
            disabled={respond.isPending}
            onClick={() => respond.mutate(false)}
          >
            {t('rating.raceDecline')}
          </button>
        </Card>
      )}

      {data.myInvite?.status === 'ACCEPTED' && <Banner>{t('rating.raceAccepted')}</Banner>}
      {data.myInvite?.status === 'DECLINED' && <p className="muted">{t('rating.raceDeclined')}</p>}
      {data.myInvite?.status === 'EXPIRED' && <p className="muted">{t('rating.raceExpired')}</p>}
      {data.myInvite?.status === 'QUEUED' && <p className="muted">{t('rating.raceQueued')}</p>}

      {!data.myInvite && data.qualification && data.qualification.ordersNeeded > 0 && (
        <p className="muted">
          {t('rating.raceQualificationHint', {
            place: data.qualification.place,
            orders: data.qualification.ordersNeeded,
          })}
        </p>
      )}
    </>
  );
}
