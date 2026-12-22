import type { CampaignCandidate, CampaignEntry, CampaignState } from './campaign.ts';
import type { Checkpoint } from './workflow-store.ts';

export interface MorningReportInput {
  checkpoint: unknown;
  target?: unknown;
  recovery?: unknown;
  preview?: boolean;
}

/* ---------- tiny tolerant guards ---------- */

type Rec = Record<string, unknown>;

const isRecord = (v: unknown): v is Rec =>
  typeof v === 'object' && v !== null && !Array.isArray(v);

const asList = (v: unknown): unknown[] =>
  Array.isArray(v) ? v : [];

const str = (v: unknown): string | null =>
  typeof v === 'string' && v.length > 0 ? v : null;

const num = (v: unknown): number | null =>
  typeof v === 'number' && Number.isFinite(v) ? v : null;

/* ---------- escaping ---------- */

const esc = (s: string): string =>
  s.replace(/[&<>"']/g, (c) =>
    c === '&' ? '&amp;' : c === '<' ? '&lt;' : c === '>' ? '&gt;'
      : c === '"' ? '&quot;' : '&#39;');

const escText = (v: unknown): string => {
  const s = str(v);
  return s === null ? '' : esc(s.slice(0, 2000));
};

const MISSING = 'Not recorded';
const notRecorded = (label: string): string =>
  `<p class="missing"><strong>${esc(label)}</strong> ${esc(MISSING)}.</p>`;

/* ---------- safe URLs ---------- */

const safePrUrl = (v: unknown): string | null => {
  const s = str(v);
  if (!s) return null;
  return /^https:\/\/github\.com\/[A-Za-z0-9][A-Za-z0-9.-]*\/[A-Za-z0-9._-]+\/pull\/\d+$/.test(s)
    && !new URL(s).pathname.split('/').some(segment => segment === '.' || segment === '..')
    ? s : null;
};

const prLink = (v: unknown): string => {
  const url = safePrUrl(v);
  if (url) return `<a href="${esc(url)}" rel="noopener noreferrer">${esc(url)}</a>`;
  const n = num(v);
  if (n !== null) return `${esc(`#${n}`)} <span class="dim">(link not recorded)</span>`;
  return `<span class="dim">${esc(MISSING)}</span>`;
};

/* ---------- formatting ---------- */

const fmtNum = (v: unknown): string => {
  const n = num(v);
  return n === null ? `<span class="dim">${esc(MISSING)}</span>` : esc(String(n));
};

const fmtDate = (v: unknown): string => {
  const s = str(v);
  if (!s || Number.isNaN(Date.parse(s))) {
    return `<span class="dim">${esc(MISSING)}</span>`;
  }
  return `<time datetime="${esc(s)}">${esc(s.replace('T', ' '))}</time>`;
};

const fmtDur = (ms: number): string => {
  const s = Math.max(0, Math.round(ms / 1000));
  const h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60), sec = s % 60;
  if (h > 0) return `${h}h ${String(m).padStart(2, '0')}m ${String(sec).padStart(2, '0')}s`;
  if (m > 0) return `${m}m ${String(sec).padStart(2, '0')}s`;
  return `${sec}s`;
};

const fmtReceiptDur = (v: unknown): string => {
  const n = num(v);
  return n === null ? `<span class="dim">${esc(MISSING)}</span>` : esc(fmtDur(n));
};

const fmtUsdMicros = (v: unknown): string => {
  const n = num(v);
  return n === null ? `<span class="dim">${esc(MISSING)}</span>`
    : esc(`$${(n / 1_000_000).toFixed(n > 0 && n < 10_000 ? 6 : 2)}`);
};

const elapsedBetween = (a: unknown, b: unknown): string => {
  const sa = str(a), sb = str(b);
  if (!sa || !sb) return `<span class="dim">${esc(MISSING)}</span>`;
  const ta = Date.parse(sa), tb = Date.parse(sb);
  if (Number.isNaN(ta) || Number.isNaN(tb) || tb < ta) {
    return `<span class="dim">${esc(MISSING)}</span>`;
  }
  return esc(fmtDur(tb - ta));
};

/* ---------- chips and verdicts ---------- */

type Tone = 'good' | 'warn' | 'bad' | 'flat';

const chip = (label: string, tone: Tone): string =>
  `<span class="chip ${tone}">${esc(label)}</span>`;

const verdictTone = (v: unknown): Tone =>
  v === 'killed' || v === 'passed' ? 'good'
    : v === 'survived' || v === 'assertion-failure' ? 'bad'
      : v === 'blocked' || v === 'error' ? 'flat' : 'warn';

const verdictChip = (v: unknown, what: string): string => {
  const s = str(v);
  if (!s) return chip(`${what}: ${MISSING}`, 'flat');
  return chip(`${what}: ${s}`, verdictTone(s));
};

const gateChip = (gate: unknown, what: string): string => {
  const s = isRecord(gate) ? str(gate.status) : null;
  if (!s) return chip(`${what}: ${MISSING}`, 'flat');
  const tone: Tone = s === 'OK' ? 'good' : s === 'ERROR' ? 'bad' : s === 'WARN' ? 'warn' : 'flat';
  return chip(`${what}: ${s}`, tone);
};

const STAGE_LABEL: Record<string, string> = {
  'verified-refactor': 'Verified refactor',
  'tests-improved': 'Tests improved',
  'deferred': 'Deferred with evidence',
};

/* ---------- shared renderers ---------- */

