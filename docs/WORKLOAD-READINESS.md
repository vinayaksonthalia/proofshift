# Workload Readiness, Exhaustion Ledger & Budget Analysis

Audit snapshot taken **2026-12-22 ~12:48 IST** (read-only over `runs/`, pinned `date-fns` `a9739fb3e5384a810e90d7376446f6d84ecc5029`).
No live campaign files were modified and no secrets, prompts, or credentials are recorded here.

## 1. Cross-Run Exhaustion Ledger

Counting `challengerAttempts.length` across every `checkpoint.json` under `runs/`:

| Scope | Count | Notes |
| --- | ---: | --- |
| Total unique `candidateId`s with checkpoints | 100 | Across `date-fns`, `ms`, `date-and-time`, and checkpoint smoke probes |
| **Exhausted (`>= 3` total attempts across ALL runs)** | **67** | **65 `date-fns`** + **2 `ms`** (`drop-yr`: 3, `drop-yrs`: 4) — strictly excluded from retry |
| Partial (`1–2` total attempts) | 3 | `compact-positive-offset` (1, `accept-tests`), `drop-millisecond` (2, `accept-tests`), `dateline-gap-fallback` (1, deferred) |
| Zero challenger attempts | 30 | Includes 19 checkpoint smoke probes, 7 `date-fns`, 3 `date-and-time`, 1 `ms` (`drop-mins`) |

### `date-fns` historical campaign comparison

- `runs/datefns-overnight-aggregate` (finished, 68 entries, 3 total challenger attempts):
  - Reasons: 53 `provider_rate_limited`, 10 `agent_failed`, 3 `Mutation did not pass the unchanged suite.`, 1 `insufficient_evidence`, 1 `Local challenger attempts exhausted.` (`parseiso-279-fe074259d6`, 3 attempts on `openai/gpt-oss-120b`).
- `runs/datefns-followup-aggregate` (live at snapshot: 64/73 done, 1 running `intervaltoduration-61-cecc2d16aa`, 8 pending):
  - Overlap with `overnight-aggregate`: **62** candidates; **11** new candidates (`addbusinessdays-74-e90c798f52`, `parseiso-279-51d264b7a4`, 2 `intervaltoduration-*`, 5 `set-*`, 2 `parse-*`); **6** overnight-only excluded (`addbusinessdays-74-21764e619d`, `formatdistance-128-299e27690e`, `parseiso-279-fe074259d6`, `parseiso-310-75b4e0258d`, `parseiso-314-722c51df5c`, `parseiso-276-25b254ac66`).
  - Completed attempts at snapshot: **192** on `qwen/qwen3.8-27b` (`172` `worker_failed` exit 1, `17` `assertion_policy_rejected` exit 0, `3` `succeeded` exit 0 — all 3 produced `mutation.verdict: "blocked"`).
- Earlier pilot IDs explicitly named in handoff (keep excluded as prior-run exclusions even though `challengerAttempts.length === 0`):
  - `parseiso-319-5f6cb2cdad`: `runs/datefns-offset-pilot` (`insufficient_evidence`, 0 challenger attempts)
  - `parseiso-276-25b254ac66`: `runs/datefns-overnight-aggregate` (`provider_rate_limited`, 0 challenger attempts)
- Exhaustion ledger enforcement: `src/datefns-audit.ts` now supports `--exclude-ledger <json>` via `loadExhaustionLedger()`, rejecting symlinks, files > 200 KB, invalid schemas, and non-matching IDs.

## 2. Screening Funnel & Matrix Accuracy Verification

### Screening funnel (8 directories)

| Directory | Pack | Planned | Probed | Witnesses |
| --- | --- | ---: | ---: | ---: |
| `datefns-overnight` | `base` | 166 | 163 | 16 |
| `datefns-overnight-variants` | `variants` | 179 | 179 | 53 |
| `datefns-overnight-variants-independent` | `variants` | 18 | 18 | 18 |
| `datefns-overnight-month-days` | `month-days` | 22 | 22 | 22 |
| `datefns-overnight-extended-qualified` | `extended` | 2 | 2 | 2 |
| `datefns-overnight-independent-holdouts` | `base` | 2 | 2 | 2 |
| `datefns-followup-calendar` | `calendar` | 59 | 59 | 7 |
| `datefns-followup-tokens` | `tokens` | 61 | 61 | 2 |
| **Total rows (unique IDs)** | — | **509 (489)** | **506** | **122 (102)** |

- **3 unprobed** in `datefns-overnight`: `parseiso-310-75b4e0258d`, `parseiso-314-722c51df5c`, `parseiso-319-5f6cb2cdad`.
- **73 eligible** after exclusions/deduplication in `datefns-followup-aggregate`.
- **`prior-evidence.json`**: **127 files** = `datefns-baseline.json` (1) + **63** candidate directories (`datefns-matrix.json` × 63 + `datefns-native.json` × 63).

