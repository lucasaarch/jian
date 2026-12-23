import '@fontsource-variable/ibm-plex-sans';
import '@fontsource/ibm-plex-mono/400.css';
import './preview.css';
import type { Preview } from '@storybook/react-vite';
import { type ReactNode, useLayoutEffect } from 'react';

function Theme({ theme, children }: { theme: string; children: ReactNode }) {
  // Dialogs portal to the document, outside the story wrapper.
  useLayoutEffect(() => {
    const root = document.documentElement;
    root.dataset.theme = theme;
    return () => {
      delete root.dataset.theme;
    };
  }, [theme]);
  return children;
}

const preview: Preview = {
  globalTypes: {
    theme: {
      description: 'Jian appearance',
      toolbar: { title: 'Theme', icon: 'paintbrush', items: ['dark', 'light'], dynamicTitle: true },
    },
  },
  initialGlobals: { theme: 'dark' },
  parameters: {
    layout: 'fullscreen',
    backgrounds: { disable: true },
    viewport: {
      options: { phone: { name: 'Phone (390px)', styles: { width: '390px', height: '844px' } } },
    },
  },
  decorators: [
    (Story, { globals }) => (
      <Theme theme={globals.theme}>
        <Story />
      </Theme>
    ),
  ],
};

export default preview;
