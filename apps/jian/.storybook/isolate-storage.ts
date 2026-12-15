// Parallel Chromium pages share localStorage. Keep persisted preferences and
// conversation pins in each test page's own native Storage instead.
Object.defineProperty(window, 'localStorage', { configurable: true, value: window.sessionStorage });
