import { createHash } from 'node:crypto';
import { homedir } from 'node:os';
import { posix, win32 } from 'node:path';

type CacheDirectoryOptions = {
  platform?: NodeJS.Platform;
  homeDirectory?: string;
  environment?: NodeJS.ProcessEnv;
};

export function getGatewayCacheDirectory(
  profileDirectory: string,
  {
    platform = process.platform,
    homeDirectory = homedir(),
    environment = process.env,
  }: CacheDirectoryOptions = {},
): string {
  const path = platform === 'win32' ? win32 : posix;
  const profile = createHash('sha256').update(path.resolve(profileDirectory)).digest('hex');

  if (platform === 'darwin') {
    return path.join(homeDirectory, 'Library', 'Caches', 'Jian', 'gateway-v1', profile);
  }
  if (platform === 'win32') {
    const local = environment.LOCALAPPDATA;
    const cacheHome =
      local && path.isAbsolute(local) && path.parse(local).root.length > 1
        ? local
        : path.join(homeDirectory, 'AppData', 'Local');
    return path.join(cacheHome, 'Jian', 'Cache', 'gateway-v1', profile);
  }

  const xdg = environment.XDG_CACHE_HOME;
  const cacheHome = xdg && path.isAbsolute(xdg) ? xdg : path.join(homeDirectory, '.cache');
  return path.join(cacheHome, 'Jian', 'gateway-v1', profile);
}
