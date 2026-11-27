import { t } from '../i18n';

/**
 * Раздел следующего этапа. Порядок разработки задан ТЗ:
 * основа → аренда → рефералы → рейтинг → гонка.
 */
export function SoonScreen({ titleKey }: { titleKey: string }) {
  return (
    <div className="screen">
      <div className="center">
        <div className="logo">ARTAX</div>
        <h2>{t(titleKey)}</h2>
        <p className="muted">{t('common.soon')}</p>
      </div>
    </div>
  );
}
