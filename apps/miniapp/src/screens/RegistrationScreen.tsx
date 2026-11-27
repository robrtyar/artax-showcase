import { useEffect, useState } from 'react';
import { useMutation } from '@tanstack/react-query';
import { LICENSE_COUNTRIES, type SessionUser } from '@artax/shared';

import { api, ApiFailure } from '../api';
import { CarFields, EMPTY_CAR, Field, carFromDraft, carProblems, type CarDraft } from '../components/CarFields';
import { Banner } from '../components/Layout';
import { errorText, t } from '../i18n';

const DRAFT_KEY = 'artax.registrationDraft';

interface Form {
  firstName: string;
  lastName: string;
  /** 8 цифр после +374. */
  phone: string;
  licenseNumber: string;
  licenseCountry: string;
  licenseIssuedAt: string;
  licenseExpiresAt: string;
  car: CarDraft;
}

/** Номер из Telegram, если он армянский: 37477123456 → 77123456. */
function localDigits(phone: string | null | undefined): string {
  const d = (phone ?? '').replace(/\D/g, '');
  return d.startsWith('374') && d.length === 11 ? d.slice(3) : '';
}

/**
 * Черновик на устройстве: если оператор вернёт анкету на исправление или
 * человек случайно закроет экран, вводить всё заново не придётся.
 * Номер ВУ в черновик не пишем — это документ, а не имя.
 */
function loadDraft(): Partial<Form> {
  try {
    return JSON.parse(localStorage.getItem(DRAFT_KEY) ?? '{}') as Partial<Form>;
  } catch {
    return {};
  }
}

function saveDraft(form: Form): void {
  try {
    const { licenseNumber: _skip, ...rest } = form;
    localStorage.setItem(DRAFT_KEY, JSON.stringify(rest));
  } catch {
    /* без хранилища — просто без черновика */
  }
}

function todayYerevan(): string {
  return new Date(Date.now() + 4 * 3_600_000).toISOString().slice(0, 10);
}

/**
 * Вступление в парк: человек, водительское удостоверение и машина —
 * ровно то, что нужно, чтобы завести водителя в Яндекс Fleet.
 */
