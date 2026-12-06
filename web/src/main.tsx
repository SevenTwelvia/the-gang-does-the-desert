import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { QueryClientProvider } from '@tanstack/react-query';
import { App } from './App';
import { createQueryClient } from './api/queries';
import { listenForInstallPrompt } from './lib/install';
import { applyAppearance, storedAppearance } from './lib/theme';
import { registerServiceWorker } from './lib/updates';
import { ToastProvider } from './session';
import './styles/tokens.css';
import './styles/app.css';
import './styles/chat.css';
import './styles/media.css';
import './styles/media-upload.css';
import './styles/prizes.css';
import './styles/prizes-more.css';
import './styles/ceremony.css';

applyAppearance(storedAppearance());
listenForInstallPrompt();
registerServiceWorker();

const client = createQueryClient();

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <QueryClientProvider client={client}>
      <ToastProvider>
        <App />
      </ToastProvider>
    </QueryClientProvider>
  </StrictMode>,
);
