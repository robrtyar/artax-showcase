import { t } from '../i18n';

/** Экраны ожидания и отказа: «Ждём подтверждения», «Не нашли вас», «Нужно исправить». */
export function StatusScreen({
  titleKey,
  textKey,
  text,
  onRetry,
}: {
  titleKey: string;
  textKey?: string;
  text?: string;
  onRetry?: () => void;
}) {
  return (
    <div className="app">
      <div className="center">
        <div className="logo">ARTAX</div>
        <h2>{t(titleKey)}</h2>
        {(text || textKey) && <p className="muted">{text ?? t(textKey as string)}</p>}
        {onRetry && (
          <button className="btn btn--primary" onClick={onRetry}>
            {t('common.retry')}
          </button>
        )}
      </div>
    </div>
  );
}