### Timezone & browser accuracy

- **378 Node `TZ` settings** are configured official environment labels from `pkgs/dev/src/test/tz.ts`; fixed POSIX UTC names may be ignored by the host OS.
- **66 distinct quarterly offset profiles** over 4 instants in 2024 (`Jan 15`, `Apr 15`, `Jul 15`, `Oct 15` 12:00 UTC).
- **60/66 Chromium-selectable profiles** verified in `datefns-chromium-profiles-baseline.json` (`passed: 60`, `3168` tests registered per profile).
- **6 unsupported fixed fractional-offset profiles** (no representative, explicitly recorded in `unsupportedBrowserProfiles`): `UTC-04:30`, `UTC-03:30`, `UTC+08:30`, `UTC+10:30`, `UTC+11:30`, `UTC+12:45`.
- WebKit failed upstream `isSameQuarter` context and Firefox timed out — no cross-browser claim is made.
- `src/datefns-matrix.ts` error reasons now say `"configured official timezone setting"` / `"configured official timezone matrix"` rather than overclaiming `"every official timezone"`.
- Note: `src/datefns-matrix.ts` only runs the *challenged* mutation matrix across all 378 Node TZ settings when `target.mutation.before` matches `/offset|\.get(?:UTC)?(?:FullYear|Month|Date|Day|Hours|Minutes|Seconds|Milliseconds)\(/i`; otherwise UTC challenged + 378 pristine + Chromium pristine/challenged run.

### Local verifier acceptance vs SonarQube Cloud

