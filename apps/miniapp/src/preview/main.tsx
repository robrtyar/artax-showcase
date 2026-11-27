import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';

import { App } from '../App';
import { setLocale } from '../i18n';
import '../theme.css';
import '../design.css';
import { demoLocale, installMockApi, installMockTelegram } from './mock-api';

// Подменяем сеть до первого запроса приложения.
installMockTelegram();
installMockApi();
setLocale(demoLocale);

const queryClient = new QueryClient({
  defaultOptions: { queries: { retry: false, refetchOnWindowFocus: false } },
});

createRoot(document.getElementById('root') as HTMLElement).render(
  <StrictMode>
    <QueryClientProvider client={queryClient}>
      <App />
    </QueryClientProvider>
  </StrictMode>,
);
