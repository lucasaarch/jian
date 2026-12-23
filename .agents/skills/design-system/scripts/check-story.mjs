import { mkdtemp } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const [id, port = '6006'] = process.argv.slice(2);
if (!/^[a-z0-9_-]+--[a-z0-9_-]+$/i.test(id ?? '') || !/^\d{1,5}$/.test(port)) {
  throw new Error('Usage: node check-story.mjs <story-id> [port]');
}
const host = `http://127.0.0.1:${port}`;
const { entries } = await (await fetch(`${host}/index.json`)).json();
if (entries[id]?.type !== 'story') throw new Error(`Unknown story ${id} in ${host}/index.json`);

const { chromium } = createRequire(
  new URL('../../../../apps/gateway/package.json', import.meta.url),
)('playwright');
const output = await mkdtemp(join(tmpdir(), 'jian-ui-'));
console.log(output);
const browser = await chromium.launch();
try {
  for (const [width, height] of [
    [1280, 900],
    [390, 844],
  ]) {
    for (const theme of ['dark', 'light']) {
      const page = await browser.newPage({ viewport: { width, height }, colorScheme: theme });
      const errors = [];
      page.on('pageerror', (error) => errors.push(error.message));
      await page.goto(`${host}/iframe.html?id=${id}&viewMode=story&globals=theme:${theme}`);
      await page.waitForFunction(
        (value) =>
          document.documentElement.dataset.theme === value &&
          document.querySelector('#storybook-root > *, [role="dialog"], [role="alertdialog"]'),
        theme,
        { timeout: 15000 },
      );
      await page.evaluate(() => document.fonts.ready.then(() => undefined));
      const file = `${id}-${width}-${theme}.png`;
      await page.screenshot({ path: join(output, file), animations: 'disabled' });
      const overflow = await page.evaluate(() => {
        const containers = document.querySelectorAll(
          '[role="dialog"], [role="alertdialog"], [role="listbox"], [role="menu"], .page-scroller, .select-list, .overlay-body',
        );
        return [document.scrollingElement, ...containers]
          .filter((el) => el?.clientWidth && el.scrollWidth > el.clientWidth + 1)
          .map((el) => [el.getAttribute('role') || el.tagName, el.scrollWidth, el.clientWidth]);
      });
      if (errors.length || overflow.length) {
        console.error(file, { errors, overflow });
        process.exitCode = 1;
      }
      await page.close();
    }
  }
} finally {
  await browser.close();
}
