const sources = [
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

export function artifactContentSources() {
  return [...sources];
}

export function artifactContentSecurityPolicy(ancestors: "'self'" | "'none'") {
  return [...sources, `frame-ancestors ${ancestors}`, 'sandbox allow-scripts'].join('; ');
}
