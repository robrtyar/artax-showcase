import { useEffect, useState } from 'react';

import { api } from '../api';
import { t } from '../i18n';
import { canPromptInstall, isInstalled, isIos, onInstallChange, promptInstall } from '../install';
import { isInTelegram, tg } from '../telegram';
import { Card } from './Layout';

/**
 * «Приложение на рабочем столе».
 *
 * В Telegram установить сайт нельзя — открываем его в обычном браузере,
 * там водитель входит по коду и ставит иконку. На сайте — кнопка установки
 * (Android, компьютер) или подсказка для iPhone, и кнопка «Выйти».
 */
export function InstallCard() {
  const [, rerender] = useState(0);
  useEffect(() => onInstallChange(() => rerender((n) => n + 1)), []);

  if (isInTelegram()) {
    const url = window.location.origin;
    return (
      <>
        <div className="section-title">{t('install.title')}</div>
        <Card>
          <p className="muted">{t('install.text')}</p>
          <button
            className="btn btn--secondary"
            style={{ marginTop: 8 }}
            onClick={() => {
              const app = tg();
              if (app?.openLink) app.openLink(url);
              else window.open(url, '_blank');
            }}
          >
            {t('install.openInBrowser')}
          </button>
        </Card>
      </>
    );
  }

  return (
    <>
      <div className="section-title">{t('install.title')}</div>
      <Card>
        {isInstalled() ? (
          <p className="muted">{t('install.installed')}</p>
        ) : (
          <>
            <p className="muted">{t('install.text')}</p>
            {canPromptInstall() && (
              <button className="btn btn--primary" style={{ marginTop: 8 }} onClick={() => void promptInstall()}>
                {t('install.button')}
              </button>
            )}
            {!canPromptInstall() && isIos() && (
              <p className="muted" style={{ marginTop: 8 }}>
                {t('install.ios')}
              </p>
            )}
          </>
        )}
        <button
          className="btn btn--secondary"
          style={{ marginTop: 12 }}
          onClick={() => {
            api.logout();
            window.location.reload();
          }}
        >
          {t('install.logout')}
        </button>
      </Card>
    </>
  );
}
