import type { ArtifactType } from './protocol.js';
import { artifactLibraries, artifactSource } from './runtime.js';

const contentSources = [
  "default-src 'none'",
  "script-src 'unsafe-inline'",
  "style-src 'unsafe-inline'",
  'img-src data: blob:',
  'font-src data:',
  'media-src data: blob:',
  "connect-src 'none'",
  "base-uri 'none'",
  "form-action 'none'",
];

export function artifactPolicy(ancestors: "'self'" | "'none'") {
  return [...contentSources, `frame-ancestors ${ancestors}`, 'sandbox allow-scripts'].join('; ');
}

function artifactDocumentPolicy() {
  // CSP forbids the sandbox directive in a meta element; the parent iframe sets its sandbox.
  return contentSources.join('; ');
}

const style = `
:root { color-scheme: light dark; }
html, body { margin: 0; }
body { padding: 16px; font: 15px/1.6 system-ui, -apple-system, "Segoe UI", sans-serif; overflow-wrap: anywhere; }
body.react { padding: 0; }
#failure { margin: 12px; padding: 12px; border-radius: 8px; white-space: pre-wrap;
  font: 12px/1.5 ui-monospace, SFMono-Regular, Menlo, monospace; color: #b42318;
  background: color-mix(in srgb, #b42318 12%, transparent); }
#failure:empty { display: none; }
img, svg { max-width: 100%; height: auto; }
pre { overflow-x: auto; padding: 12px; border-radius: 8px;
  background: color-mix(in srgb, CanvasText 8%, transparent); }
code { font: .875em ui-monospace, SFMono-Regular, Menlo, monospace; }
table { border-collapse: collapse; }
th, td { padding: 4px 10px; border: 1px solid color-mix(in srgb, CanvasText 20%, transparent); }
blockquote { margin-inline: 0; padding-inline-start: 12px;
  border-inline-start: 3px solid color-mix(in srgb, CanvasText 25%, transparent); }
`;

const draw: Record<ArtifactType, { bodyClass: string; body: string }> = {
  html: { bodyClass: '', body: 'document.open(); document.write(source); document.close();' },
  svg: { bodyClass: '', body: 'root.innerHTML = source;' },
  markdown: {
    bodyClass: '',
    body: 'run(libraries[0]); root.innerHTML = marked.parse(source);',
  },
  mermaid: {
    bodyClass: '',
    body: `run(libraries[0]);
mermaid.initialize({
  startOnLoad: false,
  securityLevel: 'strict',
  suppressErrorRendering: true,
  theme: matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'default',
});
root.innerHTML = (await mermaid.render('diagram', source)).svg;`,
  },
  react: {
    bodyClass: 'react',
    body: `const modules = {};
const define = (name, code) => {
  let factory;
  window.jianModule = (given) => { factory = given; };
  run('jianModule(function (require, module, exports) {' + code + '\n});');
  delete window.jianModule;
  if (!factory) throw new Error('The component could not be read.');
  const module = { exports: {} };
  factory((id) => {
    if (id in modules) return modules[id];
    throw new Error('Only react and react-dom can be imported, not "' + id + '".');
  }, module, module.exports);
  modules[name] = module.exports;
  return module.exports;
};
const React = define('react', libraries[0]);
define('scheduler', libraries[1]);
define('react-dom', libraries[2]);
const { createRoot } = define('react-dom/client', libraries[3]);
window.React = React;
const Component = define('artifact', source).default;
if (!Component) throw new Error('The component must be the default export.');
createRoot(root).render(React.createElement(Component));`,
  },
};

const embedded = (value: unknown) => JSON.stringify(value).replaceAll('<', '\\u003c');
const escaped = (value: string) => value.replace(/[&<>"']/g, (char) => `&#${char.charCodeAt(0)};`);

/** Build a standalone, network-isolated page from one immutable artifact version. */
export function artifactDocument(type: ArtifactType, title: string, source: string) {
  const content = artifactSource(type, source);
  const libraries = artifactLibraries(type);

  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="robots" content="noindex, nofollow">
<meta name="referrer" content="no-referrer">
<meta http-equiv="Content-Security-Policy" content="${escaped(artifactDocumentPolicy())}">
<title>${escaped(title)}</title>
<style>${style}</style>
</head>
<body class="${draw[type].bodyClass}">
<pre id="failure"></pre>
<div id="root"></div>
<script type="application/json" id="libraries">${embedded(libraries)}</script>
<script type="application/json" id="artifact">${embedded(content)}</script>
<script>
(() => {
  const read = (id) => JSON.parse(document.getElementById(id).textContent);
  const source = read('artifact');
  const libraries = read('libraries');
  const root = document.getElementById('root');
  const failure = document.getElementById('failure');
  const fail = (error) => { failure.textContent = String((error && error.message) || error); };
  addEventListener('error', (event) => fail(event.message));
  addEventListener('unhandledrejection', (event) => fail(event.reason));
  const run = (code) => {
    const script = document.createElement('script');
    script.textContent = code;
    document.head.append(script);
    script.remove();
  };
  const draw = async () => {
${draw[type].body}
  };
  draw().catch(fail);
})();
</script>
</body>
</html>`;
}
