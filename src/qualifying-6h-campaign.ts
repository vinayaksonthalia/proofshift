import { lstatSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { isAbsolute, join, relative, resolve, sep } from 'node:path';
import { parseArgs } from 'node:util';
import { runCampaign } from './campaign.ts';
import { configureTirionHome, route } from './cli-config.ts';
import { loadExhaustionLedger } from './datefns-audit.ts';
import { dateFnsBrowserZones, dateFnsVerification } from './datefns-matrix.ts';
import { dateFnsOffsetProfiles, profileTimes } from './datefns-offset-profiles.ts';
import { dateFnsZones, planDateFns, type DateFnsPack } from './datefns-plan.ts';
import { dateFnsCaseKey, discoverDateFnsWitnesses } from './datefns-probes.ts';
import { filterPassingDayjsZones, planDayjs, runDayjsInvestigation, screenDayjs, validateDayjsDir, type DayjsItem, type DayjsPluginName } from './dayjs-audit.ts';
import { runLocalInvestigation, type LocalInvestigationItem } from './local-investigation.ts';
import { atomicWrite, digest } from './workflow-store.ts';

type ScreenPlan = { pack: DateFnsPack; ids: string[] };

const allowedPacks = new Set<string>([
  'base', 'extended', 'variants', 'month-days', 'calendar', 'tokens', 'core-extra', 'parsers', 'core-wave2',
]);

function isContained(base: string, target: string): boolean {
  const rel = relative(base, target);
  return rel !== '..' && !rel.startsWith(`..${sep}`) && !isAbsolute(rel);
}

function readDateFnsScreenPlan(directory: string): ScreenPlan {
  const file = join(directory, 'datefns-screen-plan.json');
  const info = lstatSync(file);
  if (!info.isFile() || info.size > 100_000) throw new Error('Invalid date-fns screening manifest');
  const manifest: ScreenPlan = JSON.parse(readFileSync(file, 'utf8'));
  if (!allowedPacks.has(manifest.pack) ||
      !Array.isArray(manifest.ids) || !manifest.ids.length ||
      new Set(manifest.ids).size !== manifest.ids.length ||
      manifest.ids.some(id => !/^[a-z0-9]+-\d+-[a-f0-9]{10}$/.test(id))) {
    throw new Error('Invalid date-fns screening selection');
  }
  return manifest;
}

function interleave<T>(first: readonly T[], second: readonly T[]): T[] {
  const out: T[] = [];
  const max = Math.max(first.length, second.length);
  for (let i = 0; i < max; i++) {
    if (i < first.length) out.push(first[i]);
    if (i < second.length) out.push(second[i]);
  }
  return out;
}

async function loadOrComputeDayjsZones(
  realDir: string,
  dayjsRepo: string,
  plugins: readonly DayjsPluginName[],
  allZones: readonly string[],
  signal: AbortSignal,
): Promise<Map<DayjsPluginName, string[]>> {
  const file = 'dayjs-passing-zones.json';
  const full = join(realDir, file);
  let saved: Record<string, string[]> = {};
  const info = lstatSync(full, { throwIfNoEntry: false });
  if (info?.isFile() && info.size <= 500_000) {
    const parsed = JSON.parse(readFileSync(full, 'utf8'));
    if (parsed.totalZones === allZones.length && parsed.byPlugin && typeof parsed.byPlugin === 'object') {
      saved = parsed.byPlugin;
    }
  }
  const map = new Map<DayjsPluginName, string[]>();
  for (const plugin of plugins) {
    if (Array.isArray(saved[plugin]) && saved[plugin].length > 0 && saved[plugin].every(z => allZones.includes(z))) {
      map.set(plugin, saved[plugin]);
      continue;
    }
    if (signal.aborted) break;
    console.log(`Filtering official IANA zones passing pristine dayjs "${plugin}" suite (${allZones.length} total)...`);
    const passing = await filterPassingDayjsZones(dayjsRepo, plugin, allZones, signal);
    if (signal.aborted) break;
    if (!passing.length) throw new Error(`No passing baseline zones for dayjs plugin ${plugin}`);
    saved[plugin] = passing;
    map.set(plugin, passing);
    atomicWrite(realDir, file, JSON.stringify({ totalZones: allZones.length, byPlugin: saved }, null, 2) + '\n');
    console.log(`dayjs "${plugin}": ${passing.length} of ${allZones.length} official IANA zones pass baseline.`);
  }
  return map;
}

async function main() {
  const { values } = parseArgs({
    options: {
      'datefns-repo': { type: 'string' },
      'dayjs-repo': { type: 'string' },
      tools: { type: 'string' },
      pnpm: { type: 'string' },
      'exclude-ledger': { type: 'string' },
      'include-datefns-screen': { type: 'string', multiple: true },
      'dayjs-screen': { type: 'string' },
      'browser-offset-profiles': { type: 'boolean' },
      run: { type: 'string' },
      list: { type: 'boolean' },
      help: { type: 'boolean', short: 'h' },
    },
  });
  if (values.help) {
    console.log('Usage: node --env-file-if-exists=.env src/qualifying-6h-campaign.ts --datefns-repo <dir> --dayjs-repo <dir> --tools <dir> --pnpm <abs> --include-datefns-screen <dir>... --dayjs-screen <dir> [--exclude-ledger <json>] [--browser-offset-profiles] [--list | --run <dir>]');
    return;
  }
  if (!values['datefns-repo'] || !values['dayjs-repo'] || !values.tools || !values.pnpm || !values['dayjs-screen'] || !values['include-datefns-screen']?.length) {
    throw new Error('Missing required qualifying campaign arguments');
  }
  const dateFnsRepo = validateDayjsDir(values['datefns-repo'], 'date-fns repo');
  const dayjsRepo = validateDayjsDir(values['dayjs-repo'], 'dayjs repo');
  const toolsDir = validateDayjsDir(values.tools, 'tools dir');
  const cwdBase = realpathSync(process.cwd());
  const dayjsScreenDir = resolve(cwdBase, values['dayjs-screen']);
  if (!isContained(cwdBase, dayjsScreenDir)) throw new Error('dayjs screen dir escapes cwd');
  const ledgerExcluded = values['exclude-ledger'] ? loadExhaustionLedger(values['exclude-ledger']) : new Set<string>();

  const ac = new AbortController();
  process.once('SIGINT', () => ac.abort());
  process.once('SIGTERM', () => ac.abort());

  // 1. Load fresh, deduplicated date-fns witnesses (read-only from completed screening directories).
  const plans = new Map<DateFnsPack, LocalInvestigationItem[]>();
  const screenedDateFns: LocalInvestigationItem[] = [];
  for (const source of values['include-datefns-screen']) {
    const screenDir = resolve(cwdBase, source);
    if (!isContained(cwdBase, screenDir)) throw new Error('date-fns screen dir escapes cwd');
    const manifest = readDateFnsScreenPlan(realpathSync(screenDir));
    if (!plans.has(manifest.pack)) {
      plans.set(manifest.pack, planDateFns(dateFnsRepo, toolsDir, values.pnpm, manifest.pack));
    }
    const selected = plans.get(manifest.pack)!.filter(i => manifest.ids.includes(i.candidate.candidateId));
    screenedDateFns.push(...await discoverDateFnsWitnesses(selected, dateFnsRepo, ac.signal, realpathSync(screenDir), {
      variants: manifest.pack === 'variants',
      monthDays: manifest.pack === 'month-days',
      calendar: manifest.pack === 'calendar',
      tokens: manifest.pack === 'tokens',
      coreExtra: manifest.pack === 'core-extra',
      parsers: manifest.pack === 'parsers',
      coreWave2: manifest.pack === 'core-wave2',
      readOnly: true,
    }));
  }
  const dfIds = new Set<string>();
  const dfBehaviors = new Set<string>();
  const dateFnsItems = screenedDateFns.filter(item => {
    const id = item.candidate.candidateId;
    if (ledgerExcluded.has(id) || !item.witness.length || !item.heldOut.length || dfIds.has(id)) return false;
    if (dateFnsCaseKey(item.witness[0]) === dateFnsCaseKey(item.heldOut[0])) return false;
    const sig = JSON.stringify([item.target.mutation.path, [...item.witness, ...item.heldOut].toSorted((a, b) => a.localeCompare(b))]);
    if (dfBehaviors.has(sig)) return false;
    dfIds.add(id);
    dfBehaviors.add(sig);
    return true;
  });

  // 2. Load fresh, deduplicated dayjs witnesses (read-only from completed screening directory).
  const allDayjs = planDayjs(dayjsRepo, toolsDir);
  const screenedDayjs = await screenDayjs(allDayjs, dayjsRepo, ac.signal, realpathSync(dayjsScreenDir), true);
  const djIds = new Set<string>();
  const djMutations = new Set<string>();
  const dayjsItems = screenedDayjs.filter(item => {
    const id = item.candidate.candidateId;
    if (ledgerExcluded.has(id) || !item.witness.length || !item.heldOut.length || djIds.has(id)) return false;
    const mutSig = JSON.stringify([item.target.mutation.path, item.target.mutation.line, item.target.mutation.before, item.target.mutation.after]);
    if (djMutations.has(mutSig)) return false;
    djIds.add(id);
    djMutations.add(mutSig);
    return true;
  });

  const combined = interleave<
    { kind: 'date-fns'; item: LocalInvestigationItem } | { kind: 'dayjs'; item: DayjsItem }
  >(
    dateFnsItems.map(item => ({ kind: 'date-fns', item })),
    dayjsItems.map(item => ({ kind: 'dayjs', item })),
  );

  if (values.list) {
    console.log(JSON.stringify({
      total: combined.length,
      dateFns: dateFnsItems.map(i => i.candidate.candidateId),
      dayjs: dayjsItems.map(i => i.candidate.candidateId),
      dayjsByPlugin: dayjsItems.reduce<Record<string, number>>((acc, x) => { acc[x.plugin] = (acc[x.plugin] ?? 0) + 1; return acc; }, {}),
      excludedLedgerCount: ledgerExcluded.size,
    }, null, 2));
    return;
  }

  if (!values.run) throw new Error('Missing --run');
  const executable = process.env.FALSEGREEN_TIRION_EXECUTABLE;
  if (!executable || !combined.length) throw new Error('Missing worker configuration or fresh witnessed candidates');
  const runTarget = resolve(cwdBase, values.run);
  if (!isContained(cwdBase, runTarget)) throw new Error('Run dir escapes cwd');
  mkdirSync(runTarget, { recursive: true, mode: 0o700 });
  const realDir = realpathSync(runTarget);
  if (!isContained(cwdBase, realDir) || !lstatSync(realDir).isDirectory()) throw new Error('Invalid run dir');

  const zones = dateFnsZones(dateFnsRepo);
  const profiles = values['browser-offset-profiles'] ? dateFnsOffsetProfiles(zones, dateFnsBrowserZones) : undefined;
  if (profiles) {
    const metadataFile = 'datefns-chromium-offset-profiles.json';
    if (!lstatSync(join(realDir, metadataFile), { throwIfNoEntry: false })) {
      atomicWrite(realDir, metadataFile, JSON.stringify({
        configuredNodeZones: zones.length,
        profileInstants: profileTimes.map(t => new Date(t).toISOString()),
        effectiveBrowserProfiles: profiles.zones.length,
        unsupportedBrowserProfiles: profiles.profiles.filter(p => !p.representative),
        profiles: profiles.profiles,
      }, null, 2) + '\n');
    }
  }
  const browserZones = profiles?.zones ?? [];
  const dfVerify = dateFnsVerification(zones, browserZones, profiles);
  const uniquePlugins = [...new Set(dayjsItems.map(i => i.plugin))];
  const dayjsZoneMap = await loadOrComputeDayjsZones(realDir, dayjsRepo, uniquePlugins, zones, ac.signal);
  if (ac.signal.aborted) throw new Error('Qualifying campaign aborted during baseline zone check');

  const investigator = route('AGENT');
  const worker = route('WORKER');
  const home = mkdtempSync(join(realpathSync(tmpdir()), 'falsegreen-qual6h-'));
  try {
    configureTirionHome(home, worker);
    const agents = { investigator, worker, tirionHome: home, executable };
    const byKey = new Map(combined.map(entry => [`${entry.item.candidate.targetId}::${entry.item.candidate.candidateId}`, entry]));
    const state = await runCampaign({
      directory: realDir,
      candidates: combined.map(entry => entry.item.candidate),
      signal: ac.signal,
      planContext: digest(JSON.stringify({
        combined: combined.map(e => [e.kind, e.item.candidate.candidateId]),
        dateFnsZones: zones.length,
        browserProfiles: browserZones.length,
        dayjsPassingZoneCounts: Object.fromEntries([...dayjsZoneMap.entries()].map(([p, z]) => [p, z.length])),
        investigator: [investigator.provider, investigator.model],
        worker: [worker.provider, worker.model],
      })),
      resolveTarget: c => byKey.get(`${c.targetId}::${c.candidateId}`)?.item.target,
      runCandidate: async (candidate, runDir) => {
        const entry = byKey.get(`${candidate.targetId}::${candidate.candidateId}`);
        if (!entry) throw new Error('Unregistered qualifying campaign candidate');
        if (entry.kind === 'date-fns') {
          await runLocalInvestigation({
            item: entry.item,
            repositoryPath: dateFnsRepo,
            runDir,
            signal: ac.signal,
            agents,
            verify: dfVerify,
          });
        } else {
          const pluginZones = dayjsZoneMap.get(entry.item.plugin);
          if (!pluginZones?.length) throw new Error(`Missing verified zones for dayjs plugin ${entry.item.plugin}`);
          await runDayjsInvestigation({
            item: entry.item,
            repositoryPath: dayjsRepo,
            runDir,
            signal: ac.signal,
            agents,
            zones: pluginZones,
          });
        }
      },
    });
    console.log(`Qualifying campaign completed ${state.entries.filter(e => e.status === 'done').length} of ${state.entries.length} candidates.`);
    if (state.entries.some(e => e.status !== 'done')) process.exitCode = 1;
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
}

if (import.meta.main) await main();
