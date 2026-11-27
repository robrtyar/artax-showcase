import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';

import { App } from '../App';
import { session } from '../api';
import '../admin.css';
import { installMockApi } from './mock-api';

installMockApi();
// Пропускаем экран входа: в предпросмотре проверять пароль не у кого.
session.save('preview', 'Владелец парка');

const queryClient = new QueryClient({
  defaultOptions: { queries: { retry: false, refetchOnWindowFocus: false, refetchInterval: false } },
});

createRoot(document.getElementById('root') as HTMLElement).render(
  <StrictMode>
    <QueryClientProvider client={queryClient}>
      <App />
    </QueryClientProvider>
  </StrictMode>,
);
