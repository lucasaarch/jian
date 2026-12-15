import type { ListProvidersResponse } from '@jian/protocol';
import type { Meta, StoryObj } from '@storybook/react-vite';
import { expect, fn, screen, userEvent, waitFor } from 'storybook/test';
import { ImageGenerationDefault } from './ImageGenerationDefault';

const meta = {
  title: 'Components/Image Generation Default',
  component: ImageGenerationDefault,
  args: {
    gatewayId: 'fixture-image-default',
    selection: null,
    disabled: false,
    onChange: fn(),
  },
} satisfies Meta<typeof ImageGenerationDefault>;

export default meta;

export const SelectApiAccount: StoryObj<typeof meta> = {
  beforeEach: () => {
    const fetch = window.fetch;
    const accounts: ListProvidersResponse = (
      [
        {
          id: 'studio-api',
          label: 'Studio API',
          provider: 'replicate',
          mode: 'api',
          credentialKind: 'api-key',
        },
        {
          id: 'personal-api',
          label: 'Personal API',
          provider: 'replicate',
          mode: 'api',
          credentialKind: 'api-key',
        },
        {
          id: 'chatgpt-plan',
          label: 'ChatGPT',
          provider: 'openai',
          mode: 'subscription',
          credentialKind: 'subscription-token',
        },
      ] as const
    ).map((account) => ({
      ...account,
      active: true,
      baseUrl: null,
      createdAt: '2026-12-01T00:00:00.000Z',
    }));
    window.fetch = async (input, init) => {
      const request = input instanceof Request ? input : new Request(input, init);
      const url = new URL(request.url);
      if (!url.pathname.startsWith('/gateways/fixture-image-default/v1/'))
        return fetch(input, init);
      if (url.pathname.endsWith('/providers')) return Response.json(accounts);
      if (url.pathname.endsWith('/image-models')) {
        expect(url.searchParams.get('provider')).toBe('replicate');
        return Response.json([{ id: 'black-forest-labs/flux-schnell', label: 'FLUX.1 Schnell' }]);
      }
      return new Response(null, { status: 404 });
    };
    return () => {
      window.fetch = fetch;
    };
  },
  play: async ({ args, canvas }) => {
    const selector = await canvas.findByRole('combobox', { name: 'Image generation: Off' });
    await expect(selector).toBeEnabled();
    await userEvent.click(selector);
    await userEvent.click(
      await screen.findByRole('option', { name: /FLUX.1 Schnell.*Studio API/ }),
    );
    await expect(args.onChange).toHaveBeenCalledWith({
      provider: 'replicate',
      accountId: 'studio-api',
      modelId: 'black-forest-labs/flux-schnell',
    });
    await waitFor(() => {
      expect(selector).toHaveAttribute('aria-expanded', 'false');
      expect(screen.queryByRole('listbox', { hidden: true })).not.toBeInTheDocument();
      expect(document.querySelector('[data-base-ui-focus-guard][tabindex="0"]')).toBeNull();
    });
  },
};
