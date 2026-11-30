import type { ArtifactKind } from './artifacts';
import { type Drawing, NODE } from './diagram';

export type Theme = 'light' | 'dark';

/** How large a slide is drawn, before it is scaled to the room there is. */
export const SLIDE = { width: 1280, height: 720 };

/** A script's text within a script: nothing in it may end the element. */
const within = (code: string) => code.replace(/<(\/script|!--)/gi, '\\x3C$1');

/**
 * Before anything of the artifact runs. What goes wrong is told, so it can be shown; that it is
 * drawn, so it is not shown before; and there is no channel the page's policy does not reach.
 *
 * Asked for a picture it makes one of itself, as nobody else can look into it: its own document,
 * drawn as an image. It reaches nothing for that either.
 */
const FIRST = `<style>html,body{overscroll-behavior:none!important}</style><script>(() => {
  const say = (what) => parent.postMessage(what, '*');
  addEventListener('error', (event) =>
    say({ failed: !event.message || event.message === 'Script error.' ? 'A script in it failed.'
      : String(event.message) }));
  addEventListener('unhandledrejection', (event) =>
    say({ failed: String((event.reason && event.reason.message) || event.reason) }));
  for (const name of ['RTCPeerConnection', 'webkitRTCPeerConnection']) delete window[name];

  const drawn = () => requestAnimationFrame(() => requestAnimationFrame(() => say({ drawn: true })));
  if (document.readyState === 'complete') drawn();
  else addEventListener('load', drawn);
  // One that never ends to load is shown as far as it is.
  setTimeout(drawn, 1500);

  // Its address is not its own, so a link to a place in it would be one to somewhere else.
  addEventListener('click', (event) => {
    const link = event.target instanceof Element ? event.target.closest('a[href]') : null;
    if (!link || event.defaultPrevented) return;
    const href = link.getAttribute('href') || '';
    event.preventDefault();
    if (href.startsWith('#')) {
      const there = href === '#' ? document.documentElement
        : document.getElementById(decodeURIComponent(href.slice(1)));
      if (there) there.scrollIntoView({ behavior: 'smooth' });
    } else say({ open: href });
  });

  // Whatever it draws a while after it loaded is in the picture too.
  const quiet = () => new Promise((done) => {
    let timer = setTimeout(done, 350);
    const seen = new MutationObserver(() => { clearTimeout(timer); timer = setTimeout(done, 350); });
    seen.observe(document, { subtree: true, childList: true, attributes: true, characterData: true });
    setTimeout(done, 4000);
  });

  async function picture({ scale, type, pageHeight, height: fixed }) {
    await quiet();
    if (document.fonts) await document.fonts.ready;
    const root = document.documentElement, body = document.body;
    const width = root.clientWidth, screen = innerHeight;
    const height = Math.min(30000, fixed
      || Math.max(1, Math.ceil(root.scrollHeight), body ? Math.ceil(body.scrollHeight) : 0));
    // In the picture the window is as tall as the page: what is a share of it stays what it is here.
    const still = (css) => css.replace(/(-?\\d*\\.?\\d+)[dls]?v(h|w|min|max)\\b/g, (_, share, of) =>
      Number(share) / 100 * ({ h: screen, w: width, min: Math.min(screen, width),
        max: Math.max(screen, width) })[of] + 'px');
    const copy = root.cloneNode(true);
    const theirs = [...root.querySelectorAll('canvas')];
    [...copy.querySelectorAll('canvas')].forEach((one, at) => {
      try {
        const image = document.createElement('img'), box = theirs[at].getBoundingClientRect();
        image.src = theirs[at].toDataURL();
        image.style.cssText = 'width:' + box.width + 'px;height:' + box.height + 'px';
        one.replaceWith(image);
      } catch { /* One that cannot be read is left empty. */ }
    });
    const fields = [...root.querySelectorAll('input,textarea')];
    [...copy.querySelectorAll('input,textarea')].forEach((one, at) => {
      if (one.tagName === 'TEXTAREA') one.textContent = fields[at].value;
      else one.setAttribute('value', fields[at].value);
      if (fields[at].checked) one.setAttribute('checked', '');
    });
    const tops = [...(body ? body.querySelectorAll('*') : [])]
      .filter((one) => !one.closest('svg') || one.tagName === 'svg')
      .map((one) => Math.floor(one.getBoundingClientRect().top + scrollY));
    copy.querySelectorAll('script,noscript,link,meta,base,title,template').forEach((one) => one.remove());
    copy.querySelectorAll('style').forEach((one) => { one.textContent = still(one.textContent); });
    copy.querySelectorAll('[style]').forEach((one) => one.setAttribute('style', still(one.getAttribute('style'))));
    const last = document.createElement('style');
    // What moves is drawn where it comes to rest.
    last.textContent = '*,*::before,*::after{animation-delay:-9999s!important;'
      + 'animation-play-state:paused!important;animation-fill-mode:both!important;transition:none!important}'
      + 'html,body{min-height:' + height + 'px!important}';
    copy.append(last);
    const ground = [root, body].map((one) => one && getComputedStyle(one).backgroundColor)
      .find((color) => color && color !== 'transparent' && !/,\\s*0\\)$/.test(color)) || '#fff';
    const markup = new XMLSerializer().serializeToString(copy)
      .replace(/[\\u0000-\\u0008\\u000b\\u000c\\u000e-\\u001f]/g, '');
    const image = new Image();
    image.src = 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(
      '<svg xmlns="http://www.w3.org/2000/svg" width="' + width + '" height="' + height + '" style="font-size:'
      + getComputedStyle(root).fontSize + '"><foreignObject width="100%" height="100%">' + markup
      + '</foreignObject></svg>');
    await image.decode();
    // WebKit has the image before it has the images in it.
    await new Promise((done) => setTimeout(done, 120));

    const pages = [];
    for (let from = 0; from < height && pages.length < 200;) {
      const end = pageHeight ? from + pageHeight : height;
      // A page ends where something begins, and not through the middle of a line.
      const breaks = tops.filter((top) => top > from + pageHeight * 0.6 && top <= end);
      const to = end >= height ? height : breaks.length > 0 ? Math.max(...breaks) : end;
      const tall = pageHeight || to - from;
      const by = Math.min(scale, 16000 / tall, 16000 / width, Math.sqrt(6e7 / (width * tall)));
      const canvas = document.createElement('canvas');
      canvas.width = Math.round(width * by);
      canvas.height = Math.round(tall * by);
      const pen = canvas.getContext('2d');
      pen.fillStyle = ground;
      pen.fillRect(0, 0, canvas.width, canvas.height);
      pen.scale(by, by);
      pen.drawImage(image, 0, from, width, to - from, 0, 0, width, to - from);
      pages.push({ image: canvas.toDataURL(type, 0.92), width, height: tall });
      from = to;
    }
    return pages;
  }
  addEventListener('message', ({ source, data }) => {
    if (source !== parent || !data || !data.picture) return;
    picture(data.picture).then((pages) => say({ pages }),
      (error) => say({ unpictured: String(error && error.message || error) }));
  });
})();</script>`;

