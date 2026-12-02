import test from 'node:test';
import assert from 'node:assert/strict';
import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import { createApp } from '../server/app.mjs';
import { loadConfig } from '../server/config.mjs';
import { validateInput, validateResult, makePayload } from '../server/protocol.mjs';

const EXTENSION_ID = 'a'.repeat(32);
const ORIGIN = `chrome-extension://${EXTENSION_ID}`;
const INPUT = {
  mode: 'questions',
  sources: [
    { id: 'event-1', kind: 'collected', text: 'Клик по button:nth-of-type(1), координаты 100,200.' },
    { id: 'description', kind: 'user', text: 'После нажатия кнопки сохранения появилась ошибка.' },
  ],
};
const QUESTION_RESULT = { questions: [{ id: 'q1', text: 'Какой результат ожидался после нажатия?' }], claims: [] };

function upstream(result = QUESTION_RESULT, overrides = {}) {
  return new Response(JSON.stringify({
    status: 'completed',
    output: [{ type: 'message', content: [{ type: 'output_text', text: JSON.stringify(result) }] }],
    usage: { input_tokens: 100, output_tokens: 50, total_tokens: 150 }, ...overrides,
  }), { status: 200, headers: { 'Content-Type': 'application/json', 'x-request-id': 'req_mock' } });
}

