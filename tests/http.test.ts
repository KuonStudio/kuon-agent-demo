import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import type { AddressInfo } from 'node:net';
import { createDemoServer } from '../src/server.js';
import { createStore } from '../src/store.js';

type Demo = ReturnType<typeof createDemoServer>;

let demo: Demo;
let base = '';

before(async () => {
  demo = createDemoServer(createStore());
  await new Promise<void>((resolve) => demo.server.listen(0, '127.0.0.1', resolve));
  const port = (demo.server.address() as AddressInfo).port;
  base = `http://127.0.0.1:${port}`;
});

after(async () => {
  await new Promise<void>((resolve) => demo.server.close(() => resolve()));
});

async function req(method: string, path: string, body?: unknown): Promise<{ status: number; json: Record<string, unknown> }> {
  const res = await fetch(`${base}${path}`, {
    method,
    headers: { 'Content-Type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  return { status: res.status, json: (await res.json()) as Record<string, unknown> };
}

test('health + scenarios', async () => {
  const health = await req('GET', '/api/demo/health');
  assert.equal(health.status, 200);
  assert.equal(health.json.ok, true);
  assert.equal((health.json.tools as string[]).length, 14);

  const scenarios = await req('GET', '/api/demo/scenarios');
  const scenarioList = scenarios.json.scenarios as Array<{ id: string }>;
  assert.equal(scenarioList.length, 6);
  assert.deepEqual(
    scenarioList.map((s) => s.id).sort(),
    ['chat-katering', 'keluhan-toko-online', 'pengadaan-restoran', 'reservasi-salon', 'tanya-sdm', 'ulasan-kedai-kopi'],
  );
});

test('aliran penuh S2 lewat HTTP: run → edit draf → approve → done + audit manusia', async () => {
  const created = await req('POST', '/api/demo/runs', { scenarioId: 'chat-katering', lang: 'id' });
  assert.equal(created.status, 201);
  assert.equal(created.json.state, 'awaiting_approval');
  const id = String(created.json.id);

  const decided = await req('POST', `/api/demo/runs/${id}/decision`, {
    decision: 'approve',
    editedDraft: 'Penawaran final (edit uji HTTP).',
  });
  assert.equal(decided.status, 200);
  assert.equal(decided.json.state, 'done');
  const draft = decided.json.draft as Record<string, unknown>;
  assert.equal(draft.text, 'Penawaran final (edit uji HTTP).');

  const again = await req('POST', `/api/demo/runs/${id}/decision`, { decision: 'approve' });
  assert.equal(again.status, 409);
});

test('gating HTTP: write-tool sebelum approval ditolak 403', async () => {
  const created = await req('POST', '/api/demo/runs', { scenarioId: 'keluhan-toko-online' });
  const id = String(created.json.id);
  const blocked = await req('POST', `/api/demo/runs/${id}/tools`, {
    tool: 'kirim_pesan_simulasi',
    args: { channel: 'email', to: 'x@contoh.id', text: 'terlalu cepat' },
  });
  assert.equal(blocked.status, 403);
  assert.equal((blocked.json.error as Record<string, unknown>).code, 'approval_required');
});

test('reject lewat HTTP: escalated tanpa efek; reset membuat run baru', async () => {
  const created = await req('POST', '/api/demo/runs', { scenarioId: 'reservasi-salon' });
  const id = String(created.json.id);
  const rejected = await req('POST', `/api/demo/runs/${id}/decision`, { decision: 'reject' });
  assert.equal(rejected.json.state, 'escalated');
  assert.equal(demo.store.bookings.length, 0);

  const reset = await req('POST', `/api/demo/runs/${id}/reset`, {});
  assert.equal(reset.status, 201);
  assert.notEqual(String(reset.json.id), id);
  assert.equal(reset.json.state, 'awaiting_approval');
});

test('run tidak dikenal → 404; skenario tidak dikenal → 400', async () => {
  const missing = await req('GET', '/api/demo/runs/run-tidak-ada');
  assert.equal(missing.status, 404);
  const bad = await req('POST', '/api/demo/runs', { scenarioId: 'tidak-ada' });
  assert.equal(bad.status, 400);
});
