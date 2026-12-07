import '@fontsource/playfair-display/900.css';
import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import App from './App';
import { Toaster } from './components/Toaster';
import { TooltipProvider } from './components/Tooltip';
import { QueryProvider } from './providers/QueryProvider';
import './styles.css';

const rootElement = document.getElementById('root');

if (!rootElement) {
  throw new Error('The Jian panel root element is missing.');
}

createRoot(rootElement).render(
  <StrictMode>
    <QueryProvider>
      <TooltipProvider>
        <App />
      </TooltipProvider>
      <Toaster />
    </QueryProvider>
  </StrictMode>,
);
