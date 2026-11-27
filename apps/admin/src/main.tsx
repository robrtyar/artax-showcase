import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';

import { App } from './App';
import './admin.css';

const queryClient = new QueryClient({
  defaultOptions: {
    queries: {
      // Без автообновления: опрос каждые 20 секунд съел весь бесплатный трафик
      // Render. Данные грузятся при открытии страницы, после действий
      // оператора и по кнопке «Обновить» вверху. О новых заявках на выплату
      // операторы и так узнают из Telegram.
      refetchInterval: false,
      refetchOnWindowFocus: false,
      retry: 1,
    },
  },
});

// Служебный файл нужен браузеру, чтобы предложить «Установить приложение».
// В предпросмотре (preview.html) его не регистрируем.
if ('serviceWorker' in navigator && !location.pathname.includes('preview')) {
  navigator.serviceWorker.register('/sw.js').catch(() => undefined);
}

createRoot(document.getElementById('root') as HTMLElement).render(
  <StrictMode>
    <QueryClientProvider client={queryClient}>
      <App />
    </QueryClientProvider>
  </StrictMode>,
);
