import { useState } from 'react';

import { api, ApiFailure, session } from '../api';

/** Вход с двухфакторной проверкой (раздел 9 ТЗ). */
export function LoginPage({ onDone }: { onDone: () => void }) {
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [totp, setTotp] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [setupSecret, setSetupSecret] = useState<string | null>(null);

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      const res = await api.login(email, password, totp);
      session.save(res.token, res.fullName);
      if (res.needsTotpSetup) {
        // Без второго фактора дальше пускаем, но сразу показываем настройку:
        // откладывать её на потом в системе с деньгами не стоит.
        const setup = await api.totpSetup();
        setSetupSecret(setup.secret);
        return;
      }
      onDone();
    } catch (err) {
      setError(err instanceof ApiFailure ? err.message : 'Не удалось войти');
    } finally {
      setBusy(false);
    }
  }

  async function confirmTotp(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      await api.totpConfirm(totp);
      onDone();
    } catch (err) {
      setError(err instanceof ApiFailure ? err.message : 'Код не подошёл');
    } finally {
      setBusy(false);
    }
  }

  if (setupSecret) {
    return (
      <div className="login panel">
        <h1>Двухфакторная проверка</h1>
        <p className="muted">
          Добавьте этот ключ в приложение-аутентификатор и введите код, чтобы включить вход
          по двум факторам.
        </p>
        <p style={{ fontFamily: 'monospace', wordBreak: 'break-all' }}>{setupSecret}</p>
        <form onSubmit={confirmTotp}>
          <label>
            <span>Код из приложения</span>
            <input value={totp} onChange={(e) => setTotp(e.target.value)} inputMode="numeric" />
          </label>
          {error && <p className="error">{error}</p>}
          <button className="btn btn--primary" disabled={busy || totp.length !== 6}>
            Включить
          </button>
        </form>
        <button className="btn" style={{ marginTop: 8 }} onClick={onDone}>
          Позже
        </button>
      </div>
    );
  }

  return (
    <form className="login panel" onSubmit={submit}>
      <h1 style={{ marginBottom: 16 }}>
        <span className="brand">ARTAX</span> — админка
      </h1>
      <label>
        <span>Почта</span>
        <input value={email} onChange={(e) => setEmail(e.target.value)} type="email" autoFocus />
      </label>
      <label>
        <span>Пароль</span>
        <input value={password} onChange={(e) => setPassword(e.target.value)} type="password" />
      </label>
      <label>
        <span>Код из приложения-аутентификатора</span>
        <input value={totp} onChange={(e) => setTotp(e.target.value)} inputMode="numeric" />
      </label>
      {error && <p className="error">{error}</p>}
      <button className="btn btn--primary" disabled={busy || !email || !password}>
        {busy ? 'Входим…' : 'Войти'}
      </button>
    </form>
  );
}