const suiteTable = (results: unknown, phase: string): string => {
  const rows = asList(results).filter(isRecord);
  if (rows.length === 0) return notRecorded(phase);
  const counts = { passed: 0, failed: 0, errored: 0 };
  for (const r of rows) {
    const st = str(r.status);
    if (st === 'passed') counts.passed++;
    else if (st === 'assertion-failure') counts.failed++;
    else if (st === 'error') counts.errored++;
  }
  const body = rows.map((r) => {
    const failedNames = asList(r.failedTestNames).filter((name): name is string => typeof name === 'string');
    const namesCell = failedNames.length
      ? esc(failedNames.join(', ')) : `<span class="dim">${esc(MISSING)}</span>`;
    return `<tr>
  <th scope="row">${escText(r.name) || `<span class="dim">${esc(MISSING)}</span>`}</th>
  <td>${chip(str(r.status) ?? MISSING, verdictTone(r.status))}</td>
  <td>${fmtNum(r.exitCode)}</td>
  <td>${fmtReceiptDur(r.elapsedMs)}</td>
  <td>${fmtNum(r.totalTests)}</td>
  <td>${fmtNum(r.failedTests)}</td>
  <td>${namesCell}</td>
</tr>`;
  }).join('\n');
  return `<p class="phase-count">${esc(phase)}: ${counts.passed} passed, ${counts.failed} assertion failures, ${counts.errored} errors.</p>
<div class="scrollwrap">
<table>
  <caption>${esc(phase)} — suite results</caption>
  <thead><tr>
    <th scope="col">Suite</th><th scope="col">Status</th><th scope="col">Exit</th>
    <th scope="col">Elapsed</th><th scope="col">Total</th>
    <th scope="col">Failed</th><th scope="col">Failed test names</th>
  </tr></thead>
  <tbody>
${body}
  </tbody>
</table>
</div>`;
};

const phaseResults = (e: Rec): string[] => {
  const out: string[] = [];
  const pr = isRecord(e.phaseResults) ? e.phaseResults : {};
  const names = ['baseline', 'mutant', 'challenged', 'restored'] as const;
  for (const name of names) {
    if (Array.isArray(pr[name])) out.push(suiteTable(pr[name], name));
  }
  return out;
};

const mutationEvidence = (e: unknown, title: string): string => {
  if (!isRecord(e)) return notRecorded(title);
  const parts: string[] = [];
  const verdict = str(e.verdict);
  parts.push(`<p>${verdictChip(verdict, 'Verdict')} <span class="dim">target ${escText(e.targetId) || esc(MISSING)}, revision ${escText(e.revision) || esc(MISSING)}</span></p>`);
  const suites = phaseResults(e);
  parts.push(suites.length ? suites.join('\n') : `<p class="missing">${esc(MISSING)}: no suite results recorded.</p>`);
  const reason = str(e.reason);
  if (reason) parts.push(`<p><strong>Reason recorded:</strong> ${esc(reason)}</p>`);
  return parts.join('\n');
};

const gateSection = (gate: unknown, title: string): string => {
  if (!isRecord(gate)) return notRecorded(title);
  const parts: string[] = [];
  parts.push(`<p>${gateChip(gate, 'Gate status')}</p>`);
  const conds = asList(gate.conditions).filter(isRecord);
  if (conds.length === 0) {
    parts.push(`<p class="missing">${esc(title)} conditions: ${esc(MISSING)}.</p>`);
  } else {
    const rows = conds.map((c) => {
      const cells = Object.keys(c)
        .filter((k) => ['status', 'metricKey', 'actualValue', 'comparator', 'errorThreshold', 'warningThreshold', 'periodIndex'].includes(k))
        .filter((k) => typeof c[k] === 'string' || typeof c[k] === 'number')
        .map((k) => `${esc(k)}: ${esc(String(c[k]))}`)
        .join(' · ') || esc(MISSING);
      return `<tr><th scope="row">${esc(String(c.metricKey ?? c.status ?? MISSING))}</th><td>${cells}</td></tr>`;
    }).join('\n');
    parts.push(`<div class="scrollwrap"><table>
  <caption>${esc(title)} — conditions</caption>
  <thead><tr><th scope="col">Condition</th><th scope="col">Recorded values</th></tr></thead>
  <tbody>${rows}</tbody>
</table></div>`);
  }
  return parts.join('\n');
};

const shaCell = (v: unknown): string => {
  const s = str(v);
  return s ? `<code>${esc(s)}</code>` : `<span class="dim">${esc(MISSING)}</span>`;
};

/* ---------- target metadata ---------- */

const unwrapTarget = (t: unknown): Rec | null => {
  if (!isRecord(t)) return null;
  if (isRecord(t.target)) {
    const inner = t.target;
    return { ...inner, id: t.id ?? inner.id, witness: t.witness ?? inner.witness };
  }
  return t;
};

const targetSection = (raw: unknown): string => {
  const t = unwrapTarget(raw);
  if (!t) return notRecorded('Mutation under test');
  const mut = isRecord(t.mutation) ? t.mutation : null;
  const parts: string[] = [];
  parts.push(`<p><strong>Target</strong> ${escText(t.id) || esc(MISSING)} · <strong>repository</strong> ${escText(t.repository) || esc(MISSING)} · <strong>revision</strong> ${escText(t.revision) || esc(MISSING)}</p>`);
  if (!mut) { parts.push(notRecorded('Mutation location')); return parts.join('\n'); }
  const line = num(mut.line);
  parts.push(`<p><code>${escText(mut.path) || esc(MISSING)}</code>${line !== null ? ` : ${esc(String(line))}` : ''}</p>`);
  const before = str(mut.before), after = str(mut.after);
  if (before !== null && after !== null) {
    parts.push(`<p class="dim">Deliberate hypothetical mutation — not deployed behavior.</p>
<div class="compare">
  <div><h3>Before (original)</h3><pre><code>${esc(before)}</code></pre></div>
  <div><h3>After (hypothetical mutation)</h3><pre><code>${esc(after)}</code></pre></div>
</div>`);
  } else {
    parts.push(notRecorded('Mutation code snippets (exact before/after not recorded)'));
  }
  const w = isRecord(t.witness) ? t.witness : null;
  if (w) {
    const input = str(w.input), expected = str(w.expected) ?? num(w.expected)?.toLocaleString('en-US');
    const mutantResult = str(w.mutantResult);
    parts.push(`<h3>Witness</h3>
<p><strong>Input:</strong> <code>${input ? esc(input) : esc(MISSING)}</code></p>
<p><strong>Documented expectation:</strong> <code>${expected ? esc(expected) : esc(MISSING)}</code></p>
<p><strong>Detected on mutant:</strong> ${mutantResult ? `<code>${esc(mutantResult)}</code>` : `<span class="dim">Not recorded — no witnessed mutant result.</span>`}</p>`);
  } else {
    parts.push(notRecorded('Witness'));
  }
  return parts.join('\n');
};

