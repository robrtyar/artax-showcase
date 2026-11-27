/** Обёртка над Telegram WebApp SDK. В обычном браузере всё должно деградировать мягко. */

interface TelegramWebApp {
  initData: string;
  initDataUnsafe?: { start_param?: string; user?: { language_code?: string } };
  colorScheme?: 'light' | 'dark';
  ready(): void;
  expand(): void;
  close?(): void;
  HapticFeedback?: {
    impactOccurred(style: 'light' | 'medium' | 'heavy'): void;
    notificationOccurred(type: 'error' | 'success' | 'warning'): void;
  };
  requestContact?(callback: (ok: boolean) => void): void;
  openTelegramLink?(url: string): void;
  /** Открыть ссылку во внешнем браузере, а не внутри Telegram. */
  openLink?(url: string): void;
  showAlert?(message: string): void;
  setHeaderColor?(color: string): void;
  setBackgroundColor?(color: string): void;
}

declare global {
  interface Window {
    Telegram?: { WebApp?: TelegramWebApp };
  }
}

export const tg = (): TelegramWebApp | null => window.Telegram?.WebApp ?? null;

export function initTelegram(): void {
  const app = tg();
  if (!app) return;
  app.ready();
  app.expand();
  if (app.colorScheme) {
    document.documentElement.dataset.theme = app.colorScheme;
  }
  // Приложение всегда светлое — шапка и фон Telegram в тон ему.
  try {
    app.setHeaderColor?.('#f3f4f6');
    app.setBackgroundColor?.('#f3f4f6');
  } catch {
    /* старый Telegram без этих методов */
  }
}

export function getInitData(): string {
  return tg()?.initData ?? '';
}

/**
 * Открыто ли приложение внутри Telegram. Скрипт Telegram подключается
 * и в обычном браузере, но initData там пустая: подписанных данных о
 * пользователе нет, и войти можно только по коду с сайта.
 */
export function isInTelegram(): boolean {
  return getInitData() !== '';
}

export function getStartParam(): string | undefined {
  return tg()?.initDataUnsafe?.start_param;
}

export function haptic(kind: 'tap' | 'success' | 'error' = 'tap'): void {
  const h = tg()?.HapticFeedback;
  if (!h) return;
  if (kind === 'tap') h.impactOccurred('light');
  else h.notificationOccurred(kind);
}
