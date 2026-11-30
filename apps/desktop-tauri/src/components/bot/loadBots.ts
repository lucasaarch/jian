export type BotLife = typeof import('./botLife');

let loaded: BotLife | undefined;
let loading: Promise<BotLife> | undefined;

/** What draws the bots, once it is here: a bot that appears then is drawn in its first frame. */
export const botLife = () => loaded;

/** Three.js and everything drawn with it, apart from the app's own code. */
export function loadBotLife(): Promise<BotLife> {
  loading ??= import('./botLife').then((life) => {
    loaded = life;
    return life;
  });
  // A failed load may be tried again by the next bot.
  loading.catch(() => {
    loading = undefined;
  });
  return loading;
}

/** Loads them and has them ready to appear at once, shaders compiled and bodies shaped. */
export async function prepareBots(): Promise<void> {
  const { warmUp } = await loadBotLife();
  await warmUp();
}
