import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';

import { App } from './App';
import { initInstall } from './install';
import { restoreWebLocale } from './screens/WebLoginScreen';
import { initTelegram, isInTelegram } from './telegram';
import './theme.css';
import './design.css';

initTelegram();
// На сайте (не в Telegram): язык до входа и установка иконкой.
if (!isInTelegram()) {
  document.documentElement.dataset.web = 'true';
  restoreWebLocale();
  initInstall();
}

const queryClient = new QueryClient({
  defaultOptions: {
    queries: {
      // Деньги не должны «застывать»: обновляем при возврате в приложение.
      refetchOnWindowFocus: true,
      staleTime: 15_000,
      retry: 1,
    },
  },
});

createRoot(document.getElementById('root') as HTMLElement).render(
  <StrictMode>
    <QueryClientProvider client={queryClient}>
      <App />
    </QueryClientProvider>
  </StrictMode>,
);
