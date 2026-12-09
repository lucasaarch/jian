import '@fontsource/playfair-display/900.css';
import type { Preview } from '@storybook/react-vite';
import { createElement, type ReactNode, useLayoutEffect } from 'react';
import { sb } from 'storybook/test';
import { Toaster } from '../src/components/Toaster';
import { TooltipProvider } from '../src/components/Tooltip';
import { QueryProvider } from '../src/providers/QueryProvider';
import '../src/styles.css';

sb.mock(import('../src/hooks/useTauri.ts'), { spy: true });
sb.mock(import('../src/hooks/useGatewayConnection.ts'), { spy: true });
sb.mock(import('../src/platform/gatewayApi.ts'), { spy: true });
sb.mock(import('../src/platform/threadsApi.ts'), { spy: true });
sb.mock(import('../src/platform/artifactsApi.ts'), { spy: true });
sb.mock(import('../src/platform/machinesApi.ts'), { spy: true });
sb.mock(import('../src/platform/mcpApi.ts'), { spy: true });
sb.mock(import('../src/platform/memoriesApi.ts'), { spy: true });
sb.mock(import('../src/platform/pluginsApi.ts'), { spy: true });
sb.mock(import('../src/platform/marketplacesApi.ts'), { spy: true });
sb.mock(import('../src/platform/schedulesApi.ts'), { spy: true });
sb.mock(import('../src/platform/skillsApi.ts'), { spy: true });
sb.mock(import('../src/platform/desktop.ts'), { spy: true });
sb.mock(import('../src/platform/saveFile.ts'), { spy: true });
sb.mock(import('../src/platform/gatewaySocket.ts'), { spy: true });
sb.mock(import('../src/platform/openExternalUrl.ts'), { spy: true });
sb.mock(import('@tauri-apps/plugin-process'), { spy: true });
sb.mock(import('qrcode.react'), { spy: true });

// In Chromium a window behind another gives no focus events, and what userEvent types into a field
// it did not see focused never reaches React.
const { focus } = HTMLElement.prototype;
HTMLElement.prototype.focus = function (options) {
  focus.call(this, options);
  if (!document.hasFocus()) this.dispatchEvent(new FocusEvent('focus'));
};

function ThemeWrapper({ theme, children }: { theme: 'light' | 'dark'; children?: ReactNode }) {
  useLayoutEffect(() => {
    const root = document.documentElement;
    const body = document.body;
    root.classList.toggle('dark', theme === 'dark');
    root.dataset.theme = theme;
    body.dataset.theme = theme;
    body.style.color = 'var(--ink)';
  }, [theme]);

  return children;
}

const preview: Preview = {
  parameters: {
    layout: 'centered',
  },
  globalTypes: {
    theme: {
      description: 'Color theme for the preview',
      toolbar: {
        title: 'Theme',
        icon: 'circlehollow',
        items: [
          { value: 'light', title: 'Light' },
          { value: 'dark', title: 'Dark' },
        ],
        dynamicTitle: true,
      },
    },
  },
  initialGlobals: {
    theme: 'light',
  },
  decorators: [
    (Story, { globals }) =>
      createElement(
        ThemeWrapper,
        { theme: globals.theme === 'dark' ? 'dark' : 'light' },
        createElement(
          QueryProvider,
          null,
          createElement(TooltipProvider, null, createElement(Story), createElement(Toaster)),
        ),
      ),
  ],
};

export default preview;
