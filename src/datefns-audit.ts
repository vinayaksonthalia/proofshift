import { lstatSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { isAbsolute, join, relative, resolve, sep } from 'node:path';
import { parseArgs } from 'node:util';
import { runCampaign } from './campaign.ts';
import { configureTirionHome, route } from './cli-config.ts';
import { dateFnsZones, planDateFns, type DateFnsPack } from './datefns-plan.ts';
import { dateFnsBrowserPreflight, dateFnsBrowserZones, dateFnsVerification } from './datefns-matrix.ts';
import { dateFnsOffsetProfiles, profileTimes } from './datefns-offset-profiles.ts';
import { runLocalInvestigation, type LocalInvestigationItem } from './local-investigation.ts';
import { atomicWrite, digest } from './workflow-store.ts';

const screenPlanFile = 'datefns-screen-plan.json';
type ScreenPlan = { pack: DateFnsPack; ids: string[] };

function readScreenPlan(directory: string): ScreenPlan {
  const file = join(directory, screenPlanFile);
  const info = lstatSync(file);
  if (!info.isFile() || info.size > 100_000) throw new Error('Invalid date-fns screening manifest');
  const manifest: ScreenPlan = JSON.parse(readFileSync(file, 'utf8'));
  if (!['base', 'extended', 'variants', 'month-days', 'calendar', 'tokens', 'core-extra', 'parsers', 'core-wave2'].includes(manifest.pack) ||
      !Array.isArray(manifest.ids) || !manifest.ids.length ||
      new Set(manifest.ids).size !== manifest.ids.length ||
      manifest.ids.some(id => !/^[a-z0-9]+-\d+-[a-f0-9]{10}$/.test(id))) {
    throw new Error('Invalid date-fns screening selection');
  }
  return manifest;
}

function isContainedIn(baseDir: string, targetPath: string): boolean {
  const rel = relative(baseDir, targetPath);
  return rel !== '..' && !rel.startsWith(`..${sep}`) && !isAbsolute(rel);
}

export function loadExhaustionLedger(filePath: string, baseDir: string = process.cwd()): Set<string> {
  if (!filePath || filePath.includes('\0')) throw new Error('Invalid exhaustion ledger path');
  const allowedBase = realpathSync(resolve(baseDir));
  const candidate = resolve(allowedBase, filePath);
  if (!isContainedIn(allowedBase, candidate)) throw new Error('Exhaustion ledger path escapes allowed directory');
  const info = lstatSync(candidate);
  if (!info.isFile() || info.isSymbolicLink() || info.size > 200_000) {
    throw new Error('Invalid exhaustion ledger file');
  }
  const realFile = realpathSync(candidate);
  if (!isContainedIn(allowedBase, realFile)) throw new Error('Exhaustion ledger escapes allowed directory');
  const parsed: unknown = JSON.parse(readFileSync(realFile, 'utf8'));
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new Error('Invalid exhaustion ledger schema');
  }
  const record = parsed as Record<string, unknown>;
  const lists: unknown[] = [];
  if (Object.hasOwn(record, 'exhausted')) lists.push(record.exhausted);
  if (Object.hasOwn(record, 'excludedPrior')) lists.push(record.excludedPrior);
  if (Object.hasOwn(record, 'candidateIds')) lists.push(record.candidateIds);
  if (!lists.length) throw new Error('Exhaustion ledger contains no candidate lists');
  const ids = new Set<string>();
  for (const list of lists) {
    if (!Array.isArray(list)) throw new Error('Invalid exhaustion ledger candidate list');
    for (const id of list) {
      if (typeof id !== 'string' || !/^[a-z0-9][a-z0-9-]{0,127}$/.test(id)) {
        throw new Error('Invalid exhaustion ledger candidate ID');
      }
      ids.add(id);
    }
  }
  return ids;
}