/** The script goes first in the page, and the page's own doctype before it. */
function page(source: string): string {
  const doctype = /^\s*<!doctype[^>]*>/i.exec(source)?.[0] ?? '<!doctype html>';
  return `${doctype}${FIRST}${source.replace(/^\s*<!doctype[^>]*>/i, '')}`;
}

const ground = (theme: Theme) =>
  theme === 'dark'
    ? 'color-scheme:dark;background:#111;color:#ececf1'
    : 'color-scheme:light;background:#fff;color:#22232b';

const FONT = 'font-family:system-ui,-apple-system,"Segoe UI",sans-serif';

async function mermaid(source: string, theme: Theme): Promise<string> {
  const { default: library } = await import('mermaid/dist/mermaid.min.js?raw');
  return page(`<style>body{margin:0;min-height:100vh;display:grid;place-items:center;padding:24px;
box-sizing:border-box;${ground(theme)};${FONT}}svg{max-width:100%;height:auto}</style>
<div id="drawn"></div><script>${within(library)}</script><script>
mermaid.initialize({ startOnLoad: false, securityLevel: 'strict', theme: '${theme === 'dark' ? 'dark' : 'default'}' });
mermaid.render('drawing', ${within(JSON.stringify(source))}).then(
  ({ svg }) => { document.getElementById('drawn').innerHTML = svg; },
  (error) => parent.postMessage({ failed: String(error && error.message || error) }, '*'));
</script>`);
}

async function react(source: string, theme: Theme): Promise<string> {
  const [{ transform }, core, scheduler, dom, client] = await Promise.all([
    import('sucrase'),
    import('../../node_modules/react/cjs/react.production.js?raw'),
    import('../../node_modules/scheduler/cjs/scheduler.production.js?raw'),
    import('../../node_modules/react-dom/cjs/react-dom.production.js?raw'),
    import('../../node_modules/react-dom/cjs/react-dom-client.production.js?raw'),
  ]);
  const { code } = transform(source, {
    transforms: ['typescript', 'jsx', 'imports'],
    jsxRuntime: 'classic',
    production: true,
  });
  const modules = {
    react: core.default,
    scheduler: scheduler.default,
    'react-dom': dom.default,
    'react-dom/client': client.default,
    artifact: code,
  };
  const defined = Object.entries(modules)
    .map(
      ([name, text]) =>
        `define[${JSON.stringify(name)}] = function (require, module, exports) {${within(text)}\n};`,
    )
    .join('\n');
  return page(`<style>body{margin:0;min-height:100vh;${ground(theme)};${FONT}}</style>
<div id="root"></div><script>
var define = {}, made = {};
function require(name) {
  if (!Object.prototype.hasOwnProperty.call(define, name))
    throw new Error('"' + name + '" is not there: a component imports only react.');
  if (!made[name]) { made[name] = { exports: {} }; define[name](require, made[name], made[name].exports); }
  return made[name].exports;
}
${defined}
var React = require('react');
function fail(error) {
  parent.postMessage({ failed: String(error && error.message || error) }, '*');
}
try {
  var artifact = require('artifact');
  if (typeof artifact.default !== 'function')
    throw new Error('It has no component: one is exported as the default.');
  var given = {}, tweaks = artifact.tweaks || {};
  for (var name in tweaks) {
    var tweak = tweaks[name];
    given[name] = tweak && typeof tweak === 'object' && 'default' in tweak ? tweak.default : tweak;
  }
  require('react-dom/client').createRoot(document.getElementById('root'), {
    onUncaughtError: fail,
  }).render(React.createElement(artifact.default, given));
} catch (error) { fail(error); }
</script>`);
}

