import { spawn } from 'node:child_process';

export function runDateFnsProcess(
  command: string, args: string[], cwd: string, env: NodeJS.ProcessEnv, signal: AbortSignal, timeoutMs: number,
): Promise<{ exitCode: number | null; timedOut: boolean }> {
  if (signal.aborted) return Promise.resolve({ exitCode: null, timedOut: false });
  return new Promise(resolve => {
    const child = spawn(command, args, { cwd, env, stdio: 'ignore', detached: true });
    let timedOut = false;
    const stop = () => {
      if (!child.pid) return;
      try { process.kill(-child.pid, 'SIGKILL'); } catch { /* process group exited */ }
    };
    const timeout = setTimeout(() => {
      timedOut = true;
      stop();
    }, timeoutMs);
    const done = (exitCode: number | null) => {
      clearTimeout(timeout);
      signal.removeEventListener('abort', stop);
      resolve({ exitCode, timedOut });
    };
    child.once('error', () => done(null));
    child.once('close', done);
    signal.addEventListener('abort', stop, { once: true });
    if (signal.aborted) stop();
  });
}