async function main() {
  const { values } = parseArgs({ options: {
    repo: { type: 'string' }, tools: { type: 'string' }, pnpm: { type: 'string' },
    run: { type: 'string' }, only: { type: 'string', multiple: true }, exclude: { type: 'string', multiple: true },
    'exclude-ledger': { type: 'string' },
    list: { type: 'boolean' },
    discover: { type: 'boolean' }, 'screen-only': { type: 'boolean' },
    'include-screen': { type: 'string', multiple: true },
    extended: { type: 'boolean' }, variants: { type: 'boolean' }, 'month-days': { type: 'boolean' },
    calendar: { type: 'boolean' }, tokens: { type: 'boolean' }, 'core-extra': { type: 'boolean' }, parsers: { type: 'boolean' }, 'core-wave2': { type: 'boolean' },
    browser: { type: 'boolean' }, 'browser-preflight': { type: 'boolean' },
    'browser-offset-profiles': { type: 'boolean' },
    'retry-probe-errors': { type: 'boolean' },
    help: { type: 'boolean', short: 'h' },
  } });
  if (values.help) {
    console.log('Usage: node --env-file-if-exists=.env src/datefns-audit.ts --repo <pinned date-fns clone> --tools <ESLint/SonarJS directory> --pnpm <absolute executable> [--extended | --variants | --month-days | --calendar | --tokens | --core-extra | --parsers] [--list | --run <private directory> [--only <candidate ID>] [--exclude <candidate ID>] [--exclude-ledger <json>] [--discover | --screen-only | --include-screen <completed screening directory> | --browser-preflight] [--browser | --browser-offset-profiles]]');
  } else {
    let home: string | undefined;
    try {
      if (!values.repo || !values.tools || !values.pnpm) throw new Error('Missing configuration');
      const repositoryPath = realpathSync(values.repo);
      const packChoices = (['extended', 'variants', 'month-days', 'calendar', 'tokens', 'core-extra', 'parsers', 'core-wave2'] as const).filter(name => values[name]);
      if (packChoices.length > 1) throw new Error('Select one date-fns pack');
      const pack: DateFnsPack = packChoices[0] ?? 'base';
      if (values['include-screen'] && (packChoices.length || values.only ||
          values.discover || values.list)) throw new Error('Invalid aggregate screening options');
      if (values['browser-preflight'] && (values['include-screen'] || values.discover || values.list || values['screen-only'])) {
        throw new Error('Invalid Chromium preflight options');
      }
      if (values['retry-probe-errors'] && (!values['screen-only'] || values['include-screen'])) {
        throw new Error('Retrying probe errors requires the original screening selection');
      }
      const plans = new Map<DateFnsPack, LocalInvestigationItem[]>();
      const select = (kind: DateFnsPack, ids?: string[]) => {
        if (!plans.has(kind)) plans.set(kind, planDateFns(repositoryPath, values.tools!, values.pnpm!, kind));
        const plan = plans.get(kind)!;
        const selected = ids?.length ? plan.filter(item => ids.includes(item.candidate.candidateId)) : plan;
        if (!selected.length || ids?.some(id => !selected.some(item => item.candidate.candidateId === id))) {
          throw new Error('Invalid date-fns candidate selection');
        }
        return selected;
      };
      const selected = values['include-screen'] ? [] : select(pack, values.only);
      if (values.list) {
        console.log(JSON.stringify(selected.map(({ candidate, target, localFinding, witness }) => ({
          ...candidate, mutation: target.mutation, localFinding, hasWitness: witness.length > 0,
        })), null, 2));
      } else {
        if (!values.run) throw new Error('Missing run directory');
        const signal = new AbortController();
        process.once('SIGINT', () => signal.abort());
        process.once('SIGTERM', () => signal.abort());
        const directory = resolve(values.run);
        mkdirSync(directory, { recursive: true, mode: 0o700 });
        if (!lstatSync(directory).isDirectory()) throw new Error('Invalid run directory');
        const profiles = values['browser-offset-profiles'] ?
          dateFnsOffsetProfiles(dateFnsZones(repositoryPath), dateFnsBrowserZones) : undefined;
        if (profiles) {
          const metadata = JSON.stringify({
            configuredNodeZones: dateFnsZones(repositoryPath).length,
            configuredNodeZoneNote: 'The pinned official Node timezone names are configured environments; fixed UTC names may be ignored by a host.',
            profileInstants: profileTimes.map(time => new Date(time).toISOString()),
            effectiveBrowserProfiles: profiles.zones.length,
            unsupportedBrowserProfiles: profiles.profiles.filter(profile => !profile.representative),
            profiles: profiles.profiles,
          }, null, 2) + '\n';
          const metadataFile = 'datefns-chromium-offset-profiles.json';
          const info = lstatSync(join(directory, metadataFile), { throwIfNoEntry: false });
          if (info && (!info.isFile() || info.size > 100_000 || readFileSync(join(directory, metadataFile), 'utf8') !== metadata)) {
            throw new Error('Chromium offset profile metadata mismatch');
          }
          if (!info) atomicWrite(directory, metadataFile, metadata);
          console.log('Configured Node timezone names ' + dateFnsZones(repositoryPath).length +
            ', Chromium selectable profiles ' + profiles.zones.length + ' of ' + profiles.profiles.length + '.');
        }
        if (values['browser-preflight']) {
          const result = await dateFnsBrowserPreflight({ repositoryPath, target: selected[0].target }, directory, signal.signal, profiles);
          console.log('Chromium timezone preflight ' + result.results.filter(suite => suite.status === 'passed').length +
            ' of ' + (profiles?.zones ?? dateFnsBrowserZones).length + ' passed.');
          if (!result.passed) process.exitCode = 1;
          return;
        }
        const { discoverDateFnsWitnesses, dateFnsCaseKey } = await import('./datefns-probes.ts');
        let screened = selected;
        if (values['include-screen']) {
          screened = [];
          for (const source of values['include-screen']) {
            const screenDir = realpathSync(source);
            const manifest = readScreenPlan(screenDir);
            screened.push(...await discoverDateFnsWitnesses(
              select(manifest.pack, manifest.ids), repositoryPath, signal.signal, screenDir,
              { variants: manifest.pack === 'variants', monthDays: manifest.pack === 'month-days',
                calendar: manifest.pack === 'calendar', tokens: manifest.pack === 'tokens',
                coreExtra: manifest.pack === 'core-extra', parsers: manifest.pack === 'parsers', coreWave2: manifest.pack === 'core-wave2', readOnly: true },
            ));
          }
        } else if (values.discover || values['screen-only']) {
          screened = await discoverDateFnsWitnesses(selected, repositoryPath, signal.signal, directory, {
            variants: pack === 'variants', monthDays: pack === 'month-days',
            calendar: pack === 'calendar', tokens: pack === 'tokens',
            coreExtra: pack === 'core-extra', parsers: pack === 'parsers', coreWave2: pack === 'core-wave2',
            retryErrors: values['retry-probe-errors'],
          });
        }
        if (signal.signal.aborted) throw new Error('Date-fns discovery interrupted');
        if (values.exclude?.some(id => !screened.some(item => item.candidate.candidateId === id))) {
          throw new Error('Unknown date-fns exclusion');
        }
        const ledgerExcluded = values['exclude-ledger'] ? loadExhaustionLedger(values['exclude-ledger']) : new Set<string>();
        const candidateIds = new Set<string>();
        const behaviors = new Set<string>();
        let skippedByLedger = 0;
        const investigations = screened.filter(item => {
          const id = item.candidate.candidateId;
          if (ledgerExcluded.has(id)) {
            skippedByLedger++;
            return false;
          }
          if (!item.witness.length || !item.heldOut.length || values.exclude?.includes(id) || candidateIds.has(id)) return false;
          if (dateFnsCaseKey(item.witness[0]) === dateFnsCaseKey(item.heldOut[0])) return false;
          const assertions = [...item.witness, ...item.heldOut].toSorted((a, b) => Number(a > b) - Number(a < b));
          const behavior = JSON.stringify([item.target.mutation.path, assertions]);
          if (behaviors.has(behavior)) return false;
          candidateIds.add(id);
          behaviors.add(behavior);
          return true;
        });
        console.log('Date-fns distinct witnesses available for ' + investigations.length + ' of ' + screened.length +
          ' screened candidates' + (skippedByLedger ? ' (excluded ' + skippedByLedger + ' via exhaustion ledger).' : '.'));
        if (values['screen-only']) {
          if (!values['include-screen']) atomicWrite(directory, screenPlanFile, JSON.stringify({
            pack, ids: selected.map(item => item.candidate.candidateId),
          }, null, 2) + '\n');
          return;
        }
        const executable = process.env.FALSEGREEN_TIRION_EXECUTABLE;
        if (!executable || !investigations.length) throw new Error('Missing worker configuration or witnessed candidate');
        const investigator = route('AGENT');
        const worker = route('WORKER');
        home = mkdtempSync(join(realpathSync(tmpdir()), 'falsegreen-datefns-'));
        configureTirionHome(home, worker);
        const agents = { investigator, worker, tirionHome: home, executable };
        const zones = dateFnsZones(repositoryPath);
        const browserZones = profiles?.zones ?? (values.browser ? dateFnsBrowserZones : undefined);
        const verify = dateFnsVerification(zones, browserZones, profiles);
        const byId = new Map(investigations.map(item => [item.candidate.candidateId, item]));
        const state = await runCampaign({
          directory, candidates: investigations.map(item => item.candidate), signal: signal.signal,
          planContext: digest(JSON.stringify({
            investigations, zones, browserZones, profiles, investigator: [investigator.provider, investigator.model],
            worker: [worker.provider, worker.model],
          })),
          resolveTarget: candidate => byId.get(candidate.candidateId)?.target,
          runCandidate: async (candidate, runDir) => {
            const item = byId.get(candidate.candidateId);
            if (!item) throw new Error('Unregistered date-fns candidate');
            await runLocalInvestigation({
              item, repositoryPath, runDir, signal: signal.signal, agents,
              verify,
            });
          },
        });
        console.log('Date-fns audit completed ' + state.entries.filter(entry => entry.status === 'done').length + ' of ' + state.entries.length + ' candidates.');
        if (state.entries.some(entry => entry.status !== 'done')) process.exitCode = 1;
      }
    } catch {
      console.error('Date-fns audit stopped. Verify the pinned repository, local lint tool installation, pnpm cache and run checkpoint.');
      process.exitCode = 1;
    } finally {
      if (home) rmSync(home, { recursive: true, force: true });
    }
  }
}

if (import.meta.main) await main();