export function RegistrationScreen({
  onDone,
  onBack,
  pendingReferralCode = null,
  defaultFirstName = '',
  defaultLastName = '',
  defaultPhone = null,
}: {
  onDone: (user: SessionUser) => void;
  onBack: () => void;
  pendingReferralCode?: string | null;
  defaultFirstName?: string;
  defaultLastName?: string;
  defaultPhone?: string | null;
}) {
  const [form, setForm] = useState<Form>(() => ({
    firstName: defaultFirstName,
    lastName: defaultLastName,
    phone: localDigits(defaultPhone),
    licenseNumber: '',
    licenseCountry: 'ARM',
    licenseIssuedAt: '',
    licenseExpiresAt: '',
    ...loadDraft(),
    car: { ...EMPTY_CAR, ...(loadDraft().car ?? {}) },
  }));

  useEffect(() => saveDraft(form), [form]);

  const set =
    (key: keyof Form, clean: (v: string) => string = (v) => v) =>
    (e: { target: { value: string } }) =>
      setForm((f) => ({ ...f, [key]: clean(e.target.value) }));

  const submit = useMutation({
    mutationFn: () =>
      api.register({
        firstName: form.firstName.trim(),
        lastName: form.lastName.trim(),
        phone: `+374${form.phone}`,
        license: {
          number: form.licenseNumber,
          country: form.licenseCountry as (typeof LICENSE_COUNTRIES)[number],
          issuedAt: form.licenseIssuedAt,
          expiresAt: form.licenseExpiresAt,
        },
        car: car!,
        referralCode: pendingReferralCode ?? undefined,
      }),
    onSuccess: onDone,
  });

  // Ошибки, которые видно до отправки: лучше сказать сразу, чем после.
  const today = todayYerevan();
  const car = carFromDraft(form.car);
  const problems: string[] = [...carProblems(form.car)];
  if (form.phone && form.phone.length !== 8) problems.push(t('registration.invalid.phone'));
  if (form.licenseExpiresAt && form.licenseExpiresAt <= today) problems.push(t('registration.invalid.licenseExpired'));
  if (form.licenseIssuedAt && form.licenseIssuedAt > today) problems.push(t('registration.invalid.licenseIssued'));

  const filled =
    form.firstName.trim().length >= 2 &&
    form.lastName.trim().length >= 2 &&
    form.phone.length === 8 &&
    form.licenseNumber.replace(/[\s-]/g, '').length >= 5 &&
    Boolean(form.licenseCountry && form.licenseIssuedAt && form.licenseExpiresAt) &&
    car !== null;
  const canSubmit = filled && problems.length === 0 && !submit.isPending;

  const failure = submit.error as ApiFailure | null;

  return (
    <div className="app">
      <div className="screen">
        <div className="logo" style={{ textAlign: 'center' }}>
          ARTAX
        </div>

        <h2>{t('registration.title')}</h2>
        <p className="muted">{t('registration.intro')}</p>

        <div className="section-title">{t('registration.personal')}</div>
        <Field id="firstName" label={t('registration.firstName')}>
          <input id="firstName" className="input" value={form.firstName} onChange={set('firstName')} autoComplete="given-name" />
        </Field>
        <Field id="lastName" label={t('registration.lastName')}>
          <input id="lastName" className="input" value={form.lastName} onChange={set('lastName')} autoComplete="family-name" />
        </Field>
        <Field id="phone" label={t('registration.phone')} hint={t('registration.phoneHint')}>
          <div style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
            <span className="input" style={{ width: 'auto', flex: 'none' }}>
              +374
            </span>
            <input
              id="phone"
              className="input"
              type="tel"
              inputMode="numeric"
              autoComplete="tel-national"
              placeholder="77 123456"
              value={form.phone}
              // Вставили номер целиком (+374…, 0…) — оставляем 8 последних цифр.
              onChange={set('phone', (v) => {
                const d = v.replace(/\D/g, '');
                return (d.length > 8 ? d.slice(-8) : d).slice(0, 8);
              })}
            />
          </div>
        </Field>

        <div className="section-title">{t('registration.license')}</div>
        <Field id="licenseNumber" label={t('registration.licenseNumber')}>
          <input
            id="licenseNumber"
            className="input"
            autoCapitalize="characters"
            value={form.licenseNumber}
            onChange={set('licenseNumber', (v) => v.toUpperCase().slice(0, 24))}
          />
        </Field>
        <Field id="licenseCountry" label={t('registration.licenseCountry')}>
          <select id="licenseCountry" className="input" value={form.licenseCountry} onChange={set('licenseCountry')}>
            {LICENSE_COUNTRIES.map((c) => (
              <option key={c} value={c}>
                {t(`registration.countries.${c}`)}
              </option>
            ))}
          </select>
        </Field>
        <Field id="licenseIssuedAt" label={t('registration.licenseIssuedAt')}>
          <input
            id="licenseIssuedAt"
            className="input"
            type="date"
            max={today}
            value={form.licenseIssuedAt}
            onChange={set('licenseIssuedAt')}
          />
        </Field>
        <Field id="licenseExpiresAt" label={t('registration.licenseExpiresAt')}>
          <input
            id="licenseExpiresAt"
            className="input"
            type="date"
            min={today}
            value={form.licenseExpiresAt}
            onChange={set('licenseExpiresAt')}
          />
        </Field>

        <div className="section-title">{t('registration.car')}</div>
        <CarFields value={form.car} onChange={(next) => setForm((f) => ({ ...f, car: next }))} />

        {pendingReferralCode && <Banner>{t('registration.referral', { code: pendingReferralCode })}</Banner>}

        {problems.map((p) => (
          <Banner key={p} kind="error">
            {p}
          </Banner>
        ))}
        {failure && <Banner kind="error">{errorText(failure.code, failure.message)}</Banner>}

        <button className="btn btn--primary" disabled={!canSubmit} onClick={() => submit.mutate()}>
          {submit.isPending ? t('common.loading') : t('registration.submit')}
        </button>

        <button className="btn btn--secondary" onClick={onBack}>
          {t('common.back')}
        </button>

        <p className="muted">{t('registration.afterSubmit')}</p>
      </div>
    </div>
  );
}
