import '@fontsource/playfair-display/900.css';
import '@fontsource/fira-code/400.css';
import '@fontsource/fira-code/500.css';
import type { Preview } from '@storybook/react-vite';
import { type ReactNode, useLayoutEffect } from 'react';
import { LiveVoiceLayer } from '../src/renderer/components/chat/LiveVoiceLayer';
import { TooltipProvider } from '../src/renderer/components/ui/Tooltip';
import { useKeyboardFocus } from '../src/renderer/hooks/useKeyboardFocus';
import { applyTheme, type Theme } from '../src/renderer/lib/theme';
import { QueryProvider } from '../src/renderer/QueryProvider';
import '../src/renderer/styles.css';

function PreviewTheme({ theme, children }: { theme: Theme; children: ReactNode }) {
  useKeyboardFocus();
  useLayoutEffect(() => applyTheme(theme), [theme]);

  return children;
}

const preview: Preview = {
  tags: ['autodocs'],
  parameters: {
    layout: 'centered',
    // Keep semantic checks in CI and leave visual review to the preview.
    a11y: {
      test: 'error',
      options: {
        rules: {
          'color-contrast': { enabled: false },
          'color-contrast-enhanced': { enabled: false },
          'link-in-text-block': { enabled: false },
          'target-size': { enabled: false },
        },
      },
    },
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
  initialGlobals: { theme: 'light' },
  decorators: [
    (Story, { globals, id }) => (
      <PreviewTheme theme={globals.theme === 'dark' ? 'dark' : 'light'}>
        <QueryProvider key={id}>
          <TooltipProvider>
            <LiveVoiceLayer>
              <Story />
            </LiveVoiceLayer>
          </TooltipProvider>
        </QueryProvider>
      </PreviewTheme>
    ),
  ],
};

export default preview;
