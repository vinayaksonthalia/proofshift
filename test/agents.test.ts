import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test, type TestContext } from 'node:test';
import { runEngineer } from '../src/agents.ts';

const primary = { provider: 'groq' as const, model: 'openai/gpt-oss-120b', apiKey: 'fake-primary-sentinel' };
const fallback = { provider: 'openrouter' as const, model: 'google/gemma-4-31b-it:free', apiKey: 'fake-fallback-sentinel' };
const facts = { revision: 'a'.repeat(40), finding: { rule: 'S1541' }, experimentVerdict: 'survived', mutation: { before: 'a < b', after: 'a <= b' } };
const source = { source: 'src-distinct-source-context', contract: 'src-public-contract' };
const evidenceSections = { source, execution: { summary: 'execution-only-context' }, finding: { issue: 'finding-only-context' } };

type Request = { url: string; body: Record<string, unknown> };
type ResponsePlan = { text: string } | { status: number };
function fixture(context: TestContext, responses: ResponsePlan[]) {
  const runDir = mkdtempSync(join(tmpdir(), 'falsegreen-agents-test-'));
  context.after(() => rmSync(runDir, { recursive: true, force: true }));
  const requests: Request[] = [];
  const fetch: typeof globalThis.fetch = async (resource, init) => {
    const url = String(resource);
    const body = JSON.parse(String(init?.body));
    requests.push({ url, body });
    const plan = responses.shift();
    assert.ok(plan, 'unexpected provider request');
    if ('status' in plan) {
      return Response.json({ error: { message: 'private-response-sentinel', type: 'provider_error' } }, { status: plan.status });
    }
    const model = body.model;
    const usage = { prompt_tokens: 40, completion_tokens: 12, total_tokens: 52 };
    if (body.stream) {
      const chunk = (delta: unknown, finish_reason: string | null) =>
        'data: ' + JSON.stringify({ id: 'chatcmpl-fixture', object: 'chat.completion.chunk', model, choices: [{ index: 0, delta, finish_reason }], usage }) + '\n\n';
      return new Response(chunk({ role: 'assistant' }, null) + chunk({ content: plan.text }, null) +
        chunk({}, 'stop') + 'data: [DONE]\n\n', { headers: { 'content-type': 'text/event-stream' } });
    }
    return Response.json({ id: 'chatcmpl-fixture', model, choices: [{ index: 0, message: { role: 'assistant', content: plan.text }, finish_reason: 'stop' }], usage });
  };
  return { runDir, requests, fetch };
}

test('a fresh Omega decision consumes only its independently chosen compact evidence', async context => {
  const { requests, runDir, fetch } = fixture(context, [
    { text: '{"section":"source"}' },
    { text: '{"decision":"strengthen","reason":"relevant_survivor"}' },
  ]);
  const receipt = await runEngineer({ runDir, fetch, role: 'investigator', route: primary, evidence: facts, evidenceSections });
  assert.equal(receipt.decision, 'strengthen', JSON.stringify(receipt));
  assert.deepEqual(receipt.evidenceReads, ['source']);
  assert.equal(receipt.requestCount, 2);
  assert.ok(receipt.steps?.every(step => step.runId));
  assert.notEqual(receipt.steps?.[0].runId, receipt.steps?.[1].runId);
  assert.ok(!JSON.stringify(requests[0].body).includes(source.source));
  const decision = JSON.stringify(requests[1].body);
  assert.ok(decision.includes(source.source));
  assert.ok(!decision.includes('execution-only-context') && !decision.includes('finding-only-context'));
  assert.ok(requests.every(({ body }) => !JSON.stringify(body).includes('tool_calls')));
  assert.ok(requests.every(({ body }) => body.reasoning_effort === 'low'));
});

