import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import type { AddressInfo } from 'node:net';
import { createDemoServer } from '../src/server.js';
import { createStore } from '../src/store.js';

type Demo = ReturnType<typeof createDemoServer>;
type View = {
  messages: Array<{ role: string; text: string }>;
  pendingApproval?: unknown;
  activeContext?: string;
};

let demo: Demo;
let base = '';

before(async () => {
  demo = createDemoServer(createStore());
  await new Promise<void>((resolve) => demo.server.listen(0, '127.0.0.1', resolve));
  base = `http://127.0.0.1:${(demo.server.address() as AddressInfo).port}`;
});

after(async () => {
  await new Promise<void>((resolve) => demo.server.close(() => resolve()));
});

async function post(path: string, body: unknown): Promise<Record<string, unknown>> {
  const res = await fetch(`${base}${path}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
  return (await res.json()) as Record<string, unknown>;
}

async function newSession(): Promise<string> {
  return (await post('/api/demo/chat/sessions', { lang: 'id' })).sessionId as string;
}

const say = async (id: string, text: string) =>
  (await post(`/api/demo/chat/sessions/${id}/messages`, { text, lang: 'id' })) as unknown as View;
const reply = (v: View) => [...v.messages].reverse().find((m) => m.role === 'assistant')?.text ?? '';
const card = (v: View) => (v.pendingApproval ? JSON.stringify(v.pendingApproval) : '');

test('draf katering yang tertunda tidak menelan perintah kasus lain', async () => {
  const id = await newSession();
  await say(id, 'Buat menu Ayam Sambal Matah Rp35.000');
  const v = await say(id, 'Cek pesanan #842');
  assert.match(reply(v), /842/);
  assert.notEqual(v.activeContext, 'chat-katering');
});

test('pesanan yang tidak ada: jawaban jelas, kartu persetujuan lama tidak terbawa', async () => {
  const id = await newSession();
  await say(id, 'Cek pesanan #842');
  const v = await say(id, 'Cek pesanan #999999');
  assert.match(reply(v), /tidak menemukan|tidak ditemukan/i);
  assert.match(reply(v), /999999/);
  assert.doesNotMatch(card(v), /842/);
});

test('jam yang dipilih pengguna dipakai di kartu persetujuan salon', async () => {
  const id = await newSession();
  await say(id, 'Cek jadwal Rani Sabtu 10.00');
  const v = await say(id, 'Sabtu 14.00');
  assert.match(reply(v) + card(v), /14[.:]00/);
  assert.doesNotMatch(card(v), /11[.:]00/);
});

test('konteks SDM tidak menghalangi cek jadwal salon', async () => {
  const id = await newSession();
  await say(id, 'Bagaimana aturan cuti?');
  const v = await say(id, 'Cek jadwal Rani Sabtu 10.00');
  assert.equal(v.activeContext, 'reservasi-salon');
  assert.match(reply(v), /Rani/);
});

test('kartu salon tidak terbawa saat pindah ke kasus ulasan', async () => {
  const id = await newSession();
  await say(id, 'Cek jadwal Rani Sabtu 10.00');
  await say(id, 'Sabtu 14.00');
  const v = await say(id, 'Lihat ulasan Tebet');
  assert.doesNotMatch(card(v), /Rani|Sabtu/);
});
