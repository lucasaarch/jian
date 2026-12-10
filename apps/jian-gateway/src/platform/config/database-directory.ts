import { homedir } from 'node:os';
import { isAbsolute, posix, win32 } from 'node:path';

interface DatabaseDirectoryOptions {
  platform?: NodeJS.Platform;
  homeDirectory?: string;
  environment?: Partial<Pick<NodeJS.ProcessEnv, 'LOCALAPPDATA' | 'XDG_DATA_HOME'>>;
}

export function getDefaultDatabaseDirectory({
  platform = process.platform,
  homeDirectory = homedir(),
  environment = process.env,
}: DatabaseDirectoryOptions = {}): string {
  if (platform === 'win32') {
    const baseDirectory = environment.LOCALAPPDATA;
    const localDataDirectory =
      baseDirectory && win32.isAbsolute(baseDirectory)
        ? baseDirectory
        : win32.join(homeDirectory, 'AppData', 'Local');
    return win32.join(localDataDirectory, 'Jian', 'Gateway', 'postgres');
  }

  if (platform === 'darwin') {
    return posix.join(
      homeDirectory,
      'Library',
      'Application Support',
      'Jian',
      'Gateway',
      'postgres',
    );
  }

  const xdgDataHome = environment.XDG_DATA_HOME;
  const baseDirectory =
    xdgDataHome && isAbsolute(xdgDataHome)
      ? xdgDataHome
      : posix.join(homeDirectory, '.local', 'share');
  return posix.join(baseDirectory, 'jian', 'gateway', 'postgres');
}