test('Groq answers are held to the same strict schema and key guidance as local answers', async context => {
  const { requests, runDir, fetch } = fixture(context, [
    { text: '{"section":"source"}' }, { text: '{"decision":"defer","reason":"contract_unclear"}' },
  ]);
  const receipt = await runEngineer({ runDir, fetch, role: 'investigator', route: primary, evidence: facts, evidenceSections });
  assert.equal(receipt.reason, 'contract_unclear');
  const formats = requests.map(({ body }) => body.response_format as { type: string; json_schema: {
    strict: boolean; schema: { required: string[]; additionalProperties: boolean; properties: Record<string, { enum: string[] }> };
  } });
  assert.ok(formats.every(format => format.type === 'json_schema' && format.json_schema.strict));
  assert.deepEqual(formats.map(format => format.json_schema.schema.required), [['section'], ['decision', 'reason']]);
  assert.deepEqual(formats[0].json_schema.schema.properties.section.enum, ['finding', 'execution', 'source']);
  assert.ok(formats.every(format => format.json_schema.schema.additionalProperties === false));
  assert.ok(formats[1].json_schema.schema.properties.decision.enum.includes('defer'));
  assert.ok(JSON.stringify(requests[0].body.messages).includes('The JSON key is the literal word'));
  assert.ok(JSON.stringify(requests[1].body.messages).includes('Use the literal keys'));
  // Groq reasoning models keep their own token budget: a 96-token cap would cut the answer off.
  assert.ok(requests.every(({ body }) => body.max_tokens === 512 && !('temperature' in body) && body.reasoning_effort === 'low'));
});

test('OpenRouter requests keep the prompt-only answer format', async context => {
  const { requests, runDir, fetch } = fixture(context, [
    { text: '{"section":"source"}' }, { text: '{"decision":"defer","reason":"contract_unclear"}' },
  ]);
  await runEngineer({ runDir, fetch, role: 'investigator', route: fallback, evidence: facts, evidenceSections });
  assert.equal(requests.length, 2);
  assert.ok(requests.every(({ body }) => !('response_format' in body)));
  assert.ok(requests.every(({ body }) => !/literal (word|keys)/.test(JSON.stringify(body.messages))));
});

test('provider refusal after selection retries only the decision on an explicit free route', async context => {
  const { requests, runDir, fetch } = fixture(context, [
    { text: '{"section":"execution"}' }, { status: 429 },
    { text: '{"decision":"strengthen","reason":"relevant_survivor"}' },
  ]);
  const receipt = await runEngineer({ runDir, fetch, role: 'investigator', route: { ...primary, fallback }, evidence: facts, evidenceSections });
  assert.equal(receipt.decision, 'strengthen', JSON.stringify(receipt));
  assert.equal(receipt.requestCount, 3);
  assert.deepEqual(receipt.evidenceReads, ['execution']);
  assert.equal(receipt.fallbackFrom?.reason, 'provider_rate_limited');
  assert.equal(receipt.steps?.[1].httpStatus, 429);
  assert.ok(requests[2].url.includes('openrouter.ai'));
  assert.ok(!('response_format' in requests[2].body));
  assert.ok(JSON.stringify(requests[2].body).includes('execution-only-context'));
  assert.ok(!JSON.stringify(receipt).includes('private-response-sentinel'));
  assert.ok(!JSON.stringify(receipt).includes('fake-fallback-sentinel'));
});

test('a rate-limited Groq agent switches to a different allowlisted Groq model', async context => {
  const { requests, runDir, fetch } = fixture(context, [
    { status: 429 }, { text: '{"section":"source"}' }, { text: '{"decision":"strengthen","reason":"relevant_survivor"}' },
  ]);
  const groqFallback = { provider: 'groq' as const, model: 'openai/gpt-oss-20b', apiKey: 'fake-primary-sentinel' };
  const receipt = await runEngineer({ runDir, fetch, role: 'investigator', route: { ...primary, fallback: groqFallback }, evidence: facts, evidenceSections });
  assert.equal(receipt.decision, 'strengthen', JSON.stringify(receipt));
  assert.deepEqual(requests.map(({ body }) => body.model), ['openai/gpt-oss-120b', 'openai/gpt-oss-20b', 'openai/gpt-oss-20b']);
  assert.ok(requests.every(({ url }) => url.startsWith('https://api.groq.com/')));
});

test('an agent fallback outside the free allowlists is refused before any request', async context => {
  const { requests, runDir, fetch } = fixture(context, []);
  for (const unsafe of [
    { provider: 'groq' as const, model: 'paid-unlisted-model', apiKey: 'fake' },
    { provider: 'ollama' as const, model: 'gemma4:12b-mlx' },
  ]) {
    await assert.rejects(runEngineer({ runDir, fetch, role: 'investigator', route: { ...primary, fallback: unsafe }, evidence: facts, evidenceSections }));
  }
  assert.equal(requests.length, 0);
});

