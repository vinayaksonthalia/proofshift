import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { configureTirionHome } from '../src/cli-config.ts';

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
