import '@fontsource/playfair-display/900.css';
import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { App } from './App';
import { QueryProvider } from './QueryProvider';
import './styles.css';

const root = document.getElementById('root');
if (!root) throw new Error('The Jian renderer root is missing.');

createRoot(root).render(
  <StrictMode>
    <QueryProvider>
      <App bridge={window.jian} />
    </QueryProvider>
  </StrictMode>,
);
