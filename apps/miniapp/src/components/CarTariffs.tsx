import { YANDEX_CARS_UPDATED, YANDEX_TARIFF_NAMES, carTariffs } from '@artax/shared';

import { t } from '../i18n';
import { Banner, Card } from './Layout';
import { Icon, IconTile } from './ui';

/** 2025-12-29 → 29.12.2025 */
function date(iso: string): string {
  const [y, m, d] = iso.split('-');
  return `${d}.${m}.${y}`;
}

/**
 * В какие тарифы Яндекса проходит машина — по списку Яндекс Про для Еревана.
 * Показывается в анкете (сразу, как выбрали машину) и в профиле водителя.
 */
export function CarTariffs({ brand, model, year }: { brand: string; model: string; year: number | null }) {
  const info = carTariffs(brand, model, year);

  if (!info.known) {
    return (
      <Card>
        <div className="section-title" style={{ marginTop: 0 }}>
          {t('tariffs.title')}
        </div>
        <p className="muted" style={{ margin: 0 }}>
          {t('tariffs.unknown')}
        </p>
      </Card>
    );
  }

  const ok = info.tariffs.filter((x) => x.ok);
  // Тарифы, куда модель проходит, но этот год ещё слишком старый.
  const later = info.tariffs.filter((x) => !x.ok && x.fromYear !== null);
  const exceptions = info.tariffs.filter((x) => !x.ok && x.fromYear === null && x.exception);

  return (
    <Card>
      <div className="card-title">
        {t('tariffs.title')}
        <Icon name="info" size={24} />
      </div>

      {year === null ? (
        <p className="muted" style={{ margin: 0 }}>
          {t('tariffs.chooseYear')}
        </p>
      ) : ok.length > 0 ? (
        <div className="btn-group" style={{ gap: 8 }}>
          {ok.map((x) => (
            <span key={x.tariff} className="badge badge--ok badge--lg">
              {YANDEX_TARIFF_NAMES[x.tariff]}
            </span>
          ))}
        </div>
      ) : (
        <Banner>{t('tariffs.none')}</Banner>
      )}

      {(later.length > 0 || exceptions.length > 0) && <div className="divider" />}

      {later.length > 0 && (
        <div className="list-item">
          <IconTile icon="trendUp" tone="grey" />
          <div className="list-item__text">
            <div style={{ fontWeight: 700 }}>
              {year === null ? t('tariffs.fromYears') : t('tariffs.laterYears')}{' '}
              {later.map((x) => t('tariffs.from', { tariff: YANDEX_TARIFF_NAMES[x.tariff], year: x.fromYear! })).join(', ')}
            </div>
            <div className="list-item__sub">
              {t('tariffs.source', { date: YANDEX_CARS_UPDATED ? date(YANDEX_CARS_UPDATED) : '—' })}
            </div>
          </div>
        </div>
      )}

      {exceptions.map((x) => (
        <p key={x.tariff} className="muted" style={{ marginBottom: 0 }}>
          {t('tariffs.exception', {
            tariff: YANDEX_TARIFF_NAMES[x.tariff],
            from: x.exception!.from,
            to: x.exception!.to,
            date: date(x.exception!.before),
          })}
        </p>
      ))}

      {later.length === 0 && (
        <p className="muted" style={{ fontSize: 13, marginBottom: 0 }}>
          {t('tariffs.source', { date: YANDEX_CARS_UPDATED ? date(YANDEX_CARS_UPDATED) : '—' })}
        </p>
      )}
    </Card>
  );
}
