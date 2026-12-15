import { describe, expect, it } from 'vitest';
import { layoutSlide } from './layouts';

const read = (html: string) => new DOMParser().parseFromString(html, 'text/html');

describe('a new slide from a layout', () => {
  it('keeps the slide frame but removes existing content, scripts and redirects', () => {
    const made = read(
      layoutSlide(
        'columns',
        '<!doctype html><html><head><meta http-equiv="refresh" content="0;url=https://example.test">' +
          '<script>document.body.dataset.drawn = "1"</script></head>' +
          '<body><section data-slide="original">' +
          '<h1>Revenue</h1><p>Up 12%</p><script>chart()</script></section></body></html>',
      ),
    );

    expect(made.querySelector('meta[http-equiv="refresh"]')).toBeNull();
    const frame = made.querySelector('[data-slide="original"]');
    expect(frame?.querySelectorAll('[data-jian-placeholder]')).toHaveLength(3);
    expect(made.querySelectorAll('script')).toHaveLength(0);
    expect(made.body.textContent).not.toContain('Revenue');
  });

  it('writes into the body when the slide has no frame of its own', () => {
    const made = read(layoutSlide('title', '<html><body><h1>One</h1><p>Two</p></body></html>'));

    expect(made.body.textContent).not.toContain('One');
    expect(made.querySelector('h1[data-jian-placeholder]')).not.toBeNull();
  });

  it('is blank when asked, and plain when the deck gives it nothing to follow', () => {
    expect(
      read(layoutSlide('blank', '<body><main><p>Gone</p></main></body>')).body.textContent,
    ).toBe('');
    const plain = read(layoutSlide('text', undefined));
    expect(plain.querySelector('h2[data-jian-placeholder]')).not.toBeNull();
  });
});
