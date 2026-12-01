// Runs Tauri. On Windows the app carries a browser, which is fetched first; elsewhere the system's own
// web view is the agents' browser, and there is nothing to carry.
import { spawn } from 'node:child_process';

const args = process.argv.slice(2);
if (process.platform === 'win32') {
  await import('./browser.mjs');
  args.push('--config', 'src-tauri/tauri.browser.conf.json');
}
// Through a shell where `tauri` is a script only one can run.
const shell = process.platform === 'win32';
const tauri = spawn('tauri', args, { stdio: 'inherit', shell });
for (const signal of ['SIGINT', 'SIGTERM']) process.on(signal, () => tauri.kill(signal));
tauri.on('exit', (code) => process.exit(code ?? 1));
