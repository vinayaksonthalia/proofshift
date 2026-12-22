import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { configureTirionHome, route } from '../src/cli-config.ts';

test('configureTirionHome pins profile and fallback model to selected route and includes cross-provider auth', t => {
  const home = mkdtempSync(join(tmpdir(), 'falsegreen-cli-config-test-'));
  t.after(() => rmSync(home, { recursive: true, force: true }));

  configureTirionHome(home, {
    provider: 'openrouter',
    model: 'google/gemma-4-31b-it:free',
    apiKey: 'fake-or-key',
    fallback: { provider: 'groq', model: 'openai/gpt-oss-20b', apiKey: 'fake-groq-key' },
  });
  const toml = readFileSync(join(home, 'config', 'user-settings.toml'), 'utf8');
  assert.match(toml, /build_base_model_fallback = "google\/gemma-4-31b-it:free"/);
  assert.match(toml, /\[provider_profiles\.openrouter\.authentication\.primary\]/);
  assert.match(toml, /\[provider_profiles\.groq\.authentication\.primary\]/);
  assert.match(toml, /provider_profile = "openrouter"/);
  assert.match(toml, /ask = "falsegreen"/);
  assert.ok(!toml.includes('fake-or-key') && !toml.includes('fake-groq-key'));

  const fallbackHome = mkdtempSync(join(tmpdir(), 'falsegreen-cli-config-fallback-'));
  t.after(() => rmSync(fallbackHome, { recursive: true, force: true }));
  configureTirionHome(fallbackHome, { provider: 'groq', model: 'openai/gpt-oss-20b', apiKey: 'fake-groq-key' });
  const fallbackToml = readFileSync(join(fallbackHome, 'config', 'user-settings.toml'), 'utf8');
  assert.match(fallbackToml, /build_base_model_fallback = "openai\/gpt-oss-20b"/);
  assert.match(fallbackToml, /provider_profile = "groq"/);
  assert.match(fallbackToml, /base_model = "openai\/gpt-oss-20b"/);
  assert.match(fallbackToml, /ask = "falsegreen"/);
  assert.ok(!fallbackToml.includes('google/gemma-4-31b-it:free'));
});

test('route parses comma-separated free Groq worker fallbacks and rejects self/duplicates/unlisted', t => {
  const keys = [
    'FALSEGREEN_WORKER_PROVIDER',
    'FALSEGREEN_WORKER_MODEL',
    'FALSEGREEN_WORKER_FALLBACK_MODEL',
    'GROQ_API_KEY',
  ];
  const saved = Object.fromEntries(keys.map(key => [key, process.env[key]]));
  t.after(() => {
    for (const key of keys) {
      if (saved[key] === undefined) delete process.env[key];
      else process.env[key] = saved[key];
    }
  });

  process.env.FALSEGREEN_WORKER_PROVIDER = 'groq';
  process.env.FALSEGREEN_WORKER_MODEL = 'openai/gpt-oss-20b';
  process.env.GROQ_API_KEY = 'fake-groq-key';

  process.env.FALSEGREEN_WORKER_FALLBACK_MODEL = 'openai/gpt-oss-120b, qwen/qwen3.8-27b';
  const multi = route('WORKER');
  assert.equal(multi.model, 'openai/gpt-oss-20b');
  assert.equal(multi.fallback, undefined);
  assert.deepEqual(multi.fallbacks?.map(item => [item.provider, item.model]), [
    ['groq', 'openai/gpt-oss-120b'],
    ['groq', 'qwen/qwen3.8-27b'],
  ]);

  // Self-fallback, duplicate, empty segment, and unlisted model must all throw
  for (const bad of [
    'openai/gpt-oss-20b',
    'openai/gpt-oss-120b, openai/gpt-oss-120b',
    'openai/gpt-oss-120b, ',
    'paid-unlisted-model',
  ]) {
    process.env.FALSEGREEN_WORKER_FALLBACK_MODEL = bad;
    assert.throws(() => route('WORKER'), `Expected rejection for ${bad}`);
  }
});

test('route lets a Groq agent fall back to another allowlisted Groq model only', t => {
  const keys = ['FALSEGREEN_AGENT_PROVIDER', 'FALSEGREEN_AGENT_MODEL', 'FALSEGREEN_AGENT_FALLBACK_MODEL', 'GROQ_API_KEY'];
  const saved = Object.fromEntries(keys.map(key => [key, process.env[key]]));
  t.after(() => {
    for (const key of keys) {
      if (saved[key] === undefined) delete process.env[key];
      else process.env[key] = saved[key];
    }
  });
  process.env.FALSEGREEN_AGENT_PROVIDER = 'groq';
  process.env.FALSEGREEN_AGENT_MODEL = 'openai/gpt-oss-120b';
  process.env.GROQ_API_KEY = 'fake-groq-key';
  process.env.FALSEGREEN_AGENT_FALLBACK_MODEL = 'openai/gpt-oss-20b';
  assert.deepEqual(route('AGENT').fallback, { provider: 'groq', model: 'openai/gpt-oss-20b', apiKey: 'fake-groq-key' });
  for (const bad of ['openai/gpt-oss-120b', 'paid-unlisted-model', 'openai/gpt-oss-20b, qwen/qwen3.8-27b']) {
    process.env.FALSEGREEN_AGENT_FALLBACK_MODEL = bad;
    assert.throws(() => route('AGENT'), `Expected rejection for ${bad}`);
  }
});