/* ---------- receipts ---------- */

interface ReceiptItem { receipt: Rec; role: string; }

const collectReceipts = (cp: Rec): ReceiptItem[] => {
  const out: ReceiptItem[] = [];
  const push = (v: unknown, role: string) => { if (isRecord(v)) out.push({ receipt: v, role }); };
  push(cp.investigator, 'Investigator');
  push(cp.verifier, 'Verifier');
  push(cp.refactorVerifier, 'Refactor verifier');
  for (const a of asList(cp.challengerAttempts).filter(isRecord)) {
    push(a.worker, 'Challenger worker');
  }
  for (const a of asList(cp.refactorAttempts).filter(isRecord)) {
    push(a.worker, 'Refactor worker');
  }
  return out;
};

const uniqueReceipts = (items: ReceiptItem[]): ReceiptItem[] => {
  const seen = new Set<string>();
  return items.filter(({ receipt }) => {
    const sid = str(receipt.sessionId);
    if (!sid) return true;
    if (seen.has(sid)) return false;
    seen.add(sid);
    return true;
  });
};

const receiptField = (r: Rec, k: string): string => {
  const v = r[k];
  return (typeof v === 'string' || typeof v === 'number')
    ? esc(String(v)) : `<span class="dim">${esc(MISSING)}</span>`;
};

const resourceSection = (cp: Rec): string => {
  const items = uniqueReceipts(collectReceipts(cp));
  if (items.length === 0) return notRecorded('Resource usage (no worker receipts)');
  const sum = (k: string): string => {
    let total = 0, found = 0;
    for (const { receipt } of items) {
      const n = num(receipt[k]);
      if (n !== null) { total += n; found++; }
    }
    if (found === 0) return `<span class="dim">${esc(MISSING)}</span>`;
    const note = found < items.length
      ? ` <span class="dim">(partial: ${found} of ${items.length} receipts)</span>` : '';
    const shown = k === 'estimatedUsdMicros' ? `$${(total / 1_000_000).toFixed(total > 0 && total < 10_000 ? 6 : 2)}` : String(total);
    return esc(shown) + note;
  };
  const rows = items.map(({ receipt, role }) => `<tr>
  <th scope="row">${esc(role)}</th>
  <td>${receiptField(receipt, receipt.decision === undefined ? 'status' : 'decision')}</td>
  <td>${receiptField(receipt, 'sessionId')}</td>
  <td>${fmtReceiptDur(receipt.durationMs)}</td>
  <td>${receiptField(receipt, 'provider')}</td>
  <td>${receiptField(receipt, 'model')}</td>
  <td>${receiptField(receipt, 'inputTokens')}</td>
  <td>${receiptField(receipt, 'outputTokens')}</td>
  <td>${fmtUsdMicros(receipt.estimatedUsdMicros)}</td>
</tr>`).join('\n');
  return `<div class="scrollwrap"><table>
  <caption>Per-worker receipts (deduplicated by session where a session id exists)</caption>
  <thead><tr>
    <th scope="col">Role</th><th scope="col">Status or decision</th><th scope="col">Session</th>
    <th scope="col">Duration</th><th scope="col">Provider</th><th scope="col">Model</th>
    <th scope="col">Input tokens</th><th scope="col">Output tokens</th><th scope="col">Est. cost</th>
  </tr></thead>
  <tbody>${rows}</tbody>
</table></div>
<h3>Totals over unique actual worker receipts</h3>
<p><strong>Input tokens:</strong> ${sum('inputTokens')} · <strong>Output tokens:</strong> ${sum('outputTokens')}</p>
<p><strong>Estimated provider cost:</strong> ${sum('estimatedUsdMicros')} <span class="dim">(local notional estimate ≠ billed $0 free-tier spend)</span> · <strong>Billed amount:</strong> <span class="dim">${esc(MISSING)}</span></p>`;
};

const matrixDisclosure = (cp: Rec | null, phaseResults: Rec | null): string => {
  const parts: string[] = [];
  const meta = isRecord(cp?.timezoneMatrix) ? cp.timezoneMatrix : isRecord(cp?.browserMatrix) ? cp.browserMatrix : null;
  if (meta) {
    const nodeZones = num(meta.configuredNodeZones);
    const eff = num(meta.effectiveBrowserProfiles);
    const total = num(meta.totalBrowserProfiles);
    const unsupported = asList(meta.unsupportedBrowserProfiles);
    const note = str(meta.note) ?? str(meta.configuredNodeZoneNote);
    if (nodeZones !== null) parts.push(`Configured Node TZ labels: <strong>${fmtNum(nodeZones)}</strong> (environment labels, not proven distinct effective zones).`);
    if (eff !== null) parts.push(`Chromium selectable profiles: <strong>${fmtNum(eff)}${total !== null ? ' of ' + fmtNum(total) : ''}</strong>.`);
    if (unsupported.length > 0) parts.push(`Unsupported fixed-offset profiles: <strong>${fmtNum(unsupported.length)}</strong>.`);
    if (note) parts.push(esc(note));
  } else if (phaseResults) {
    const allSuites = Object.values(phaseResults).flatMap(v => asList(v)).filter(isRecord);
    const nodeNames = new Set<string>();
    const chromiumNames = new Set<string>();
    for (const s of allSuites) {
      const name = str(s.name);
      if (!name) continue;
      if (name.startsWith('chromium-timezone-')) chromiumNames.add(name);
      else if (name.startsWith('timezone-')) nodeNames.add(name);
    }
    if (nodeNames.size > 0) parts.push(`Configured Node TZ labels run: <strong>${fmtNum(nodeNames.size)}</strong>.`);
    if (chromiumNames.size > 0) parts.push(`Chromium timezone profiles run: <strong>${fmtNum(chromiumNames.size)}</strong>.`);
  }
  return parts.length ? `<p class="verdict-note">${parts.join(' · ')}</p>` : '';
};

