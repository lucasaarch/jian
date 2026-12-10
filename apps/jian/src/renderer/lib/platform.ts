/** Whether shortcuts use Mac conventions in the app or in a browser preview. */
export const mac = typeof navigator !== 'undefined' && /Mac|iPhone|iPad/.test(navigator.platform);