- `src/local-investigation.ts:162-164` calls `defer('Independent agent accepted local test evidence; Cloud acceptance is pending.')`, setting `outcome: 'deferred'`.
- `src/report.ts:576-577,682-684` maps `outcome: 'deferred'` to **`Deferred with evidence`** and does **not** falsely count it as `tests-improved` (Cloud-verified). However, `renderCampaignReport` folds local-accepted-pending-Cloud into the same `Deferred with evidence` total without a separate sub-count (documented as a known reporting refinement outside this worktree's file ownership).

### Prompt leakage check

- `buildDateChallengerPrompt` in `src/workflow-date.ts` never receives or includes `witness` or `heldOut` assertions.
- `candidate.heldOut` is passed only to post-generation policy filtering (`calendarTest.heldOut` in `src/calendar-proposal.ts`).

## 3. Fresh Unscreened Candidate Pool (Pinned `date-fns`)

Scanning all 838 unscreened non-locale TS files in `pkgs/core/src` plus `pkgs/tz/src` and `pkgs/utc/src` with the pinned ESLint/SonarJS toolchain (`@typescript-eslint/parser`, `eslint-plugin-sonarjs`) found **16 unscreened files with real SonarJS cognitive-complexity findings** yielding **286 unique mutation anchors** (zero overlap with the 65 exhausted `date-fns` IDs):

| File | SonarJS CC | Lines | Binary/Logical | Semantic Extra | Total Anchors |
| --- | ---: | ---: | ---: | ---: | ---: |
| `pkgs/tz/src/date/mini.js` (`TZDateMini`) | **32, 12, 4** | 530 | 69 | 61 | **130** |
| `pkgs/tz/src/tzScan/index.ts` | **21** | 100 | 10 | 0 | **10** |
| `pkgs/tz/src/tzOffset/index.ts` | **6** | 62 | 8 | 2 | **10** |
| `pkgs/utc/src/date/mini.js` (`UTCDateMini`) | **6** | 30 | 3 | 4 | **7** |
| `pkgs/core/src/parse/_lib/parsers/Hour0To11Parser.ts` | 3 | 44 | 7 | 9 | **16** |
| `pkgs/core/src/milliseconds/index.ts` | 7 | 57 | 11 | 3 | **14** |
| `pkgs/core/src/setDefaultOptions/index.ts` | 10 | 78 | 1 | 0 | **1** |
| `pkgs/core/src/constructFrom/index.ts` | 4 | 61 | 4 | 0 | **4** |
| `pkgs/core/src/interval/index.ts` | 4 | 79 | 2 | 0 | **2** |
| `pkgs/core/src/lightFormat/index.ts` | 4 | 139 | 4 | 0 | **4** |
| `pkgs/core/src/addBusinessDays/index.tp.ts` | **17** | 53 | 10 | 9 | **19** |
| `pkgs/core/src/tp/differenceInMonths/index.ts` | 6 | 40 | 18 | 12 | **30** |
| `pkgs/core/src/tp/differenceInBusinessDays/index.ts` | 5 | 26 | 5 | 7 | **12** |
| `pkgs/core/src/tp/eachDayOfInterval/index.ts` | 8 | 27 | 3 | 6 | **9** |
| `pkgs/core/src/tp/eachHourOfInterval/index.ts` | 8 | 36 | 3 | 6 | **9** |
| `pkgs/core/src/tp/eachMinuteOfInterval/index.ts` | 8 | 34 | 3 | 6 | **9** |
| **Total** | — | — | **161** | **125** | **286** |

Top priority for a fresh campaign: **`@date-fns/tz` (`tzScan`, `tzOffset`, `TZDateMini`)** — `tzScan` (CC=21) and `TZDateMini` (CC=32) even exceed SonarJS's default threshold of 15 and directly target real DST transitions, international dateline jumps, and historical second-precision UTC offsets. Note: `pkgs/tz/src/tzOffset/index.ts` line 55 (`hours * 60 + minutes > 0`) is a concrete edge case for negative sub-hour offsets (`-00:30`).

## 4. Observed Token Usage & $0 Free-Tier Budget Math

### Observed in `runs/datefns-followup-aggregate` (20 calls returning token counts)

- **3 `succeeded`**: `6538`, `6266`, `6266` input tokens (avg **6,357** in, **78** out)
- **17 `assertion_policy_rejected`**: `6252–6588` input tokens (avg **6,514** in, **146** out)
- **Combined average**: **6,490 input + 136 output ≈ 6,626 total tokens/call**
- Note: `estimatedUsdMicros: 5328–5450` in Tirion receipts is Tirion's notional pricing estimate — actual spend on Groq free tier is **$0**.

### Prompt decomposition & reduction (`src/workflow-date.ts`)

Measured directly against pinned `date-fns` `a9739fb3e5384a810e90d7376446f6d84ecc5029` across 11 helpers (`chars / 3.8` approx tokens):

| Helper | Before chars (~tok) | After chars (~tok) | Reduction |
| --- | ---: | ---: | ---: |
| `parseISO` | 9,033 (~2,377) | 4,507 (~1,186) | -50.1% |
| `parse` | 8,384 (~2,206) | 6,021 (~1,584) | -28.2% |
| `format` | 7,942 (~2,090) | 5,199 (~1,368) | -34.5% |
| `formatDistance` | 9,299 (~2,447) | 5,628 (~1,481) | -39.5% |
| `formatDistanceStrict` | 8,719 (~2,294) | 4,859 (~1,279) | -44.3% |
| `intlFormatDistance` | 8,372 (~2,203) | 5,062 (~1,332) | -39.5% |
| `set` | 8,030 (~2,113) | 5,093 (~1,340) | -36.6% |
| `intervalToDuration` | 7,784 (~2,048) | 4,535 (~1,193) | -41.7% |
| `addBusinessDays` | 8,783 (~2,311) | 4,155 (~1,093) | -52.7% |
| `addMonths` | 10,063 (~2,648) | 4,671 (~1,229) | -53.6% |
| `differenceInMonths` | 7,532 (~1,982) | 4,298 (~1,131) | -42.9% |
| **Average** | **8,542 (~2,247)** | **4,912 (~1,292)** | **-42.5% (~955 tok saved)** |

- Previously `buildDateChallengerPrompt` sent `2,121 chars` of `README.md` marketing copy for non-private `date-fns` helpers; it now extracts each helper's actual JSDoc contract (before `@example`, promo stripped, capped at 1,400 chars), trims large sources/tests, and scopes instructions to allowed APIs.
- The remaining **~4,000 input tokens (~62% of every 6.5K request)** is Tirion `ask`-mode scaffolding/system overhead.
- Total request drop: **~6,626 → ~5,670 total tokens/call (~14.4% total reduction)** — plus better contract fidelity for `formatDistance` / `intlFormatDistance` / `parseISO`.

### Throughput & 6–8h campaign feasibility on $0 tiers

Using live Groq limits confirmed by `worker-diag` (`100 RPD`, `8,000 TPM`, `~200K TPD` per model):

| Scenario | Tokens / call | Calls / day / model | 3-model Groq total / day | Min wall time at 8K TPM (~1 req/min/model) |
| --- | ---: | ---: | ---: | ---: |
| Before tightening | ~6,626 | ~30 | ~90 calls (~30 candidates @ 3 attempts) | ~90 min (sequential) |
| After JSDoc tightening | ~5,670 | ~35 | ~105 calls (~35 candidates @ 3 attempts) | ~105 min (sequential) |

**Key takeaway for campaign planning:**
- **Groq free tier alone cannot sustain 6–8 hours of continuous worker LLM calls** — TPD caps daily Groq calls at ~90–115 across 3 models (`qwen/qwen3.8-27b`, `openai/gpt-oss-20b`, `openai/gpt-oss-120b`).
- A genuine 7–8 hour uninterrupted $0 campaign needs **one or both** of:
  1. **Local Ollama `gemma4:12b-mlx`** (`127.0.0.1:11434`, zero RPD/TPD cap, strictly excluding `:cloud` tags) verified for Tirion `ask`-mode quality/latency by `worker-diag`.
  2. **Substantive verification & screening work** inside the campaign (e.g., screening the new `@date-fns/tz` / `@date-fns/utc` / `pkgs/core` corpus + running 378 configured Node TZ + 60 Chromium quarterly offset profile verifications per accepted/survived candidate).
- Do not inflate runtime with sleeps or retry any of the 67 exhausted candidates.

## 5. Subsequent Verified Updates (Post-Snapshot)

### Fresh witnessed survivors ready for end-to-end validation

- **`milliseconds-44-8dded97106`** (`pkgs/core/src/milliseconds/index.ts:44`, `if (years)` → `if (years > 0)`): fixed IEEE-754 multiplication order (`totalDays * 24 * 60 * 60` then `* 1000` before `Math.trunc`) in `src/datefns-followup-probes.ts`; isolated `--screen-only` recheck flipped cleanly to **`status: "witnesses"`** (`probeKills: 3`, `nativeTotal: 3167`, `nativeFailed: 0`, witness `{ "years": -1 }` → `-31556951999`, holdout `{ "years": -2 }` → `-63113903999`).
- **`tzoffset-59-742098413a`** (`pkgs/tz/src/tzOffset/index.ts:59`, `hours * 60 + minutes + seconds` → `hours * 60 + minutes - seconds`): added 4 independent historical LMT seconds-precision assertions (`Asia/Shanghai` 1900, `Europe/Paris` 1900, `Asia/Tokyo` 1880, `Asia/Manila` 1890); isolated recheck flipped cleanly to **`status: "witnesses"`** with distinct holdout.
- **`tzoffset-58-6f24321b88`** (`hours * 60 + minutes > 0` → `>= 0`): honestly reported as `no-distinct-witness` (equivalent unless a zone has exact `GMT+00:00:SS` with non-zero seconds).
- **`pkgs/tz` full `tzOffset` + `tzScan` screen (15 candidates, `187,250 ms`):** 11 `native-killed`, 2 `native-error` (loop-progression `+1 → -1` timeout), 2 `no-distinct-witness` before LMT fix (`tzoffset-59` now witnessed).

### Empirical $0 routing benchmark (`worker-diag` #24, #42)

- **Groq free tier (`100 RPD`, `8,000 TPM` per model):**
  - `qwen/qwen3.8-27b`: `--reasoning-effort off` triggers `incomplete/recovery_exhausted` (`outTok: 1`); switching to `--reasoning-effort low` succeeds cleanly (`exitCode: 0`).
  - `openai/gpt-oss-20b`: `exitCode: 0`, `1.4s`, matched `effective_model`.
  - `openai/gpt-oss-120b`: `exitCode: 0`, `1.5s`, matched `effective_model`, valid 4-key JSON shape.
- **Local Ollama `gemma4:12b-mlx` (`127.0.0.1:11434`, `TIRION_OFFLINE=1`, strictly no `:cloud` tags):** warm Tirion `ask`-mode test (`4,334` inTok + `326` outTok, `12.3 tok/s`) timed out at `240s` (`exitCode: 143`) — keep for compact Omega investigator/verifier decisions, not as a drop-in Tirion ask worker.
- **OpenRouter `$0` `:free` probes:** `google/gemma-4-31b-it:free`, `google/gemma-4-26b-a4b-it:free`, `z-ai/glm-5.3:free`, and `prime-intellect/intellect-4:free` hit `429`/capacity throttling; `nvidia/nemotron-3.5-lightning:free` and `recursive/flint-v1.1:free` were unthrottled but hit `incomplete`/timeout under `--max-output-tokens 2048` and `--reasoning-effort low` (not added to allowlist).

### `datefns-followup-aggregate` snapshot & 6h+ campaign design

- At latest read-only check (#50): **66/73 done**, 1 running (`set-60-3578d12316`), 6 pending (`set-60-8294586bcc`, `set-61-4365d2fbca`, `set-62-5f1732e351`, `set-63-7fd6dc1fe2`, `parse-147-eca90cd027`, `parse-148-22035b0561`) — all excluded alongside the 67 exhausted + 7 prior IDs in `canary-exclude-ledger.json`.
- **Recommended 6h+ campaign pattern:** screen packs once via `--screen-only --run <dir>`, launch **one** combined run with multiple `--include-screen <dir>` flags + `--exclude-ledger <json>` + ordered free multi-fallback chain (`authorizedFallbackChain()`, stopping cleanly on `all_routes_unavailable`), and track honest single-run elapsed time with zero sleeps or history concatenation.