/* ---------- recovery ---------- */

const recoverySection = (r: unknown): string => {
  if (!isRecord(r)) return notRecorded('Independent recovery receipt');
  const kind = str(r.kind) ?? '';
  const isFixture = /fixture|smoke/i.test(kind);
  const parts: string[] = [];
  parts.push(`<p>${chip(isFixture ? 'Separate deterministic smoke (fixture run) — not an overnight restart' : 'Recovery receipt', 'flat')}</p>`);
  parts.push(`<p><strong>Kind:</strong> ${escText(r.kind) || esc(MISSING)} · <strong>Verified:</strong> ${typeof r.verified === 'boolean' ? esc(String(r.verified)) : esc(MISSING)} · <strong>Checkpoint:</strong> ${escText(r.checkpointId) || esc(MISSING)}</p>`);
  const killPid = num(r.killPid), restartPid = num(r.restartPid);
  parts.push(`<p><strong>Kill PID:</strong> ${killPid !== null ? esc(String(killPid)) : esc(MISSING)} · <strong>Restart PID:</strong> ${restartPid !== null ? esc(String(restartPid)) : esc(MISSING)}</p>`);
  const list = (v: unknown, label: string): string => {
    const arr = asList(v).map(String).filter((s) => s.length > 0);
    return arr.length
      ? `<p><strong>${esc(label)}</strong></p><ul>${arr.map((s) => `<li>${esc(s)}</li>`).join('')}</ul>`
      : '';
  };
  parts.push(list(r.completedBefore, 'Completed before restart') + list(r.completedAfter, 'Completed after restart'));
  const events = asList(r.events).filter(isRecord);
  if (events.length) {
    parts.push(`<ul class="timeline">${events.map((e) => `<li><time>${escText(e.at) || esc(MISSING)}</time> ${escText(e.event) || esc(MISSING)} <span class="dim">(${escText(e.stage) || esc(MISSING)}, pid ${num(e.pid) !== null ? esc(String(e.pid)) : esc(MISSING)})</span></li>`).join('')}</ul>`);
  }
  const note = str(r.note);
  if (note) parts.push(`<p><strong>Note:</strong> ${esc(note)}</p>`);
  return parts.join('\n');
};

/* ---------- main ---------- */

const section = (id: string, title: string, bodyHtml: string): string =>
  `<details open id="${esc(id)}" class="section">
<summary><h2>${esc(title)}</h2></summary>
<div class="section-body">
${bodyHtml}
</div>
</details>`;

const CSS = `
:root{--paper:#f7f2e7;--ink:#131822;--green:#1d6b45;--amber:#a2670a;--red:#a02c22;--rule:#d8cfba;--dim:#6b675e;--panel:#1b2230}
*{box-sizing:border-box}
body{margin:0;background:var(--paper);color:var(--ink);font:16px/1.65 -apple-system,BlinkMacSystemFont,"Segoe UI",sans-serif}
.page{max-width:1180px;margin:0 auto;padding:48px 28px 72px}
h1,h2,h3{font-family:"Iowan Old Style",Georgia,"Times New Roman",serif;font-weight:700;line-height:1.12;margin:0 0 .35em}
h1{font-size:clamp(2.4rem,6vw,4.2rem)}
h2{font-size:1.5rem}
h3{font-size:1.1rem;margin-top:1.2em}
code{font-family:ui-monospace,SFMono-Regular,Menlo,Consolas,monospace;font-size:.9em}
a{color:var(--green)}
.kicker{font-size:.8rem;letter-spacing:.18em;text-transform:uppercase;color:var(--dim);margin-bottom:.4rem}
.preview-label{display:inline-block;border:1px solid var(--amber);color:var(--amber);padding:.25rem .7rem;font-size:.8rem;font-weight:600;border-radius:999px;margin-bottom:1rem}
.verdict{margin:.55rem 0 .15rem;font:700 clamp(1.25rem,3.2vw,1.75rem)/1.18 "Iowan Old Style",Georgia,serif;color:var(--green)}
.verdict-note{color:var(--dim);max-width:65ch;margin:.5rem 0 1rem}
.meta{display:grid;grid-template-columns:repeat(2,1fr);gap:.4rem 2rem;margin:1.4rem 0;padding:1rem 1.2rem;border:1px solid var(--rule);background:#fffdf7}
.meta div{display:flex;gap:.6rem;flex-wrap:wrap;min-width:0}
.meta span, code, a{overflow-wrap:anywhere}
.measures,.suite-strip{display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:0;margin:1.2rem 0;border:1px solid var(--rule)}
.suite-strip{grid-template-columns:repeat(4,minmax(0,1fr));background:#fffdf7}
.measures div,.suite-strip div{padding:.65rem .85rem;border:1px solid var(--rule)}
.measures dt,.suite-strip dt{font-size:.82rem;color:var(--dim);font-weight:650}
.measures dd,.suite-strip dd{margin:.18rem 0 0;font:700 1rem/1.35 ui-monospace,SFMono-Regular,Menlo,monospace}
.meta strong{min-width:9ch;color:var(--dim);font-weight:600}
.chips{display:flex;flex-wrap:wrap;gap:.5rem;margin:1.2rem 0}
.chip{display:inline-block;padding:.2rem .75rem;border-radius:999px;font-size:.82rem;font-weight:600;border:1.5px solid transparent}
.chip.good{background:var(--green);color:#fff}
.chip.warn{background:var(--amber);color:#fff}
.chip.bad{background:var(--red);color:#fff}
.chip.flat{background:transparent;color:var(--dim);border-color:var(--dim)}
.dim{color:var(--dim)}
.missing{color:var(--dim)}
.section{border:0;border-top:1px solid var(--rule);margin:1.6rem 0 0}
.section>summary{cursor:pointer;list-style:none;padding-top:.8rem}
.section>summary:focus-visible,a:focus-visible{outline:2px solid var(--green);outline-offset:4px}
.section>summary::-webkit-details-marker{display:none}
.section>summary h2{display:inline-block}
.section>summary h2::after{content:" +";color:var(--dim)}
.section[open]>summary h2::after{content:" –"}
.section-body{padding:.4rem 0 1.2rem}
.scrollwrap{overflow-x:auto;-webkit-overflow-scrolling:touch}
table{border-collapse:collapse;width:100%;min-width:640px;font-size:.92rem}
caption{text-align:left;font-style:italic;color:var(--dim);padding:.4rem 0}
th,td{padding:.45rem .7rem;border-bottom:1px solid var(--rule);text-align:left;vertical-align:top}
thead th{border-bottom:2px solid var(--ink);font-family:"Iowan Old Style",Georgia,serif}
tbody th{font-weight:600;white-space:nowrap}
.compare{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:1rem}
.compare h3{margin-top:0;font-size:.95rem;font-family:inherit;letter-spacing:.06em;text-transform:uppercase;color:var(--dim)}
.compare pre{margin:0;background:var(--panel);color:#f2eddc;padding:1rem 1.2rem;overflow-x:auto;border-radius:6px}
.compare code{font-size:.85rem;line-height:1.6;color:#f2eddc}
.timeline{list-style:none;padding-left:0;margin:0}
.timeline li{padding:.45rem 0;border-bottom:1px dashed var(--rule)}
.timeline time{font-family:ui-monospace,Menlo,monospace;font-size:.85rem;color:var(--dim);margin-right:.7rem}
.phase-count{font-weight:600}
@media (max-width:720px){
  .page{padding:28px 16px 48px}
  .meta{grid-template-columns:1fr}
  .compare{grid-template-columns:1fr}
  .measures,.suite-strip{grid-template-columns:repeat(2,minmax(0,1fr))}
  table{min-width:560px}
}
@media print{
  body{background:#fff}
  .page{max-width:none;padding:0}
  .section{border-top:1px solid #999}
  .chip{border:1px solid currentColor;background:none !important;color:var(--ink)}
  .compare pre{background:#f0f0f0;color:#000}
  .compare code{color:#000}
  details:not([open]) .section-body{display:block}
  .scrollwrap{overflow:visible}
}
`;