/** The slides of a deck, or nothing when its source is not one. */
export function slidesOf(source: string): string[] | null {
  try {
    const { slides } = Object(JSON.parse(source));
    return Array.isArray(slides) && slides.every((slide) => typeof slide === 'string')
      ? slides
      : null;
  } catch {
    return null;
  }
}

const escaped = (text: string) => text.replace(/[&<>"]/g, (sign) => `&#${sign.charCodeAt(0)};`);

/** A width a sheet of A4 is read at, and how tall it is then. */
export const PAPER = { width: 794, height: 1123 };

/** A document as it is on paper. Markup in it is shown as it was written, as everywhere. */
export async function paperOf(markdown: string): Promise<string> {
  const { Marked } = await import('marked');
  const marked = new Marked({
    gfm: true,
    breaks: true,
    renderer: {
      html: ({ text }) => escaped(text),
      image: ({ text, href }) => escaped(text || href),
    },
  });
  return page(`<style>body{margin:0;padding:64px 72px;box-sizing:border-box;background:#fff;color:#22232b;
font-size:15px;line-height:1.6;overflow-wrap:anywhere;${FONT}}h1,h2,h3,h4{line-height:1.25;margin:1.4em 0 .5em}
h1{font-size:28px;margin-top:0}h2{font-size:21px}h3{font-size:17px}pre{background:#f4f5f7;padding:14px 16px;
border-radius:10px;white-space:pre-wrap;font-size:13px}code{font-family:ui-monospace,Menlo,monospace;font-size:.9em}
blockquote{margin:0;padding-left:16px;border-left:3px solid #d8dae0;color:#5b5f6b}
table{border-collapse:collapse}td,th{border:1px solid #d8dae0;padding:6px 10px;text-align:left}
hr{border:0;border-top:1px solid #d8dae0}</style>${marked.parse(markdown, { async: false })}`);
}

/** A drawing, as a page with nothing around it. */
export function drawingPage({ nodes, edges, width, height }: Drawing): string {
  const margin = 72;
  const lines = edges.map(
    ({ path, label, x, y }) =>
      `<path d="${path}" fill="none" stroke="#7c808c" stroke-width="1.25" marker-end="url(#end)"/>${
        label
          ? `<text x="${x}" y="${y}" text-anchor="middle" dominant-baseline="central" font-size="12" fill="#5b5f6b" stroke="#fff" stroke-width="5" paint-order="stroke">${escaped(label)}</text>`
          : ''
      }`,
  );
  const boxes = nodes.map(
    ({ lines: label, x, y, height: tall }) =>
      `<g transform="translate(${x} ${y})"><rect width="${NODE.width}" height="${tall}" rx="16" fill="#f4f5f7" stroke="#d8dae0"/>${label
        .map(
          (line, at) =>
            `<text x="${NODE.width / 2}" y="${NODE.padding + (at + 0.5) * NODE.line}" text-anchor="middle" dominant-baseline="central" font-size="13" fill="#22232b">${escaped(line)}</text>`,
        )
        .join('')}</g>`,
  );
  return page(`<style>body{margin:0;background:#fff;${FONT}}svg{display:block;width:100%;height:auto}</style>
<svg viewBox="${-margin} ${-margin} ${width + margin * 2} ${height + margin * 2}"><defs>
<marker id="end" viewBox="0 0 8 8" refX="7" refY="4" markerWidth="7" markerHeight="7" orient="auto-start-reverse">
<path d="M0 0L8 4L0 8Z" fill="#7c808c"/></marker></defs>${lines.join('')}${boxes.join('')}</svg>`);
}

/** One slide, as a page of its own. */
export const slidePage = (slide: string) =>
  page(
    `<style>html,body{margin:0;width:${SLIDE.width}px;height:${SLIDE.height}px;overflow:hidden;${FONT}}</style>${slide}`,
  );

/** The kinds that run something, and so are drawn as a page that is sealed. */
export type SealedKind = Extract<ArtifactKind, 'html' | 'react' | 'mermaid'>;

/** An artifact as a page, with all it needs in it: there is nowhere it could get more from. */
export function documentOf(kind: SealedKind, source: string, theme: Theme): Promise<string> {
  switch (kind) {
    case 'html':
      return Promise.resolve(page(source));
    case 'mermaid':
      return mermaid(source, theme);
    case 'react':
      return react(source, theme);
  }
}
