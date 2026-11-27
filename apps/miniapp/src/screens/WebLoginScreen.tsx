import { useState } from 'react';
import { useMutation } from '@tanstack/react-query';
import { LOCALES, type Locale } from '@artax/shared';

import { api, ApiFailure } from '../api';
import { Banner } from '../components/Layout';
import { errorText, getLocale, setLocale, t } from '../i18n';

const BOT_URL = 'https://t.me/artax_demo_bot';
const TELEGRAM_DOWNLOAD_URL = 'https://telegram.org/apps';
const LOCALE_KEY = 'artax.locale';
const LOCALE_NAMES: Record<Locale, string> = { hy: 'Հայերեն', ru: 'Русский', en: 'English' };

/** Язык до входа: сервер его ещё не знает, помним на устройстве. */
export function restoreWebLocale(): void {
  try {
    const saved = localStorage.getItem(LOCALE_KEY) as Locale | null;
    if (saved && LOCALES.includes(saved)) setLocale(saved);
  } catch {
    /* без хранилища — язык по умолчанию */
  }
}

/**
 * Вход на сайт приложения — для тех, кто поставил ARTAX иконкой
 * на рабочий стол, а не открывает его из Telegram.
 *
 * Номер, потом код. Код присылает наш бот в Telegram: туда, где номер уже
 * подтверждён самим Telegram. SMS нет — они платные, а Telegram бесплатен.
 */
export function WebLoginScreen({ onDone }: { onDone: () => void }) {
  const [, rerender] = useState(0);
  const [phone, setPhone] = useState('');
  const [code, setCode] = useState('');
  const [step, setStep] = useState<'phone' | 'code'>('phone');

  const requestCode = useMutation({
    mutationFn: () => api.webRequestCode(phone),
    onSuccess: () => {
      setCode('');
      setStep('code');
    },
  });
  const verify = useMutation({
    mutationFn: () => api.webVerify(phone, code),
    onSuccess: onDone,
  });

  const phoneDigits = phone.replace(/\D/g, '');
  const failure = (requestCode.error ?? verify.error) as ApiFailure | null;

  const chooseLocale = (loc: Locale) => {
    setLocale(loc);
    try {
      localStorage.setItem(LOCALE_KEY, loc);
    } catch {
      /* не запомним — не страшно */
    }
    rerender((n) => n + 1);
  };

  return (
    <div className="app">
      <div className="screen screen--login">
        <div className="btn-group" style={{ justifyContent: 'center' }}>
          {LOCALES.map((loc) => (
            <button key={loc} className="chip" aria-pressed={getLocale() === loc} onClick={() => chooseLocale(loc)}>
              {LOCALE_NAMES[loc]}
            </button>
          ))}
        </div>

        <div className="logo" style={{ textAlign: 'center' }}>
          ARTAX
        </div>
        <h2>{t('webLogin.title')}</h2>

        {step === 'phone' && (
          <>
            <div className="field">
              <label className="field__label" htmlFor="phone">
                {t('webLogin.phoneLabel')}
              </label>
              <input
                id="phone"
                className="input"
                type="tel"
                inputMode="tel"
                autoComplete="tel"
                placeholder="+374 77 123456"
                value={phone}
                onChange={(e) => setPhone(e.target.value.replace(/[^\d+\s()-]/g, ''))}
              />
              <span className="muted">{t('webLogin.phoneHint')}</span>
            </div>

            {failure && <Banner kind="error">{errorText(failure.code, failure.message)}</Banner>}

            <button
              className="btn btn--primary"
              disabled={phoneDigits.length < 8 || requestCode.isPending}
              onClick={() => requestCode.mutate()}
            >
              {requestCode.isPending ? t('common.loading') : t('webLogin.getCode')}
            </button>
          </>
        )}

        {step === 'code' && (
          <>
            <Banner>{t('webLogin.codeSent')}</Banner>

            <div className="field">
              <label className="field__label" htmlFor="code">
                {t('webLogin.codeLabel')}
              </label>
              <input
                id="code"
                className="input"
                inputMode="numeric"
                autoComplete="one-time-code"
                maxLength={6}
                placeholder="000000"
                value={code}
                onChange={(e) => setCode(e.target.value.replace(/\D/g, '').slice(0, 6))}
              />
            </div>

            {failure && <Banner kind="error">{errorText(failure.code, failure.message)}</Banner>}

            <button
              className="btn btn--primary"
              disabled={code.length !== 6 || verify.isPending}
              onClick={() => verify.mutate()}
            >
              {verify.isPending ? t('common.loading') : t('webLogin.enter')}
            </button>
            <div className="btn-group">
              <button className="btn btn--secondary" disabled={requestCode.isPending} onClick={() => requestCode.mutate()}>
                {t('webLogin.resend')}
              </button>
              <button
                className="btn btn--secondary"
                onClick={() => {
                  requestCode.reset();
                  verify.reset();
                  setStep('phone');
                }}
              >
                {t('webLogin.changePhone')}
              </button>
            </div>

            <div className="section-title">{t('webLogin.noCodeTitle')}</div>
            <p className="muted">{t('webLogin.noCodeText')}</p>
            <a className="btn btn--secondary" href={BOT_URL} target="_blank" rel="noreferrer">
              {t('webLogin.openBot')}
            </a>
          </>
        )}

        <p className="muted" style={{ marginTop: 24, textAlign: 'center' }}>
          {t('webLogin.noTelegram')}{' '}
          <a href={TELEGRAM_DOWNLOAD_URL} target="_blank" rel="noreferrer">
            {t('webLogin.getTelegram')}
          </a>
        </p>
      </div>
    </div>
  );
}
