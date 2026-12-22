import { mcpSchema } from '@jian/contracts';
import { describe, expect, it } from 'vitest';
import { freeName, MCP_APPS } from './mcp-apps';

describe('the name an app is saved under', () => {
  const nameRule = mcpSchema.shape.name;

  it.each(MCP_APPS.map((app) => [app.id, app] as const))('fits the rule for %s', (_, app) => {
    expect(nameRule.safeParse(freeName(app, [])).success).toBe(true);
    const first = freeName(app, []);
    expect(nameRule.safeParse(freeName(app, [first])).success).toBe(true);
  });

  it('uses the next free name when adding another account', () => {
    const app = MCP_APPS.find((item) => item.id === 'linear');
    expect(app && freeName(app, ['linear', 'linear_2'])).toBe('linear_3');
  });
});
