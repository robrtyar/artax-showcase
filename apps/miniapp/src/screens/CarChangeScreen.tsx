import { useState } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';

import { api, ApiFailure } from '../api';
import { CarFields, EMPTY_CAR, carFromDraft, carProblems, type CarDraft } from '../components/CarFields';
import { Banner } from '../components/Layout';
import { errorText, t } from '../i18n';
import { haptic } from '../telegram';

/**
 * Смена машины из профиля. Водитель выбирает новую машину, приложение
 * заводит её во Fleet и закрепляет за ним — без звонка оператору.
 */
export function CarChangeScreen({ onClose }: { onClose: () => void }) {
  const qc = useQueryClient();
  const [draft, setDraft] = useState<CarDraft>(EMPTY_CAR);
  const car = carFromDraft(draft);
  const problems = carProblems(draft);

  const save = useMutation({
    mutationFn: () => api.changeCar(car!),
    onSuccess: async () => {
      haptic('success');
      await qc.invalidateQueries({ queryKey: ['profile'] });
      onClose();
    },
  });
  const failure = save.error as ApiFailure | null;

  return (
    <div className="screen">
      <h2>{t('carChange.title')}</h2>
      <p className="muted">{t('carChange.intro')}</p>

      <CarFields value={draft} onChange={setDraft} />

      {problems.map((p) => (
        <Banner key={p} kind="error">
          {p}
        </Banner>
      ))}
      {failure && (
        <Banner kind="error">
          {errorText(failure.code)}
          {failure.message && <div style={{ marginTop: 6, fontSize: 14 }}>{failure.message}</div>}
        </Banner>
      )}

      <button
        className="btn btn--primary"
        disabled={!car || problems.length > 0 || save.isPending}
        onClick={() => save.mutate()}
      >
        {save.isPending ? t('common.loading') : t('carChange.save')}
      </button>
      <button className="btn btn--secondary" onClick={onClose}>
        {t('common.back')}
      </button>
    </div>
  );
}
