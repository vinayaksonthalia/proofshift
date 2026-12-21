import { spawn, spawnSync } from 'node:child_process';

function descendantsOf(root: number): number[] {
  const list = spawnSync('/bin/ps', ['-axo', 'pid=,ppid='], {
    encoding: 'utf8', timeout: 2_000, maxBuffer: 1_000_000,
  });
  if (list.status !== 0 || list.error) return [];
  const parentByPid = new Map<number, number>();
  for (const line of list.stdout.trim().split('\n')) {
    const [pid, parent] = line.trim().split(/\s+/).map(Number);
    if (pid > 0 && Number.isSafeInteger(parent)) parentByPid.set(pid, parent);
  }
  return [...parentByPid.keys()].filter(pid => {
    let parent = parentByPid.get(pid);
    const seen = new Set<number>();
    while (parent && !seen.has(parent)) {
      if (parent === root) return true;
      seen.add(parent);
      parent = parentByPid.get(parent);
    }
    return false;
  });
}

export function runDateFnsProcess(
  command: string, args: string[], cwd: string, env: NodeJS.ProcessEnv, signal: AbortSignal, timeoutMs: number,
): Promise<{ exitCode: number | null; timedOut: boolean }> {
  if (signal.aborted) return Promise.resolve({ exitCode: null, timedOut: false });
  return new Promise(resolve => {
    const child = spawn(command, args, { cwd, env, stdio: 'ignore', detached: true });
    let timedOut = false;
    const stop = () => {
      if (!child.pid) return;
      // Playwright may launch the browser in a separate process group. Capture
      // those descendants before killing the launcher, which can orphan them.
      const descendants = descendantsOf(child.pid);
      try { process.kill(-child.pid, 'SIGKILL'); } catch { /* process group exited */ }
      for (const pid of descendants.reverse()) {
        try { process.kill(pid, 'SIGKILL'); } catch { /* worker exited */ }
      }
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
