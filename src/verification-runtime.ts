import { accessSync, constants, mkdtempSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import { join, relative } from 'node:path';

export const gitExecutable = '/usr/bin/git';

export const verificationEnv = {
  PATH: '/usr/bin:/bin:/usr/local/bin:/opt/homebrew/bin',
  HOME: homedir(),
  LANG: 'C',
  CI: '1',
  GIT_TERMINAL_PROMPT: '0',
};

export function verificationDirectory(prefix: string, repository?: string): string {
  const home = verificationEnv.HOME;
  const info = statSync(home);
  if (!info.isDirectory() || info.uid !== process.getuid?.() || (info.mode & 0o022) !== 0) {
    throw new Error('Verification requires an owner-controlled home directory');
  }
  if (repository) {
    const path = relative(repository, home);
    if (!path || (!path.startsWith('../') && path !== '..')) {
      throw new Error('Verification directory must be outside the repository');
    }
  }
  return mkdtempSync(join(home, '.proofshift-' + prefix + '-'));
}

export function verificationCommand(command: string[]): string[] {
  if (command[0].startsWith('/')) return command;
  if (command[0] === 'npm') {
    for (const path of ['/usr/local/bin/npm', '/opt/homebrew/bin/npm', '/usr/bin/npm']) {
      try {
        accessSync(path, constants.X_OK);
        return [path, ...command.slice(1)];
      } catch {
        continue;
      }
    }
    throw new Error('An npm executable is required');
  }
  if (command[0] !== 'pnpm') throw new Error('Verification requires an absolute executable');
  for (const path of ['/usr/local/bin/pnpm', '/opt/homebrew/bin/pnpm', '/usr/bin/pnpm',
    '/usr/local/bin/corepack', '/opt/homebrew/bin/corepack', '/usr/bin/corepack']) {
    try {
      accessSync(path, constants.X_OK);
    } catch {
      continue;
    }
    return path.endsWith('/corepack') ? [path, ...command] : [path, ...command.slice(1)];
  }
  throw new Error('A pnpm or Corepack executable is required');
}
