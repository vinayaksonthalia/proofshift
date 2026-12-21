import { readFile, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { renderMorningReport } from '../src/report.ts';

const args = process.argv.slice(2);
const paths = args.filter(arg => arg !== '--preview');
if (paths.length !== 1 || args.length > 2 || paths[0].startsWith('--')) {
  console.error('Usage: node scripts/render-report.mjs RUN_DIRECTORY [--preview]');
  process.exitCode = 2;
} else {
  const runDir = resolve(paths[0]);
  async function readJson(name, optional = false) {
    try {
      return JSON.parse(await readFile(join(runDir, name), 'utf8'));
    } catch (error) {
      if (!optional || error.code !== 'ENOENT') throw error;
    }
  }
  const [checkpoint, target, recovery] = await Promise.all([
    readJson('checkpoint.json'),
    readJson('target.json', true),
    readJson('recovery.json', true),
  ]);
  const html = renderMorningReport({ checkpoint, target, recovery, preview: args.includes('--preview') });
  const output = join(runDir, 'morning-report.html');
  await writeFile(output, html);
  console.log(output);
}