function renderCandidateBody(input: MorningReportInput, prefix = '') {
  const cp = isRecord(input.checkpoint) ? input.checkpoint : null;

  // Header facts (all read defensively; missing -> Not recorded).
  const stage = cp ? str(cp.stage) : null;
  const outcome = cp ? str(cp.outcome) : null;
  const stageLabel = stage ?? MISSING;

  const metaRow = (label: string, v: unknown): string =>
    `<div><strong>${esc(label)}</strong><span>${typeof v === 'string' && v ? esc(v) : esc(MISSING)}</span></div>`;

  const startedAt = cp ? str(cp.startedAt) : null;
  const updatedAt = cp ? str(cp.updatedAt) : null;

  /* key indicators */
  const baselineGate = cp && isRecord(cp.baseline) ? cp.baseline.gate : null;
  const qGate = cp && isRecord(cp.qualityGate) ? cp.qualityGate.gate : null;
  const survivor = cp ? cp.survivor : null;
  const challenger = cp && isRecord(cp.challenger) ? cp.challenger.mutation : null;
  const indicators = [
    gateChip(baselineGate, 'Baseline gate'),
    verdictChip(isRecord(survivor) ? survivor.verdict : null, 'Survivor mutation'),
    verdictChip(isRecord(challenger) ? challenger.verdict : null, 'Challenger mutation'),
    gateChip(qGate, 'Quality gate'),
  ].join('\n');

  /* timeline */
  let timelineHtml = '';
  if (cp) {
    const events = asList(cp.events).filter(isRecord).slice().sort((a, b) => (Date.parse(str(a.at) ?? '') || 0) - (Date.parse(str(b.at) ?? '') || 0));
    timelineHtml = events.length
      ? `<ul class="timeline">${events.map((e) => {
          const at = str(e.at);
          const dt = at && !Number.isNaN(Date.parse(at)) ? ` datetime="${esc(at)}"` : '';
          return `<li><time${dt}>${at ? esc(at.replace('T', ' ')) : esc(MISSING)}</time>${escText(e.stage) || esc(MISSING)} · ${escText(e.event) || esc(MISSING)}${num(e.attempt) !== null ? ` <span class="dim">(attempt ${esc(String(e.attempt))})</span>` : ''}</li>`;
        }).join('')}</ul>`
      : notRecorded('Run timeline');
  } else {
    timelineHtml = notRecorded('Run timeline');
  }

  /* findings */
  let findingsHtml = '';
  const localFinding = isRecord(cp?.localFinding) && cp.localFinding.engine === 'SonarJS ESLint' ? cp.localFinding : null;
  if (localFinding) {
    findingsHtml = `<p><strong>${escText(localFinding.ruleId)}</strong> at
      <code>${escText(localFinding.path)}:${fmtNum(localFinding.line)}</code>.
      SonarJS ESLint ${escText(localFinding.version)} screened the pinned source locally.
      ${num(localFinding.complexityThreshold) !== null ? 'Local cyclomatic complexity threshold: ' + fmtNum(localFinding.complexityThreshold) + '.' : ''}</p>
      ${isRecord(cp?.localOracle) ? '<p>Independent Intl transition oracle evidence:</p><pre>' + esc(JSON.stringify(cp.localOracle, null, 2)) + '</pre>' : ''}`;
  } else if (cp && isRecord(cp.baseline)) {
    const b = cp.baseline;
    const issues = asList(b.issues).filter(isRecord);
    const issueRows = issues.map((i) => `<tr>
  <th scope="row"><code>${escText(i.key) || esc(MISSING)}</code></th>
  <td>${escText(i.rule) || esc(MISSING)}</td>
  <td>${escText(i.severity) || esc(MISSING)}</td>
  <td>${escText(i.status) || esc(MISSING)}</td>
  <td><code>${escText(i.path) || esc(MISSING)}</code>${num(i.line) !== null ? `:${esc(String(i.line))}` : ''}</td>
  <td>${escText(i.message) || esc(MISSING)}</td>
</tr>`).join('\n');
    findingsHtml += issues.length
      ? `<div class="scrollwrap"><table>
  <caption>Baseline issues</caption>
  <thead><tr><th scope="col">Issue key</th><th scope="col">Rule</th><th scope="col">Severity</th><th scope="col">Status</th><th scope="col">Location</th><th scope="col">Message</th></tr></thead>
  <tbody>${issueRows}</tbody>
</table></div>`
      : notRecorded('Baseline issues');
    const measures = isRecord(b.measures) ? b.measures : {};
    const fields = [
      ['Coverage', 'coverage'], ['New coverage', 'new_coverage'],
      ['Duplicated lines density', 'duplicated_lines_density'],
      ['New duplicated lines density', 'new_duplicated_lines_density'],
      ['Violations', 'violations'], ['New violations', 'new_violations'],
    ];
    findingsHtml += `<dl class="measures">${fields.map(([label, key]) =>
      `<div><dt>${esc(label)}</dt><dd>${escText(measures[key]) || esc(MISSING)}</dd></div>`).join('')}</dl>`;
    findingsHtml += `<p><strong>Analysis ID</strong> ${shaCell(b.analysisId)} · <strong>Revision</strong> ${shaCell(b.sha)}</p>`;
    findingsHtml += gateSection(b.gate, 'Baseline gate');
  } else {
    findingsHtml = notRecorded('Pinned SonarQube baseline');
  }

  const refactor = isRecord(cp?.refactor) ? cp.refactor : null;
  const refactorEvidence = isRecord(refactor?.evidence) ? refactor.evidence : null;
  const publication = isRecord(cp?.publication) ? cp.publication : isRecord(cp?.candidate) ? cp.candidate : null;
  const github = isRecord(cp?.githubVerification) ? cp.githubVerification : null;
  const check = isRecord(github?.checkRun) ? github.checkRun : null;
  const quality = isRecord(cp?.qualityGate) ? cp.qualityGate : isRecord(github?.sonar) ? github.sonar : null;
  const pinnedGate = isRecord(quality?.gate) ? quality.gate : null;
  const verifier = isRecord(cp?.verifier) ? cp.verifier : null;
  const refactorVerifier = isRecord(cp?.refactorVerifier) ? cp.refactorVerifier : null;
  const resultPhases = isRecord(challenger) && isRecord(challenger.phaseResults) ? challenger.phaseResults : null;
  const phaseHasStatus = (phase: string, status: string) => {
    const suites = asList(resultPhases?.[phase]);
    return suites.length > 0 && suites.every(suite => isRecord(suite) && suite.status === status);
  };
  const acceptsTests = isRecord(survivor) && survivor.verdict === 'survived' &&
    isRecord(challenger) && challenger.verdict === 'killed' &&
    phaseHasStatus('challenged', 'assertion-failure') && phaseHasStatus('restored', 'passed') &&
    (input.preview === true || (verifier?.decision === 'accept-tests' &&
      isRecord(cp?.heldOut) && cp.heldOut.verdict === 'killed' &&
      isRecord(cp?.replay) && cp.replay.verdict === 'killed'));
  const publicationSha = str(publication?.sha);
  const publicationPr = num(publication?.pullRequest);
  const acceptsRefactor = acceptsTests && refactorEvidence?.passed === true &&
    refactorVerifier?.decision === 'accept-refactor' && pinnedGate?.status === 'OK' &&
    check?.status === 'completed' && check?.conclusion === 'success' &&
    publicationSha !== null && /^[0-9a-f]{40}$/.test(publicationSha) &&
    publicationSha === quality?.sha && publicationSha === check.headSha && publicationSha === github?.sha &&
    publicationPr !== null && Number.isSafeInteger(publicationPr) && publicationPr > 0 &&
    publicationPr === github?.pullRequest && String(publicationPr) === quality?.pullRequest &&
    str(quality?.analysisId)?.trim() && str(quality?.taskId)?.trim() &&
    safePrUrl(publication?.prUrl)?.endsWith(`/pull/${publicationPr}`);
  const unsupportedOutcome = (outcome === 'verified-refactor' && !acceptsRefactor) ||
    (outcome === 'tests-improved' && !acceptsTests);
  const localAcceptedPendingCloud = outcome === 'deferred' && acceptsTests;
  const verdictLabel = unsupportedOutcome ? 'Acceptance unverified' :
    localAcceptedPendingCloud ? 'Local tests accepted (Cloud pending)' :
      outcome && Object.hasOwn(STAGE_LABEL, outcome) ? STAGE_LABEL[outcome] : 'Outcome not recorded';
  const reason = escText(cp?.reason);
  const cases = [
    ...asList(cp?.challengerAttempts).filter(isRecord).map(attempt => ({ attempt, role: 'Challenger' })),
    ...asList(cp?.refactorAttempts).filter(isRecord).map(attempt => ({ attempt, role: 'Refactor' })),
  ];
  const rejected = cases.flatMap(({ attempt, role }) => {
    const worker = isRecord(attempt.worker) ? attempt.worker : null;
    const mut = isRecord(attempt.mutation) ? attempt.mutation : null;
    const evidence = isRecord(attempt.evidence) ? attempt.evidence : null;
    const why = str(attempt.reason) ?? str(mut?.reason) ?? str(worker?.reason);
    const failed = worker && ['failed', 'timed_out', 'cancelled'].includes(str(worker.status) ?? '') ||
      mut?.verdict === 'blocked' || evidence?.passed === false;
    if (!why && !failed) return [];
    const details = [
      str(worker?.policyReason) ?? str(attempt.policyReason) ? `policy: ${esc((str(worker?.policyReason) ?? str(attempt.policyReason))!.slice(0, 120))}` : '',
      str(worker?.errorCategory) ? `category: ${esc(str(worker?.errorCategory)!.slice(0, 120))}` : '',
      str(worker?.effectiveModel) ? `model: ${esc(str(worker?.effectiveModel)!.slice(0, 120))}` : '',
    ].filter(Boolean);
    const meta = details.length ? ` <span class="dim">(${details.join(' · ')})</span>` : '';
    return [`<li><strong>${esc(role)} attempt ${fmtNum(attempt.attempt)}</strong> ${why ? esc(why.slice(0, 2000)) : 'Failed verification.'}${meta}</li>`];
  });
  const attemptsHtml = `${reason ? `<p>${reason}</p>` : ''}${rejected.length ? `<ul>${rejected.join('')}</ul>` : notRecorded('Rejected attempts')}`;
  const refactorHtml = refactorEvidence
    ? `<p>${chip(refactorEvidence.passed === true ? 'Independent tests passed' : 'Independent tests did not pass', refactorEvidence.passed === true ? 'good' : 'bad')}</p>
      ${suiteTable(refactorEvidence.results, 'Refactor verification')}
      <p><strong>Patch digest</strong> ${shaCell(refactor?.patchSha256)}</p>`
    : notRecorded('Independent refactor verification');
  const qualityHtml = `${quality ? `<p><strong>Task</strong> ${shaCell(quality.taskId)} · <strong>Analysis</strong> ${shaCell(quality.analysisId)} · <strong>Revision</strong> ${shaCell(quality.sha)}</p>${gateSection(pinnedGate, 'Candidate gate')}` : notRecorded('Pinned candidate gate')}
    ${check ? `<p><strong>GitHub check</strong> ${escText(check.name) || esc(MISSING)} · ${escText(check.status) || esc(MISSING)} · ${escText(check.conclusion) || esc(MISSING)} · ID ${fmtNum(check.id)}</p>` : notRecorded('GitHub check')}
    ${publication ? `<p><strong>Draft PR</strong> ${prLink(safePrUrl(publication.prUrl) ?? publication.pullRequest)} · <strong>Revision</strong> ${shaCell(publication.sha)}</p>` : notRecorded('Draft PR')}`;
  const subtitle = unsupportedOutcome ? 'The recorded outcome lacks complete acceptance evidence.' : reason;
  const testsHtml = isRecord(challenger)
    ? mutationEvidence(challenger, 'Challenger tests')
    : mutationEvidence(survivor, 'Unchanged tests');
  const suiteSummary = (phase: string, title: string) => {
    const suites = asList(resultPhases?.[phase]).filter(isRecord);
    if (!suites.length) return '';
    const counts = suites.map(suite => `${fmtNum(suite.totalTests)} tests · ${fmtNum(suite.failedTests)} failed`);
    return `<div><dt>${esc(title)}</dt><dd>${counts.every(count => count === counts[0]) ? `${counts[0]} per suite` : `${fmtNum(suites.length)} suite results below`}</dd></div>`;
  };
  const suiteStrip = [suiteSummary('baseline', 'Unchanged baseline'), suiteSummary('mutant', 'Unchanged tests on mutant'), suiteSummary('challenged', 'Challenger on mutant'), suiteSummary('restored', 'Original code restored')].join('');
  const matrixHtml = matrixDisclosure(cp, resultPhases ?? (isRecord(survivor) && isRecord(survivor.phaseResults) ? survivor.phaseResults : null));
  const mark = input.preview === true
    ? '<span class="preview-label">Local preflight preview · Not an overnight run</span>' : '';

  const body = `<header>
  ${prefix ? '' : '<p class="kicker"><strong>FalseGreen</strong> / Morning report</p>'}
  ${mark}
  ${prefix ? '' : '<h1>What did your passing tests miss?</h1>'}
  <p class="verdict">${esc(verdictLabel)}</p>
  ${subtitle ? `<p class="verdict-note">${subtitle}</p>` : ''}
  ${suiteStrip ? `<dl class="suite-strip">${suiteStrip}</dl>` : ''}
  ${matrixHtml}
  <div class="chips">${indicators}</div>
  <div class="meta">
    ${metaRow('Run', cp?.runId)}
    ${metaRow('Candidate', cp?.candidateId)}
    ${metaRow('Revision', cp?.revision)}
    ${metaRow('Stage', stageLabel)}
    <div><strong>Started</strong>${fmtDate(startedAt)}</div>
    <div><strong>Updated</strong>${fmtDate(updatedAt)}</div>
    <div><strong>Elapsed</strong>${elapsedBetween(startedAt, updatedAt)}</div>
  </div>
</header>
${section(prefix + 'finding', localFinding ? 'Local SonarJS finding' : 'SonarQube finding', findingsHtml)}
${section(prefix + 'mutation', 'What the passing tests missed', targetSection(input.target))}
${section(prefix + 'tests', 'Before and after the challenger', testsHtml + (isRecord(cp?.heldOut) ? `<h3>Held-out assertion</h3>${mutationEvidence(cp.heldOut, 'Held-out assertion')}` : notRecorded('Independent held-out assertion')) + (isRecord(cp?.replay) ? `<h3>Independent challenger replay</h3>${mutationEvidence(cp.replay, 'Independent challenger replay')}` : ''))}
${section(prefix + 'refactor', 'Refactor verification', refactorHtml)}
${section(prefix + 'quality', 'Quality gate and pull request', qualityHtml)}
${section(prefix + 'rejected', 'Deferred and rejected changes', attemptsHtml)}
${section(prefix + 'timeline', 'Execution timeline', timelineHtml)}
${section(prefix + 'recovery', 'Crash recovery', recoverySection(input.recovery ?? cp?.recovery))}
${section(prefix + 'resources', 'Run costs and resource usage', resourceSection(cp ?? {}))}
`;
  return { body, verdictLabel, unsupportedOutcome };
}