test('provider request rejection and a legitimate agent deferral do not switch routes', async context => {
  for (const plan of [
    [{ text: '{"section":"source"}' }, { status: 400 }],
    [{ text: '{"section":"source"}' }, { text: '{"decision":"defer","reason":"contract_unclear"}' }],
  ]) {
    const { requests, runDir, fetch } = fixture(context, [...plan]);
    const receipt = await runEngineer({ runDir, fetch, role: 'investigator', route: { ...primary, fallback }, evidence: facts, evidenceSections });
    assert.equal(receipt.decision, 'defer');
    assert.equal(receipt.reason, 'status' in plan[1] ? 'provider_request_rejected' : 'contract_unclear');
    assert.equal(requests.length, 2);
    assert.equal(receipt.fallbackFrom, undefined);
  }
});

test('rejects invalid selection and refuses oversized evidence before a decision request', async context => {
  const first = fixture(context, [{ text: '{"section":"witness"}' }]);
  const invalid = await runEngineer({ ...first, role: 'investigator', route: primary, evidence: facts, evidenceSections });
  assert.equal(invalid.reason, 'invalid_agent_response');
  assert.deepEqual(invalid.evidenceReads, []);
  const second = fixture(context, [{ text: '{"section":"source"}' }]);
  const oversized = await runEngineer({ ...second, role: 'investigator', route: primary, evidence: facts, evidenceSections: { source: 'x'.repeat(7000) } });
  assert.equal(oversized.reason, 'evidence_limit');
  assert.equal(oversized.requestCount, 1);
  assert.deepEqual(oversized.evidenceReads, []);
});

test('a repeated provider refusal ends within the physical request budget', async context => {
  const { requests, runDir, fetch } = fixture(context, [
    { status: 503 }, { text: '{"section":"source"}' }, { status: 429 },
  ]);
  const receipt = await runEngineer({ runDir, fetch, role: 'investigator', route: { ...primary, fallback }, evidence: facts, evidenceSections });
  assert.equal(receipt.decision, 'defer');
  assert.equal(receipt.reason, 'provider_rate_limited', JSON.stringify(receipt));
  assert.equal(requests.length, 3);
  assert.equal(receipt.requestCount, 3);
  assert.deepEqual(receipt.evidenceReads, ['source']);
  assert.equal(receipt.steps?.[2].httpStatus, 429);
  assert.equal(receipt.fallbackFrom?.reason, 'provider_unavailable');
});

test('invalid verdicts preserve step identity without recording a successful decision', async context => {
  const { runDir, fetch } = fixture(context, [
    { text: '{"section":"source"}' }, { text: '{"decision":"strengthen","reason":"not_allowed"}' },
  ]);
  const receipt = await runEngineer({ runDir, fetch, role: 'investigator', route: primary, evidence: facts, evidenceSections });
  assert.equal(receipt.decision, 'defer');
  assert.equal(receipt.reason, 'invalid_agent_response');
  assert.equal(receipt.steps?.[1].failure, 'invalid_agent_response');
  assert.ok(receipt.steps?.[1].runId);
});

test('a 500 response is classified as unavailable without replaying uncertain dispatch', async context => {
  const { runDir, fetch, requests } = fixture(context, [{ status: 500 }]);
  const receipt = await runEngineer({ runDir, fetch, role: 'investigator', route: { ...primary, fallback }, evidence: facts, evidenceSections });
  assert.equal(receipt.reason, 'provider_unavailable');
  assert.equal(receipt.steps?.[0].httpStatus, 500);
  assert.equal(requests.length, 1);
});

test('compact summary conveys 378 timezone outcomes without sending per-zone records', async context => {
  const { summarizeMutation } = await import('../src/agent-evidence.ts');
  const zones = Array.from({ length: 378 }, (_, n) => ({
    name: 'zone-' + n, status: 'passed' as const, command: ['runner'], exitCode: 0, elapsedMs: 50,
    totalTests: 1000, failedTests: 0, skippedTests: 2,
  }));
  const evidence = {
    targetId: 'date-fns', revision: facts.revision, verdict: 'survived' as const,
    phaseResults: { baseline: zones, mutant: zones, restored: zones },
  };
  const summary = summarizeMutation(evidence);
  const { runDir, fetch, requests } = fixture(context, [
    { text: '{"section":"execution"}' }, { text: '{"decision":"strengthen","reason":"relevant_survivor"}' },
  ]);
  const receipt = await runEngineer({ runDir, fetch, role: 'investigator', route: primary, evidence: facts,
    evidenceSections: { execution: summary } });
  assert.equal(receipt.decision, 'strengthen');
  const content = JSON.stringify(requests[1].body);
  const compact = JSON.stringify(summary);
  assert.ok(content.includes('378000') && compact.length < 1000);
  assert.ok(!content.includes('zone-377'));
});

