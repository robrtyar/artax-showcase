import { useState } from 'react';
import { useMutation } from '@tanstack/react-query';
import { LOCALES, type Locale, type SessionUser } from '@artax/shared';

import { api, ApiFailure } from '../api';
import { Banner } from '../components/Layout';
import { errorText, setLocale, t } from '../i18n';
import { tg } from '../telegram';

type Step = 'choose-language' | 'ask-phone';

/** Названия языков всегда на своём языке: иначе их не найдёт тот, кому нужно. */
const LANGUAGE_NAMES: Record<Locale, string> = {
  hy: 'Հայերեն',
  ru: 'Русский',
  en: 'English',
};

/**
 * Первое открытие.
 *
 * Язык — и номер телефона. Больше ничего: есть человек в парке или нет,
 * решает сервер по подтверждённому номеру. Нашёлся — он водитель и попадает
 * к своим деньгам; не нашёлся — видит доску объявлений и кнопку вступления.
 *
 * Вопроса «вы уже работаете у нас?» здесь нет намеренно: человек может
 * не знать, как его завели во Fleet, а номер знает точно — и он же
 * единственное, чему можно верить.
 */
export function OnboardingScreen({ onDone }: { onDone: (user: SessionUser) => void }) {
  const [step, setStep] = useState<Step>('choose-language');
  const [declined, setDeclined] = useState(false);

  const chooseLanguage = useMutation({ mutationFn: (locale: Locale) => api.setLocale(locale) });

  /** Запасной путь для старых клиентов Telegram: бот присылает кнопку в чат. */
  const requestPhone = useMutation({ mutationFn: () => api.requestPhone() });

  /**
   * Контакт уходит боту, а не нам, и обрабатывается не мгновенно — поэтому
   * ждём, опрашивая своё состояние. Без ожидания водитель видел бы, что
   * «ничего не произошло», и жал кнопку повторно.
   */
  const waitForPhone = useMutation({
    mutationFn: async () => {
      for (let i = 0; i < 20; i++) {
        const session = await api.me();
        // Роль могла появиться только что — без перезахода все экраны
        // ответят «нет доступа» и останутся пустыми.
        if (session.entry !== 'ONBOARDING') return (await api.login()).user;
        await new Promise((resolve) => setTimeout(resolve, 1000));
      }
      return api.me();
    },
    onSuccess: (session) => {
      if (session.entry !== 'ONBOARDING') onDone(session);
    },
  });

  const share = () => {
    const app = tg();
    if (app?.requestContact) {
      // Telegram показывает свой диалог поверх мини-аппа и сам отправляет
      // контакт боту. Уходить в чат не нужно — именно этого и ждут.
      app.requestContact((ok) => {
        setDeclined(!ok);
        if (ok) waitForPhone.mutate();
      });
      return;
    }
    requestPhone.mutate();
  };

  // Язык спрашиваем до всего остального: по умолчанию стоит армянский,
  // и тот, кто его не читает, не поймёт даже, о чём его спрашивают.
  if (step === 'choose-language') {
    return (
      <Shell>
        <h2>{t('onboarding.chooseLanguage')}</h2>
        {LOCALES.map((locale) => (
          <button
            key={locale}
            className="btn btn--secondary"
            onClick={() => {
              setLocale(locale);
              chooseLanguage.mutate(locale);
              setStep('ask-phone');
            }}
          >
            {LANGUAGE_NAMES[locale]}
          </button>
        ))}
      </Shell>
    );
  }

  const askedInChat = requestPhone.isSuccess && requestPhone.data.sent;

  return (
    <Shell>
      <h2>{t('onboarding.sharePhone')}</h2>
      <p className="muted">{t('onboarding.phoneWhy')}</p>

      {declined && <Banner kind="error">{t('onboarding.phoneDeclined')}</Banner>}
      {requestPhone.isSuccess && !requestPhone.data.sent && (
        <Banner kind="error">{t('onboarding.phoneFailed')}</Banner>
      )}
      {requestPhone.isError && (
        <Banner kind="error">{errorText((requestPhone.error as ApiFailure).code)}</Banner>
      )}

      {waitForPhone.isPending ? (
        <Banner>{t('onboarding.phoneWaiting')}</Banner>
      ) : askedInChat ? (
        <>
          <Banner>{t('onboarding.phoneRequested')}</Banner>
          <button className="btn btn--primary" onClick={() => tg()?.close?.()}>
            {t('onboarding.openBot')}
          </button>
          <button className="btn btn--secondary" onClick={() => waitForPhone.mutate()}>
            {t('onboarding.phoneDone')}
          </button>
        </>
      ) : (
        <button className="btn btn--primary" disabled={requestPhone.isPending} onClick={share}>
          {requestPhone.isPending ? t('common.loading') : t('onboarding.sharePhone')}
        </button>
      )}
    </Shell>
  );
}

function Shell({ children }: { children: React.ReactNode }) {
  return (
    <div className="app">
      <div className="screen" style={{ justifyContent: 'center' }}>
        <div className="logo" style={{ textAlign: 'center' }}>
          ARTAX
        </div>
        {children}
      </div>
    </div>
  );
}