async function fixture(t, options = {}) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'clearbug-server-test-'));
  await fs.mkdir(path.join(root, 'demo'));
  await fs.writeFile(path.join(root, 'demo', 'index.html'), '<!doctype html><title>demo fixture</title>');
  await fs.writeFile(path.join(root, '.env'), 'MUST_NEVER_BE_SERVED');
  const config = {
    ...loadConfig({ OPENAI_API_KEY: 'TEST_KEY_NOT_REAL', CLEARBUG_EXTENSION_ID: EXTENSION_ID }, root),
    port: 0, ...options.config,
  };
  const calls = [];
  const fetchImpl = options.fetchImpl || (async (url, opts) => { calls.push({ url, opts }); return upstream(); });
  const server = createApp(config, { fetchImpl, now: options.now });
  await new Promise((resolve, reject) => { server.once('error', reject); server.listen(0, '127.0.0.1', resolve); });
  const base = `http://127.0.0.1:${server.address().port}`;
  t.after(async () => {
    server.closeAllConnections();
    await new Promise(resolve => server.close(resolve));
    await fs.rm(root, { recursive: true, force: true });
  });
  const post = async (endpoint, body, origin = ORIGIN) => {
    const r = await fetch(base + endpoint, { method: 'POST', headers: { Origin: origin, 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
    return { status: r.status, body: await r.json(), headers: r.headers };
  };
  return { root, config, calls, server, base, post };
}

test('preview never calls OpenAI; exact confirmed payload is sent once as text', async t => {
  const f = await fixture(t);
  const preview = await f.post('/api/preview', INPUT);
  assert.equal(preview.status, 200);
  assert.equal(f.calls.length, 0);
  assert.equal(preview.body.payload.model, 'gpt-6.1-terra');
  assert.equal(preview.body.payload.store, false);
  assert.equal(preview.body.payload.reasoning.effort, 'none');
  assert.equal(typeof preview.body.payload.input, 'string');
  assert.deepEqual(JSON.parse(preview.body.payload.input), INPUT);
  assert.equal(preview.body.payload.text.format.type, 'json_schema');
  assert.deepEqual(Object.keys(preview.body).sort(), ['expiresAt', 'payload', 'previewId']);
  await assert.rejects(fs.stat(path.join(f.root, '.local')), { code: 'ENOENT' });
  const noConfirm = await f.post('/api/send', { previewId: preview.body.previewId, confirmed: false });
  assert.equal(noConfirm.status, 400);
  assert.equal(f.calls.length, 0);
  const response = await f.post('/api/send', { previewId: preview.body.previewId, confirmed: true });
  assert.equal(response.status, 200);
  assert.deepEqual(response.body.result, QUESTION_RESULT);
  assert.deepEqual(response.body.usage, { input_tokens: 100, output_tokens: 50, total_tokens: 150 });
  assert.equal(response.body.requestId, 'req_mock');
  assert.equal(f.calls.length, 1);
  assert.equal(f.calls[0].url, 'https://api.openai.com/v1/responses');
  assert.equal(f.calls[0].opts.redirect, 'error');
  assert.deepEqual(JSON.parse(f.calls[0].opts.body), preview.body.payload);
  assert.equal(f.calls[0].opts.headers.Authorization, 'Bearer TEST_KEY_NOT_REAL');
  const twice = await f.post('/api/send', { previewId: preview.body.previewId, confirmed: true });
  assert.equal(twice.status, 409);
  assert.equal(f.calls.length, 1);
  assert.deepEqual(Object.keys(response.body).sort(), ['model', 'requestId', 'result', 'usage']);
  await assert.rejects(fs.stat(path.join(f.root, '.local')), { code: 'ENOENT' });
});

test('confirmation cannot replace the preview with new text; expiry requires a new preview', async t => {
  let time = Date.now();
  const f = await fixture(t, { now: () => time, config: { previewTtlMs: 100 } });
  const preview = await f.post('/api/preview', INPUT);
  const changed = await f.post('/api/send', { previewId: preview.body.previewId, confirmed: true, payload: 'different' });
  assert.equal(changed.status, 400);
  assert.equal(f.calls.length, 0);
  time += 101;
  const expired = await f.post('/api/send', { previewId: preview.body.previewId, confirmed: true });
  assert.equal(expired.status, 409);
  assert.equal(f.calls.length, 0);
});

test('concurrent double-click consumes one preview before awaiting network', async t => {
  let count = 0;
  const f = await fixture(t, { fetchImpl: async () => { count++; await new Promise(r => setTimeout(r, 20)); return upstream(); } });
  const preview = await f.post('/api/preview', INPUT);
  const results = await Promise.all([1, 2].map(() => f.post('/api/send', { previewId: preview.body.previewId, confirmed: true })));
  assert.deepEqual(results.map(r => r.status).sort(), [200, 409]);
  assert.equal(count, 1);
});

test('foreign/null/missing Origins cannot send; preflight only allows the configured extension', async t => {
  const f = await fixture(t);
  for (const origin of ['https://evil.example', 'null', '', `chrome-extension://${'b'.repeat(32)}`]) {
    const result = await f.post('/api/preview', INPUT, origin);
    assert.equal(result.status, 403);
    assert.equal(result.headers.get('access-control-allow-origin'), null);
  }
  const allowed = await fetch(f.base + '/api/preview', { method: 'OPTIONS', headers: { Origin: ORIGIN, 'Access-Control-Request-Method': 'POST' } });
  assert.equal(allowed.status, 204);
  assert.equal(allowed.headers.get('access-control-allow-origin'), ORIGIN);
  assert.equal(allowed.headers.get('access-control-allow-credentials'), null);
  const foreign = await fetch(f.base + '/api/preview', { method: 'OPTIONS', headers: { Origin: 'https://evil.example' } });
  assert.equal(foreign.status, 403);
  assert.equal(f.calls.length, 0);
});

test('Host validation rejects rebinding even with an allowed Origin', async t => {
  const f = await fixture(t);
  const status = await new Promise((resolve, reject) => {
    const req = http.request(f.base + '/api/health', { headers: { Host: 'attacker.example', Origin: ORIGIN } }, res => { res.resume(); resolve(res.statusCode); });
    req.on('error', reject); req.end();
  });
  assert.equal(status, 403);
});

test('health reveals configuration status but neither key nor request text', async t => {
  const f = await fixture(t, { config: { origin: '', extensionId: '' } });
  const response = await fetch(f.base + '/api/health', { headers: { Origin: ORIGIN } });
  const text = await response.text();
  assert.equal(response.status, 200);
  const health = JSON.parse(text);
  assert.equal(health.keyConfigured, true);
  assert.equal(health.extensionConfigured, false);
  assert.deepEqual(Object.keys(health).sort(), ['extensionConfigured', 'keyConfigured', 'maxOutputTokens', 'model', 'ok', 'originMatches', 'previewTtlSeconds', 'version']);
  assert(!text.includes('TEST_KEY_NOT_REAL'));
  assert.equal((await f.post('/api/preview', INPUT)).status, 503);
});

test('missing local key blocks external calls; preview still works', async t => {
  const f = await fixture(t, { config: { key: '' } });
  const preview = await f.post('/api/preview', INPUT);
  assert.equal(preview.status, 200);
  const result = await f.post('/api/send', { previewId: preview.body.previewId, confirmed: true });
  assert.equal(result.status, 503);
  assert.equal(result.body.error.code, 'KEY_NOT_CONFIGURED');
  assert.equal(f.calls.length, 0);
  await assert.rejects(fs.stat(path.join(f.root, '.local')), { code: 'ENOENT' });
});

test('input rejects images, unknown properties, duplicate IDs and missing meaningful user text', async t => {
  const f = await fixture(t);
  const bad = [
    { ...INPUT, screenshot: 'data:image/png;base64,abc' },
    { mode: 'questions', sources: [{ id: 'description', kind: 'user', text: 'data:image/png;base64,abc' }] },
    { mode: 'questions', sources: [{ id: 'description', kind: 'user', text: 'sk-proj-this_is_a_fake_secret_for_testing' }] },
    { mode: 'questions', sources: [{ id: 'description', kind: 'user', text: '   ' }] },
    { mode: 'questions', sources: [{ id: 1, kind: 'user', text: 'Текст описания' }] },
    { ...INPUT, sources: [...INPUT.sources, INPUT.sources[0]] },
    { mode: 'questions', sources: [INPUT.sources[0]] },
  ];
  for (const value of bad) assert.equal((await f.post('/api/preview', value)).status, 400);
  const tooLarge = await f.post('/api/preview', { mode: 'report', sources: [{ id: 'description', kind: 'user', text: 'a'.repeat(70000) }] });
  assert.equal(tooLarge.status, 413);
  const plain = await fetch(f.base + '/api/preview', { method: 'POST', headers: { Origin: ORIGIN, 'Content-Type': 'text/plain' }, body: JSON.stringify(INPUT) });
  assert.equal(plain.status, 415);
  assert.equal(f.calls.length, 0);
});

test('oversize chunked request is rejected without using its payload', async t => {
  const f = await fixture(t);
  const status = await new Promise((resolve, reject) => {
    const req = http.request(f.base + '/api/preview', { method: 'POST', headers: { Origin: ORIGIN, 'Content-Type': 'application/json' } }, res => { res.resume(); resolve(res.statusCode); });
    req.on('error', reject);
    req.write('x'.repeat(40000)); req.end('x'.repeat(40000));
  });
  assert.equal(status, 413);
  assert.equal(f.calls.length, 0);
});

test('output refuses fabricated citations and false collected/user provenance', () => {
  const input = { ...INPUT, mode: 'report' };
  const claims = ['title', 'summary', 'steps', 'actual', 'expected', 'environment', 'errors'].map(section => ({ section, text: 'Неизвестно; требуется уточнение.', kind: 'unknown', sourceIds: [] }));
  const valid = { questions: [], claims };
  assert.deepEqual(validateResult(valid, input), valid);
  const variants = [
    { text: 'Fake', kind: 'collected', sourceIds: ['missing'] },
    { text: 'Fake', kind: 'collected', sourceIds: ['description'] },
    { text: 'Fake', kind: 'user', sourceIds: ['event-1'] },
    { text: 'Fake', kind: 'unknown', sourceIds: ['event-1'] },
    { text: 'Fake', kind: 'collected', sourceIds: [] },
  ];
  for (const variant of variants) {
    const bad = structuredClone(valid); Object.assign(bad.claims[0], variant);
    assert.throws(() => validateResult(bad, input), { code: 'INVALID_MODEL_RESULT' });
  }
  const known = structuredClone(valid);
  Object.assign(known.claims[0], { text: INPUT.sources[1].text, kind: 'user', sourceIds: ['description'] });
  Object.assign(known.claims[2], { text: INPUT.sources[0].text, kind: 'collected', sourceIds: ['event-1'] });
  assert.deepEqual(validateResult(known, input), known);
  assert.throws(() => validateResult({ questions: [], claims: [] }, input), { code: 'INVALID_MODEL_RESULT' });
});

test('malformed/refused/incomplete model responses never become an accepted report', async t => {
  const responses = [
    () => upstream({ questions: [], claims: [{ section: 'steps', text: 'Fake', kind: 'collected', sourceIds: ['missing'] }] }),
    () => upstream(QUESTION_RESULT, { status: 'incomplete' }),
    () => upstream(QUESTION_RESULT, { output: [{ type: 'message', content: [{ type: 'refusal', refusal: 'Refused' }] }] }),
    () => new Response('invalid JSON', { status: 200 }),
  ];
  for (const getResponse of responses) {
    const f = await fixture(t, { fetchImpl: async () => getResponse() });
    const preview = await f.post('/api/preview', INPUT);
    const result = await f.post('/api/send', { previewId: preview.body.previewId, confirmed: true });
    assert.equal(result.status, 502);
    assert(!Object.hasOwn(result.body, 'result'));
  }
});

test('upstream error bodies and connection errors cannot expose keys; no automatic retry', async t => {
  let calls = 0;
  const f = await fixture(t, { fetchImpl: async () => { calls++; return new Response('TEST_KEY_NOT_REAL upstream PRIVATE', { status: 429 }); } });
  const preview = await f.post('/api/preview', INPUT);
  const result = await f.post('/api/send', { previewId: preview.body.previewId, confirmed: true });
  assert.equal(result.status, 502);
  assert.equal(result.body.error.code, 'OPENAI_429');
  assert(!JSON.stringify(result.body).includes('TEST_KEY_NOT_REAL'));
  assert(!JSON.stringify(result.body).includes('PRIVATE'));
  assert.equal(calls, 1);
  await assert.rejects(fs.stat(path.join(f.root, '.local')), { code: 'ENOENT' });
  assert.equal((await f.post('/api/send', { previewId: preview.body.previewId, confirmed: true })).status, 409);
  const g = await fixture(t, { fetchImpl: async () => { throw new Error('TEST_KEY_NOT_REAL'); } });
  const p = await g.post('/api/preview', INPUT);
  const failed = await g.post('/api/send', { previewId: p.body.previewId, confirmed: true });
  assert.equal(failed.body.error.code, 'OPENAI_CONNECTION');
  assert(!JSON.stringify(failed.body).includes('TEST_KEY_NOT_REAL'));
  await assert.rejects(fs.stat(path.join(g.root, '.local')), { code: 'ENOENT' });
});

test('successive confirmed requests work without creating local accounting files', async t => {
  const f = await fixture(t);
  for (let n = 0; n < 3; n++) {
    const p = await f.post('/api/preview', INPUT);
    const r = await f.post('/api/send', { previewId: p.body.previewId, confirmed: true });
    assert.equal(r.status, 200);
    assert.deepEqual(Object.keys(r.body).sort(), ['model', 'requestId', 'result', 'usage']);
  }
  assert.equal(f.calls.length, 3);
  await assert.rejects(fs.stat(path.join(f.root, '.local')), { code: 'ENOENT' });
});

test('legacy local accounting files cannot block or affect API requests', async t => {
  const f = await fixture(t);
  const legacyPath = path.join(f.root, '.local', 'budget.json');
  await fs.mkdir(path.dirname(legacyPath), { recursive: true });
  // Deliberately unreadable as JSON: the new request path must never consult it.
  const legacyContents = 'legacy malformed file, kept untouched';
  await fs.writeFile(legacyPath, legacyContents);
  await fs.writeFile(legacyPath + '.lock', 'stale lock');
  const health = await (await fetch(f.base + '/api/health')).json();
  assert.equal(health.ok, true);
  assert.deepEqual(Object.keys(health).sort(), ['extensionConfigured', 'keyConfigured', 'maxOutputTokens', 'model', 'ok', 'originMatches', 'previewTtlSeconds', 'version']);
  const p = await f.post('/api/preview', INPUT);
  assert.equal(p.status, 200);
  const result = await f.post('/api/send', { previewId: p.body.previewId, confirmed: true });
  assert.equal(result.status, 200);
  assert.equal(f.calls.length, 1);
  assert.equal(await fs.readFile(legacyPath, 'utf8'), legacyContents);
  assert.equal(await fs.readFile(legacyPath + '.lock', 'utf8'), 'stale lock');
  assert.deepEqual((await fs.readdir(path.dirname(legacyPath))).sort(), ['budget.json', 'budget.json.lock']);
});

test('a real HTTP server restart accepts a newly confirmed request without local state', async t => {
  const f = await fixture(t);
  const p = await f.post('/api/preview', INPUT);
  assert.equal((await f.post('/api/send', { previewId: p.body.previewId, confirmed: true })).status, 200);
  f.server.closeAllConnections();
  await new Promise(resolve => f.server.close(resolve));
  let calls = 0;
  const restarted = createApp(f.config, { fetchImpl: async () => { calls++; return upstream(); } });
  await new Promise(resolve => restarted.listen(0, '127.0.0.1', resolve));
  t.after(async () => { restarted.closeAllConnections(); await new Promise(resolve => restarted.close(resolve)); });
  const base = `http://127.0.0.1:${restarted.address().port}`;
  const health = await (await fetch(base + '/api/health')).json();
  assert.equal(health.ok, true);
  const preview = await (await fetch(base + '/api/preview', { method: 'POST', headers: { Origin: ORIGIN, 'Content-Type': 'application/json' }, body: JSON.stringify(INPUT) })).json();
  const send = await fetch(base + '/api/send', { method: 'POST', headers: { Origin: ORIGIN, 'Content-Type': 'application/json' }, body: JSON.stringify({ previewId: preview.previewId, confirmed: true }) });
  assert.equal(send.status, 200);
  assert.equal(calls, 1);
  await assert.rejects(fs.stat(path.join(f.root, '.local')), { code: 'ENOENT' });
});

test('demo is served, but dotfiles, traversal and symlinks cannot reveal local .env', async t => {
  const f = await fixture(t);
  const demo = await fetch(f.base + '/demo/');
  assert.equal(demo.status, 200);
  assert((await demo.text()).includes('demo fixture'));
  await fs.symlink(path.join(f.root, '.env'), path.join(f.root, 'demo', 'secret.js'));
  for (const route of ['/.env', '/demo/.env', '/demo/%2e%2e/.env', '/demo/%2e%2e%2f.env', '/demo/secret.js']) {
    const r = await fetch(f.base + route);
    assert.equal(r.status, 404);
    assert(!(await r.text()).includes('MUST_NEVER_BE_SERVED'));
  }
});

test('model configuration needs no price settings and retains per-request size limits', () => {
  const config = loadConfig({});
  assert.equal(config.model, 'gpt-6.1-terra');
  assert.equal(config.maxOutputTokens, 2000);
  assert.equal(config.bodyLimit, 65536);
  assert.deepEqual(Object.keys(config).sort(), ['bodyLimit', 'demoPath', 'extensionId', 'key', 'maxOutputTokens', 'model', 'origin', 'port', 'previewTtlMs', 'root', 'timeoutMs']);
  const other = loadConfig({ OPENAI_MODEL: 'other-model', OPENAI_MAX_OUTPUT_TOKENS: '1024' });
  assert.equal(other.model, 'other-model');
  const payload = makePayload(validateInput(INPUT), other);
  assert.equal(payload.model, 'other-model');
  assert.equal(payload.max_output_tokens, 1024);
  assert.throws(() => loadConfig({ OPENAI_MAX_OUTPUT_TOKENS: '4001' }));
  assert.throws(() => loadConfig({ OPENAI_MAX_OUTPUT_TOKENS: 'not-a-number' }));
  assert.throws(() => loadConfig({ OPENAI_MODEL: 'invalid model name' }));
});