test('the local agent requests bounded literal JSON with its own token and reasoning limits', async context => {
  const { requests, runDir, fetch } = fixture(context, [
    { text: '{"section":"source"}' },
    { text: '{"decision":"strengthen","reason":"relevant_survivor"}' },
    { text: '{"decision":"accept-tests","reason":"local_assertion_verified"}' },
  ]);
  const route = { provider: 'ollama' as const, model: 'gemma4:12b-mlx' };
  const result = await runEngineer({ runDir, fetch, role: 'investigator', route, evidence: facts, evidenceSections: { source } });
  assert.equal(result.decision, 'strengthen');
  assert.deepEqual(result.evidenceReads, ['source']);
  const verifier = await runEngineer({ runDir, fetch, role: 'verifier', route, evidence: facts });
  assert.equal(verifier.decision, 'accept-tests');
  assert.equal(requests.length, 3);
  for (const { url, body } of requests) {
    assert.equal(url, 'http://127.0.0.1:11434/v1/chat/completions');
    assert.equal(body.reasoning_effort, 'none');
    assert.equal(body.max_tokens, 96);
    assert.equal(body.temperature, 0);
  }
  const format = (index: number) => (requests[index].body.response_format as { json_schema: {
    strict: boolean; schema: { properties: Record<string, { enum: string[] }>; required: string[]; additionalProperties: boolean };
  } }).json_schema;
  assert.deepEqual(format(0).schema.properties.section.enum, ['source']);
  assert.deepEqual(format(1).schema.properties.decision.enum, ['strengthen', 'defer']);
  assert.deepEqual(format(2).schema.properties.decision.enum, ['accept-tests', 'defer']);
  for (const index of [0, 1, 2]) {
    assert.equal(format(index).strict, true);
    assert.equal(format(index).schema.additionalProperties, false);
  }
});

test('network drops, timeouts and gateway errors are classified as unavailable, local bugs are not', async context => {
  const stream = (text: string) => new Response(text, { headers: { 'content-type': 'text/event-stream' } });
  const cases: [string, () => Response, string][] = [
    ['connection reset', () => { throw new TypeError('fetch failed'); }, 'provider_unavailable'],
    ['timeout', () => { throw new DOMException('timed out', 'TimeoutError'); }, 'provider_unavailable'],
    ['cut stream', () => stream(''), 'provider_unavailable'],
    ['gateway timeout', () => new Response('', { status: 522 }), 'provider_unavailable'],
    ['capacity', () => new Response('', { status: 498 }), 'provider_unavailable'],
    ['local bug', () => { throw new RangeError('bug'); }, 'agent_runtime_failed'],
    ['local type bug', () => { throw new TypeError('x is not a function'); }, 'agent_runtime_failed'],
  ];
  for (const [name, respond, reason] of cases) {
    const { runDir } = fixture(context, []);
    const receipt = await runEngineer({ runDir, fetch: async () => respond(), role: 'verifier', route: primary, evidence: facts });
    assert.equal(receipt.failure, reason, name);
  }
});

test('a fallback that fails keeps the original provider limit, not its own rejection', async context => {
  for (const [reply, failure] of [
    [{ status: 400 }, 'provider_request_rejected'], [{ text: 'not json' }, 'invalid_agent_response'],
  ] as const) {
    const { runDir, fetch } = fixture(context, [{ status: 429 }, reply]);
    const receipt = await runEngineer({ runDir, fetch, role: 'verifier', route: { ...primary, fallback }, evidence: facts });
    assert.equal(receipt.failure, 'provider_rate_limited');
    assert.equal(receipt.reason, 'provider_rate_limited');
    assert.equal(receipt.steps?.[1].failure, failure);
  }
});
