import { useMemo, type ReactNode } from 'react';
import { useQuery } from '@tanstack/react-query';
import {
  CAR_CATALOG,
  CAR_COLORS,
  CAR_MIN_YEAR,
  mergeCarCatalog,
  type CarInput,
} from '@artax/shared';

import { api } from '../api';
import { t } from '../i18n';
import { CarTariffs } from './CarTariffs';

/** Значение пункта «Нет в списке» в выпадающих списках марки и модели. */
const OTHER = '__other__';

/** Машина в том виде, как её заполняют в форме: всё строками. */
export interface CarDraft {
  brand: string;
  model: string;
  /** Марку или модель вписали руками, потому что их не было в списке. */
  customBrand: string;
  customModel: string;
  year: string;
  color: string;
  plate: string;
  vin: string;
  sts: string;
}

export const EMPTY_CAR: CarDraft = {
  brand: '',
  model: '',
  customBrand: '',
  customModel: '',
  year: '',
  color: '',
  plate: '',
  vin: '',
  sts: '',
};

function names(d: CarDraft): { brand: string; model: string; custom: boolean } {
  const brandOther = d.brand === OTHER;
  const modelOther = brandOther || d.model === OTHER;
  return {
    brand: brandOther ? d.customBrand.trim() : d.brand,
    model: modelOther ? d.customModel.trim() : d.model,
    custom: modelOther,
  };
}

/** Ошибки, которые видно до отправки. */
export function carProblems(d: CarDraft): string[] {
  const out: string[] = [];
  if (d.vin && d.vin.length !== 17) out.push(t('registration.invalid.vin'));
  return out;
}

/** Готовая к отправке машина или null, если заполнено не всё. */
export function carFromDraft(d: CarDraft): CarInput | null {
  const { brand, model, custom } = names(d);
  const complete =
    brand.length > 0 &&
    model.length > 0 &&
    d.year.length === 4 &&
    Boolean(d.color) &&
    d.plate.replace(/[\s-]/g, '').length >= 5 &&
    (d.vin.length === 0 || d.vin.length === 17) &&
    d.sts.replace(/[\s-]/g, '').length >= 5;
  if (!complete) return null;
  return {
    brand,
    model,
    custom: custom || undefined,
    year: Number(d.year),
    color: d.color as CarInput['color'],
    plate: d.plate,
    vin: d.vin || undefined,
    sts: d.sts,
  };
}

/**
 * Поля машины: марка, модель и год — из списка Яндекса, цвет, коробка и
 * топливо — из списков Fleet. Как только машина выбрана, видно, в какие
 * тарифы она проходит. Нужно и в анкете, и при смене машины в профиле.
 */
export function CarFields({ value, onChange }: { value: CarDraft; onChange: (next: CarDraft) => void }) {
  // Список приходит с сервера (там ещё машины парка); пока грузится или
  // если сеть подвела — встроенный каталог, чтобы форма не стояла.
  const catalogQuery = useQuery({ queryKey: ['car-catalog'], queryFn: () => api.carCatalog(), staleTime: 600_000 });
  const catalog = useMemo(() => catalogQuery.data ?? mergeCarCatalog(CAR_CATALOG, []), [catalogQuery.data]);
  const years = useMemo(() => {
    const list: number[] = [];
    for (let y = new Date().getFullYear() + 1; y >= CAR_MIN_YEAR; y--) list.push(y);
    return list;
  }, []);

  const brandOther = value.brand === OTHER;
  const modelOther = brandOther || value.model === OTHER;
  const models = catalog.find((c) => c.brand === value.brand)?.models ?? [];
  const { brand, model } = names(value);

  const set =
    (key: keyof CarDraft, clean: (v: string) => string = (v) => v) =>
    (e: { target: { value: string } }) =>
      onChange({ ...value, [key]: clean(e.target.value) });

  const choose = (placeholder = true) =>
    placeholder ? (
      <option value="" disabled>
        {t('registration.choose')}
      </option>
    ) : null;

  return (
    <>
      <Field id="brand" label={t('registration.carBrand')}>
        <select
          id="brand"
          className="input"
          value={value.brand}
          // Сменили марку — модель от прежней не подходит.
          onChange={(e) => onChange({ ...value, brand: e.target.value, model: '' })}
        >
          {choose()}
          {catalog.map((c) => (
            <option key={c.brand} value={c.brand}>
              {c.brand}
            </option>
          ))}
          <option value={OTHER}>{t('registration.notInList')}</option>
        </select>
        {brandOther && (
          <input
            className="input"
            placeholder={t('registration.typeBrand')}
            value={value.customBrand}
            onChange={set('customBrand', (v) => v.slice(0, 40))}
          />
        )}
      </Field>
      {value.brand && (
        <Field id="model" label={t('registration.carModel')}>
          {!brandOther && (
            <select id="model" className="input" value={value.model} onChange={set('model')}>
              {choose()}
              {models.map((m) => (
                <option key={m} value={m}>
                  {m}
                </option>
              ))}
              <option value={OTHER}>{t('registration.notInList')}</option>
            </select>
          )}
          {modelOther && (
            <input
              id={brandOther ? 'model' : undefined}
              className="input"
              placeholder={t('registration.typeModel')}
              value={value.customModel}
              onChange={set('customModel', (v) => v.slice(0, 40))}
            />
          )}
        </Field>
      )}
      <Field id="year" label={t('registration.carYear')}>
        <select id="year" className="input" value={value.year} onChange={set('year')}>
          {choose()}
          {years.map((y) => (
            <option key={y} value={String(y)}>
              {y}
            </option>
          ))}
        </select>
      </Field>

      {/* Сразу видно, в какие тарифы пройдёт машина — до звонка оператора. */}
      {brand && model && <CarTariffs brand={brand} model={model} year={value.year ? Number(value.year) : null} />}

      <Field id="color" label={t('registration.carColor')}>
        <select id="color" className="input" value={value.color} onChange={set('color')}>
          {choose()}
          {CAR_COLORS.map((c) => (
            <option key={c} value={c}>
              {t(`registration.colors.${c}`)}
            </option>
          ))}
        </select>
      </Field>
      <Field id="plate" label={t('registration.carPlate')}>
        <input
          id="plate"
          className="input"
          autoCapitalize="characters"
          placeholder="34 SS 123"
          value={value.plate}
          onChange={set('plate', (v) => v.toUpperCase().slice(0, 14))}
        />
      </Field>
      <Field id="vin" label={t('registration.carVinOptional')} hint={t('registration.carVinHint')}>
        <input
          id="vin"
          className="input"
          autoCapitalize="characters"
          value={value.vin}
          onChange={set('vin', (v) => v.toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 17))}
        />
      </Field>
      <Field id="sts" label={t('registration.carSts')}>
        <input
          id="sts"
          className="input"
          autoCapitalize="characters"
          value={value.sts}
          onChange={set('sts', (v) => v.toUpperCase().slice(0, 24))}
        />
      </Field>
    </>
  );
}

export function Field({ id, label, hint, children }: { id: string; label: string; hint?: string; children: ReactNode }) {
  return (
    <div className="field">
      <label className="field__label" htmlFor={id}>
        {label}
      </label>
      {children}
      {hint && <span className="muted">{hint}</span>}
    </div>
  );
}
