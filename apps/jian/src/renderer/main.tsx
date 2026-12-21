import '@fontsource/playfair-display/900.css';
import '@fontsource/fira-code/400.css';
import '@fontsource/fira-code/500.css';
import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { App } from './App';
import { TooltipProvider } from './components/ui/Tooltip';
import { QueryProvider } from './QueryProvider';
import './styles.css';

const root = document.getElementById('root');
if (!root) throw new Error('The Jian renderer root is missing.');

createRoot(root).render(
  <StrictMode>
    <QueryProvider>
      <TooltipProvider>
        <App bridge={window.jian} />
      </TooltipProvider>
    </QueryProvider>
  </StrictMode>,
);
