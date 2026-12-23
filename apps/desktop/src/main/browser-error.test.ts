import { describe, expect, it } from 'vitest';
import { browserErrorMessage } from './browser-error';

describe('browserErrorMessage', () => {
  it('keeps Error messages', () => {
    expect(browserErrorMessage(new Error('The browser is hidden'), 'fallback')).toBe(
      'The browser is hidden',
    );
  });

  it('keeps messages from errors serialized by another process', () => {
    expect(
      browserErrorMessage({ name: 'Error', message: 'A dialog covers Jian Browser' }, 'fallback'),
    ).toBe('A dialog covers Jian Browser');
  });

  it('uses nested reasons and a fallback for opaque failures', () => {
    expect(browserErrorMessage({ cause: { message: 'Page closed' } }, 'fallback')).toBe(
      'Page closed',
    );
    expect(browserErrorMessage({ code: 'ERR_UNKNOWN' }, 'Native browser action failed')).toBe(
      'Native browser action failed',
    );
  });
});