function reportDocument(title: string, style: string, body: string): string {
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'">
<title>${esc(title)}</title>
<style>${CSS}${style}</style>
</head>
<body>
<main class="page">
${body}
</main>
</body>
</html>`;
}


export function renderMorningReport(input: MorningReportInput): string {
  return reportDocument('FalseGreen Morning Report', '', renderCandidateBody(input).body);
}

export function renderCampaignReport(
  state: CampaignState,
  readChild: (entry: CampaignEntry) => Checkpoint | undefined,
  resolveTarget?: (candidate: CampaignCandidate) => unknown,
): string {
  const counts = new Map<string, number>();
  const allReceipts: Array<{ role: string; receipt: Rec }> = [];
  const candidates = state.entries.map((entry, index) => {
    const checkpoint = readChild(entry);
    if (isRecord(checkpoint)) allReceipts.push(...collectReceipts(checkpoint));
    const { candidate, status } = entry;
    const detail = checkpoint && renderCandidateBody({
      checkpoint, target: resolveTarget?.(candidate),
    }, `candidate-${index + 1}-`);
    const label = status === 'done' ? (detail?.verdictLabel ?? MISSING) : status;
    counts.set(label, (counts.get(label) ?? 0) + 1);
    return `<details class="campaign-candidate">
      <summary><strong>${esc(candidate.candidateId)}</strong> <span>${esc(candidate.targetId)}</span>
      <span class="campaign-status">${esc(label)}</span></summary>
      <div class="campaign-body">
        <p>${entry.attempts} launches · <code>${esc(candidate.revision)}</code>${entry.reason ? ' · ' + esc(entry.reason) : ''}</p>
        ${detail?.body ?? notRecorded('Candidate checkpoint')}
      </div>
    </details>`;
  }).join('\n');
  const uniqueCampaignReceipts = uniqueReceipts(allReceipts);
  const campaignSum = (k: string): number | null => {
    let total = 0, found = 0;
    for (const { receipt } of uniqueCampaignReceipts) {
      const n = num(receipt[k]);
      if (n !== null) { total += n; found++; }
    }
    return found > 0 ? total : null;
  };
  const inTok = campaignSum('inputTokens');
  const outTok = campaignSum('outputTokens');
  const estMicros = campaignSum('estimatedUsdMicros');
  const estUsd = estMicros === null ? MISSING : `$${(estMicros / 1_000_000).toFixed(estMicros > 0 && estMicros < 10_000 ? 6 : 2)}`;
  const usageRollup = uniqueCampaignReceipts.length
    ? `<p class="verdict-note"><strong>Campaign receipts (${uniqueCampaignReceipts.length}):</strong> Input tokens ${esc(inTok === null ? MISSING : String(inTok))} · Output tokens ${esc(outTok === null ? MISSING : String(outTok))} · Est. provider cost ${esc(estUsd)} <span class="dim">(local notional estimate ≠ billed $0 free-tier spend)</span></p>`
    : '';
  const totals = [...counts].map(([label, count]) =>
    `<div><dt>${esc(label)}</dt><dd>${count}</dd></div>`).join('');
  const timeline = state.events.map(event =>
    `<li>${fmtDate(event.at)} <span>${escText(event.event)}${event.candidateId ? ' · ' + escText(event.candidateId) : ''}</span>
    <span class="dim">PID ${fmtNum(event.pid)}</span></li>`).join('');
  return reportDocument('FalseGreen Campaign Morning Report', `
    .campaign-candidate{border:1px solid var(--rule);margin:.65rem 0;background:#fffdf7}
    .campaign-candidate>summary{padding:.8rem 1rem;cursor:pointer;overflow-wrap:anywhere}
    .campaign-candidate>summary span{color:var(--dim);margin-inline-start:.5rem}
    .campaign-candidate>summary .campaign-status{font-weight:600;color:var(--ink)}
    .campaign-body{padding:0 1rem 1rem}
    .campaign-body>p code{overflow-wrap:anywhere}
    .campaign-totals{display:flex;flex-wrap:wrap;gap:.6rem;margin:1.5rem 0}
    .campaign-totals div{border:1px solid var(--rule);padding:.45rem .9rem;min-width:8rem}
    .campaign-totals dt{text-transform:capitalize;color:var(--dim)}
    .campaign-totals dd{margin:0;font:600 2rem Georgia,serif}
    @media(max-width:520px){.campaign-candidate>summary .campaign-status{display:block;margin-inline-start:0}}
  `, `
    <header>
      <p class="kicker"><strong>FalseGreen</strong> / Campaign morning report</p>
      <h1>What did your passing tests miss?</h1>
      <p class="verdict-note">${state.entries.length} planned candidates · ${elapsedBetween(state.startedAt, state.updatedAt)} wall-clock span</p>
      <p>${fmtDate(state.startedAt)} to ${fmtDate(state.updatedAt)}</p>
      <dl class="campaign-totals">${totals}</dl>
      ${usageRollup}
    </header>
    <section aria-labelledby="candidates"><h2 id="candidates">Candidate evidence</h2>${candidates}</section>
    <details class="section"><summary><h2>Campaign activity</h2></summary>
      <div class="section-body"><ul class="timeline">${timeline}</ul></div>
    </details>
  `);
}
