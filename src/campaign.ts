import { randomUUID } from 'node:crypto';
import { lstatSync, mkdirSync, readFileSync, realpathSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { renderCampaignReport } from './report.ts';
import { atomicWrite, digest, isProviderLimit, lockRun, type Checkpoint, type Outcome } from './workflow-store.ts';

export interface CampaignCandidate {
  targetId: string;
  revision: string;
  candidateId: string;
}

export interface CampaignEntry {
  candidate: CampaignCandidate;
  directory: string;
  status: 'pending' | 'running' | 'done' | 'paused' | 'failed';
  attempts: number;
  retries: number;
  outcome?: Outcome;
  reason?: string;
}

export interface CampaignState {
  schemaVersion: 1;
  campaignId: string;
  planHash: string;
  startedAt: string;
  updatedAt: string;
  entries: CampaignEntry[];
  events: {
    at: string;
    pid: number;
    event: string;
    candidateId?: string;
  }[];
}

export interface CampaignOptions {
  directory: string;
  candidates: readonly CampaignCandidate[];
  runCandidate: (candidate: CampaignCandidate, runDir: string) => Promise<unknown>;
  signal?: AbortSignal;
  resolveTarget?: (candidate: CampaignCandidate) => unknown;
  planContext?: string;
  maxRetries?: number;
  retryDelayMs?: number;
  /** Wait before retrying a provider-limited child. Free quotas refill per minute. */
  providerDelayMs?: number;
}

export class CampaignRetryableError extends Error {
  constructor() { super('Transient campaign failure'); }
}

const slug = /^[a-z0-9][a-z0-9-]{0,79}$/;
const stages = ['baseline', 'survivor', 'investigate', 'challenge', 'holdout', 'verify', 'refactor', 'gate', 'done'];
const statuses = ['pending', 'running', 'done', 'paused', 'failed'];
const outcomes = ['tests-improved', 'verified-refactor', 'deferred'];

function identity({ targetId, revision, candidateId }: CampaignCandidate) {
  if (![targetId, revision, candidateId].every(value => typeof value === 'string') ||
      !slug.test(targetId) || !slug.test(candidateId) || !/^[a-f0-9]{40}$/.test(revision)) {
    throw new Error('Invalid campaign candidate identity');
  }
  return { targetId, revision, candidateId };
}

function existsAs(path: string, kind: 'directory' | 'file') {
  const info = lstatSync(path, { throwIfNoEntry: false });
  if (!info) return false;
  if (!(kind === 'directory' ? info.isDirectory() : info.isFile())) {
    throw new Error('Unexpected campaign file or directory type');
  }
  return true;
}

function loadState(root: string, planHash: string, candidates: CampaignCandidate[], maxRetries: number): CampaignState {
  const entries: CampaignEntry[] = candidates.map(candidate => ({
    candidate,
    directory: 'candidate-' + digest(JSON.stringify(candidate)),
    status: 'pending',
    attempts: 0,
    retries: 0,
  }));
  const file = join(root, 'campaign.json');
  if (!existsAs(file, 'file')) {
    const at = new Date().toISOString();
    return { schemaVersion: 1, campaignId: randomUUID(), planHash, startedAt: at, updatedAt: at, entries, events: [] };
  }
  const state: CampaignState = JSON.parse(readFileSync(file, 'utf8'));
  if (state.schemaVersion !== 1 || state.planHash !== planHash || !Array.isArray(state.events) ||
      !Array.isArray(state.entries) || state.entries.length !== entries.length ||
      entries.some((entry, index) => {
        const saved = state.entries[index];
        return !saved || JSON.stringify(identity(saved.candidate)) !== JSON.stringify(entry.candidate) ||
          saved.directory !== entry.directory || !statuses.includes(saved.status) ||
          !Number.isSafeInteger(saved.attempts) || saved.attempts < 0 ||
          !Number.isInteger(saved.retries) || saved.retries < 0 ||
          saved.retries > saved.attempts || saved.retries > maxRetries ||
          (saved.status === 'done') !== outcomes.includes(saved.outcome ?? '');
      })) {
    throw new Error('Campaign plan or checkpoint mismatch');
  }
  return state;
}

function readChild(root: string, entry: CampaignEntry): Checkpoint | undefined {
  const childDir = join(root, entry.directory);
  if (!existsAs(childDir, 'directory')) return;
  const file = join(childDir, 'checkpoint.json');
  if (!existsAs(file, 'file')) return;
  const child: Checkpoint = JSON.parse(readFileSync(file, 'utf8'));
  if (child.schemaVersion !== 1 || !stages.includes(child.stage) ||
      Object.entries(entry.candidate).some(([key, value]) => child[key as keyof CampaignCandidate] !== value) ||
      (child.stage === 'done' && !outcomes.includes(child.outcome ?? ''))) {
    throw new Error('Invalid child checkpoint');
  }
  return child;
}

export async function runCampaign(options: CampaignOptions): Promise<CampaignState> {
  const { signal, runCandidate, resolveTarget } = options;
  const candidates = options.candidates.map(identity);
  const maxRetries = options.maxRetries ?? 2;
  const retryDelayMs = options.retryDelayMs ?? 1000;
  const providerDelayMs = options.providerDelayMs ?? 60_000;
  if (!Number.isInteger(providerDelayMs) || providerDelayMs < 0 || providerDelayMs > 60_000 ||
      !Number.isInteger(maxRetries) || maxRetries < 0 || maxRetries > 2 ||
      !Number.isInteger(retryDelayMs) || retryDelayMs < 0 || retryDelayMs > 60_000 ||
      candidates.length < 1 || candidates.length > 500 ||
      new Set(candidates.map(candidate => JSON.stringify(candidate))).size !== candidates.length) {
    throw new Error('Invalid campaign plan or retry policy');
  }
  const planHash = digest(JSON.stringify({ candidates, maxRetries, retryDelayMs, context: options.planContext }));
  const path = resolve(options.directory);
  mkdirSync(path, { recursive: true, mode: 0o700 });
  existsAs(path, 'directory');
  const root = realpathSync(path);
  const release = lockRun(join(root, 'campaign.lock'));
  try {
    const state = loadState(root, planHash, candidates, maxRetries);
    const save = (event: string, entry?: CampaignEntry) => {
      const at = new Date().toISOString();
      state.updatedAt = at;
      state.events.push({ at, pid: process.pid, event, ...(entry ? { candidateId: entry.candidate.candidateId } : {}) });
      atomicWrite(root, 'campaign.json', JSON.stringify(state, null, 2) + '\n');
      atomicWrite(root, 'events.jsonl', state.events.map(item => JSON.stringify(item)).join('\n') + '\n');
    };
    const reconcile = (entry: CampaignEntry, child: Checkpoint | undefined) => {
      if (entry.status === 'done') {
        if (child?.stage !== 'done' || child.outcome !== entry.outcome) throw new Error('Completed child evidence changed');
        return true;
      }
      if (child?.stage !== 'done') return false;
      entry.status = 'done';
      entry.outcome = child.outcome;
      delete entry.reason;
      save('child_completed', entry);
      return true;
    };
    const wait = (ms: number) => delay(ms, undefined, { signal }).catch(error => {
      if (!signal?.aborted) throw error;
    });
    const retry = (entry: CampaignEntry, reason: string) => {
      if (entry.retries >= maxRetries) {
        entry.status = 'failed';
        entry.reason = 'retry_limit_reached';
        save('child_failed', entry);
        return false;
      }
      entry.retries++;
      entry.status = 'pending';
      save(reason, entry);
      return true;
    };

    try {
      if (state.entries.every(entry => entry.status === 'done' || entry.status === 'failed')) {
        for (const entry of state.entries) reconcile(entry, readChild(root, entry));
        return state;
      }
      save(state.events.length ? 'campaign_resumed' : 'campaign_started');
      let providerDown = false;
      for (const entry of state.entries) {
        if (signal?.aborted) break;
        if (reconcile(entry, readChild(root, entry)) || entry.status === 'failed') continue;
        if (entry.status === 'running' && !retry(entry, 'interrupted_child_recovered')) continue;

        const childDir = join(root, entry.directory);
        mkdirSync(childDir, { mode: 0o700, recursive: true });
        // Counted per pass, so an outage never spends the retries reserved for crashed children.
        // Once a full wait has not helped, later cases get one try each until one gets through.
        let providerWaits = 0;
        while (!signal?.aborted) {
          entry.status = 'running';
          entry.attempts++;
          save('child_started', entry);
          let failure: { transient: boolean } | undefined;
          try {
            await runCandidate(entry.candidate, childDir);
          } catch (error) {
            failure = { transient: error instanceof CampaignRetryableError };
          }
          const child = readChild(root, entry);
          const providerLimit = !failure && child?.stage !== 'done' && isProviderLimit(child?.reason) ? child.reason : undefined;
          if (!providerLimit) providerDown = false;
          if (reconcile(entry, child)) break;
          if (providerLimit && !signal?.aborted && !providerDown && providerWaits < maxRetries) {
            providerWaits++;
            entry.status = 'pending';
            save('child_waiting_for_provider', entry);
            await wait(providerDelayMs);
            continue;
          }
          if (signal?.aborted || (!failure && child)) {
            if (providerLimit) {
              entry.reason = providerLimit;
              providerDown = true;
            }
            entry.status = 'paused';
            save('child_paused', entry);
            break;
          }
          if (!failure?.transient) {
            entry.status = 'failed';
            entry.reason = failure ? 'child_execution_failed' : 'child_checkpoint_missing';
            save('child_failed', entry);
            break;
          }
          if (!retry(entry, 'child_retry_scheduled')) break;
          await wait(retryDelayMs);
        }
      }
      save(signal?.aborted ? 'campaign_paused' : 'campaign_pass_finished');
      return state;
    } finally {
      atomicWrite(root, 'morning-report.html', renderCampaignReport(state, entry => readChild(root, entry), resolveTarget));
    }
  } finally {
    release();
  }
}
