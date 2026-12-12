import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { AddressInfo } from 'node:net';
import { applyDecision, createRun } from '../src/agent.js';
import { createStore } from '../src/store.js';
import { listPacks, loadPackDataset } from '../src/packs.js';
import { keluhanCheck } from '../src/checks.js';
import { createDemoServer } from '../src/server.js';
import type { ScenarioDataset } from '../src/datasets.js';

const PACKS_DIR = join(dirname(fileURLToPath(import.meta.url)), '..', 'data', 'packs');

function splitCsvLine(line: string): string[] {
  const cells: string[] = [];
  let cell = '';
  let inQuotes = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i]!;
    if (inQuotes) {
      if (ch === '"') {
        if (line[i + 1] === '"') { cell += '"'; i++; } else inQuotes = false;
      } else cell += ch;
    } else if (ch === '"') inQuotes = true;
    else if (ch === ',') { cells.push(cell.trim()); cell = ''; }
    else cell += ch;
  }
  cells.push(cell.trim());
  return cells;
}

function readPackCsv(scenario: string, name: string): Array<Record<string, string>> {
  const text = readFileSync(join(PACKS_DIR, scenario, name), 'utf8');
  const lines = text.trim().split(/\r?\n/);
  const headers = splitCsvLine(lines[0]!);
  return lines.slice(1).map((line) => {
    const cells = splitCsvLine(line);
    return Object.fromEntries(headers.map((h, i) => [h, cells[i] ?? '']));
  });
}

function metric(run: ReturnType<typeof createRun>, key: string): string {
  return run.findings?.metrics.find((m) => m.key === key)?.value ?? '';
}

test('pack lengkap: jumlah baris tiap skenario', () => {
  const keluhan = loadPackDataset('keluhan-toko-online');
  assert.equal(keluhan.kind, 'keluhan');
  if (keluhan.kind === 'keluhan') {
    assert.equal(keluhan.orders.length, 40);
    assert.equal(keluhan.complaints.length, 10);
  }
  const katering = loadPackDataset('chat-katering');
  if (katering.kind === 'katering') {
    assert.equal(katering.catalog.length, 15);
    assert.equal(katering.chats.length, 4);
    assert.equal(katering.production.Jumat?.capacity, 120);
  }
  const salon = loadPackDataset('reservasi-salon');
  if (salon.kind === 'salon') {
    assert.equal(salon.requests.length, 5);
    assert.ok(salon.schedule.length >= 100, `jadwal seminggu penuh, dapat ${salon.schedule.length}`);
  }
  const ulasan = loadPackDataset('ulasan-kedai-kopi');
  if (ulasan.kind === 'ulasan') assert.equal(ulasan.reviews.length, 60);
  const sdm = loadPackDataset('tanya-sdm');
  if (sdm.kind === 'sdm') {
    assert.equal(sdm.sections.length, 4);
    assert.equal(sdm.questions.length, 6);
  }
  const pengadaan = loadPackDataset('pengadaan-restoran');
  if (pengadaan.kind === 'pengadaan') {
    assert.equal(pengadaan.receipts.reduce((s, r) => s + r.qtyDiterima, 0), 95);
    assert.equal(pengadaan.invoice.total, pengadaan.invoice.qty * pengadaan.invoice.hargaSatuan);
  }
});

test('keluhan: hitungan terlambat sama dengan hitung manual dari orders.csv', () => {
  const rows = readPackCsv('keluhan-toko-online', 'orders.csv');
  const asOf = rows.map((r) => r.tgl_status).sort().at(-1)!;
  const manualLate = rows.filter(
    (r) => !/terkirim|diterima|selesai/i.test(r.status_terakhir) && asOf > r.tgl_janji_kirim,
  ).length;
  const ds = loadPackDataset('keluhan-toko-online');
  assert.equal(ds.kind, 'keluhan');
  if (ds.kind !== 'keluhan') return;
  const check = keluhanCheck(ds, 'id');
  assert.equal(Number(metricLike(check, 'terlambat')), manualLate);
  assert.equal(Number(metricLike(check, 'total_order')), rows.length);
  function metricLike(c: ReturnType<typeof keluhanCheck>, key: string): string {
    return c.findings.metrics.find((m) => m.key === key)?.value ?? '';
  }
});

test('mutasi data mengubah temuan: satu order jadi terkirim menurunkan jumlah terlambat', () => {
  const store = createStore();
  const before = createRun(store, 'keluhan-toko-online');
  const lateBefore = Number(metric(before, 'terlambat'));
  const ds = structuredClone(loadPackDataset('keluhan-toko-online')) as Extract<ScenarioDataset, { kind: 'keluhan' }>;
  const target = ds.orders.find((o) => o.orderId === '842')!;
  // Hanya status yang berubah; tgl_status dibiarkan agar tanggal acuan (max
  // tgl_status) tidak ikut bergeser dan efek mutasi terisolasi ke satu baris.
  target.statusTerakhir = 'terkirim';
  const after = createRun(store, 'keluhan-toko-online', { dataset: ds, source: 'pack' });
  assert.equal(Number(metric(after, 'terlambat')), lateBefore - 1);
  assert.match(after.draft?.text ?? '', /diterima/);
});

test('katering pack: total chat pertama Rp1.800.000, baris bermasalah terdeteksi dari slot_produksi', () => {
  const run = createRun(createStore(), 'chat-katering');
  assert.equal(metric(run, 'total'), 'Rp1.800.000');
  assert.equal(run.findings?.rows.length, 4);
  const statuses = (run.findings?.rows ?? []).map((r) => r.status ?? '');
  assert.ok(statuses.some((s) => s.includes('Sisa produksi Sabtu')), statuses.join(' | '));
  assert.ok(statuses.some((s) => s.includes('Di bawah minimum')), statuses.join(' | '));
});

test('salon pack: permintaan pertama bentrok, usulan Sabtu 11.00 dan 14.00; permintaan ketiga tersedia', () => {
  const run = createRun(createStore(), 'reservasi-salon');
  assert.deepEqual(run.draft?.slotOptions?.map((o) => o.label), ['Sabtu 11.00', 'Sabtu 14.00']);
  assert.equal(metric(run, 'permintaan'), '5');
  assert.equal(run.findings?.rows[0]?.status, 'Bentrok');
  assert.equal(run.findings?.rows[2]?.status, 'Tersedia');
});

test('pengadaan pack: selisih dan variansi dihitung dari dokumen', () => {
  const run = createRun(createStore(), 'pengadaan-restoran');
  assert.equal(run.draft?.meta?.gap, 2925000);
  assert.equal(metric(run, 'variansi'), '2.6% (batas 2%)');
  assert.equal(metric(run, 'selisih'), 'Rp2.925.000');
});

test('ulasan pack: tema tunggu dan rata-rata sama dengan hitung manual dari ulasan.csv', () => {
  const rows = readPackCsv('ulasan-kedai-kopi', 'ulasan.csv');
  const manualTunggu = rows.filter((r) => /antre|antri|ngantri|tunggu|nunggu|lama|lambat/i.test(r.teks)).length;
  const manualAvg = (rows.reduce((s, r) => s + Number(r.rating), 0) / rows.length).toFixed(1);
  const run = createRun(createStore(), 'ulasan-kedai-kopi');
  assert.equal(metric(run, 'total'), '60');
  assert.equal(metric(run, 'tema_tunggu'), String(manualTunggu));
  assert.equal(metric(run, 'rata_rata'), manualAvg);
  assert.match(run.draft?.text ?? '', /60 ulasan/);
});

test('sdm pack: 5 pertanyaan terjawab dengan bab, 1 abstain (parkir), draf menyebut bab sumber', () => {
  const run = createRun(createStore(), 'tanya-sdm');
  assert.equal(metric(run, 'terjawab'), '5');
  assert.equal(metric(run, 'belum_ada'), '1');
  assert.match(String(run.draft?.meta?.sectionTitle ?? ''), /Cuti/);
  assert.match(run.draft?.text ?? '', /Cuti tahunan/);
  const parkir = run.findings?.rows.find((r) => (r.pertanyaan ?? '').includes('parkir'));
  assert.match(parkir?.bagian ?? '', /Tidak ditemukan/);
});

/* ------------------------------ HTTP ------------------------------ */

let demo: ReturnType<typeof createDemoServer>;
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

async function req(method: string, path: string, body?: unknown): Promise<{ status: number; json: Record<string, unknown>; text: string }> {
  const res = await fetch(`${base}${path}`, {
    method,
    headers: body === undefined ? undefined : { 'Content-Type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await res.text();
  let json: Record<string, unknown> = {};
  try { json = JSON.parse(text) as Record<string, unknown>; } catch { /* unduhan teks */ }
  return { status: res.status, json, text };
}

test('GET /packs: enam pack dengan ringkasan baris dan kolom', async () => {
  const res = await req('GET', '/api/demo/packs');
  assert.equal(res.status, 200);
  const packs = res.json.packs as Array<Record<string, unknown>>;
  assert.equal(packs.length, 6);
  const keluhan = packs.find((p) => p.scenarioId === 'keluhan-toko-online')!;
  assert.ok(Number(keluhan.totalRows) >= 50);
  const ordersFile = (keluhan.files as Array<Record<string, unknown>>).find((f) => f.name === 'orders.csv')!;
  assert.ok((ordersFile.columns as string[]).includes('order_id'));
  assert.equal(ordersFile.totalRows, 40);
});

test('upload CSV buruk: error ramah menyebut kolom yang kurang dan yang terbaca', async () => {
  const res = await req('POST', '/api/demo/runs', {
    scenarioId: 'keluhan-toko-online', lang: 'id', source: 'upload',
    files: [{ name: 'orders.csv', content: 'foo,bar\n1,2\n3,4\n' }],
  });
  assert.equal(res.status, 400);
  const message = (res.json.error as Record<string, unknown>).message as string;
  assert.match(message, /Kolom wajib belum ada/);
  assert.match(message, /order_id/);
  assert.match(message, /foo/);
});

test('upload CSV baik: temuan dihitung dari file pengunjung, bukan pack', async () => {
  const csv = [
    'order_id,pelanggan,barang,tgl_order,tgl_janji_kirim,status_terakhir,tgl_status,kurir,kota',
    'U1,Test Satu,Barang A,2026-12-01,2026-12-03,dalam perjalanan,2026-12-02,JNE,Bandung',
    'U2,Test Dua,Barang B,2026-12-01,2026-12-05,terkirim,2026-12-04,SiCepat,Jakarta',
    'U3,Test Tiga,Barang C,2026-12-02,2026-12-04,diproses,2026-12-06,J&T,Depok',
  ].join('\n');
  const res = await req('POST', '/api/demo/runs', {
    scenarioId: 'keluhan-toko-online', lang: 'id', source: 'upload',
    files: [{ name: 'orders.csv', content: csv }],
  });
  assert.equal(res.status, 201);
  const findings = res.json.findings as Record<string, unknown>;
  const metrics = findings.metrics as Array<{ key: string; value: string }>;
  assert.equal(metrics.find((m) => m.key === 'total_order')?.value, '3');
  assert.equal(metrics.find((m) => m.key === 'terlambat')?.value, '2');
  // Komplain pack tidak ikut tercampur: file utama pengguna sudah ada.
  assert.equal(metrics.find((m) => m.key === 'komplain')?.value, '0');
  assert.equal(res.json.source, 'upload');
});

test('unduhan hasil: 403 sebelum approval, sesudah approve CSV berisi baris tindak lanjut', async () => {
  const created = await req('POST', '/api/demo/runs', { scenarioId: 'keluhan-toko-online', lang: 'id', source: 'pack' });
  assert.equal(created.status, 201);
  const id = String(created.json.id);

  const blocked = await req('GET', `/api/demo/runs/${id}/download?kind=csv`);
  assert.equal(blocked.status, 403);
  assert.equal((blocked.json.error as Record<string, unknown>).code, 'approval_required');

  const decided = await req('POST', `/api/demo/runs/${id}/decision`, { decision: 'approve' });
  assert.equal(decided.status, 200);
  assert.equal(decided.json.state, 'done');

  const csv = await req('GET', `/api/demo/runs/${id}/download?kind=csv`);
  assert.equal(csv.status, 200);
  assert.match(csv.text, /order_id/);
  assert.match(csv.text, /842/);

  const md = await req('GET', `/api/demo/runs/${id}/download?kind=md`);
  assert.equal(md.status, 200);
  assert.match(md.text, /keluhan-toko-online/);
});

test('preview upload buruk juga menolak dengan pesan kolom', async () => {
  const res = await req('POST', '/api/demo/preview', {
    scenarioId: 'ulasan-kedai-kopi', lang: 'id', source: 'upload',
    files: [{ name: 'ulasan.csv', content: 'kota,isi\nBandung,halo\n' }],
  });
  assert.equal(res.status, 400);
  assert.match((res.json.error as Record<string, unknown>).message as string, /rating/);
});

test('listPacks (unit): total baris keluhan = orders + komplain', () => {
  const packs = listPacks();
  const keluhan = packs.find((p) => p.scenarioId === 'keluhan-toko-online')!;
  assert.equal(keluhan.totalRows, 50);
  // applyDecision tetap terpakai di file ini untuk jalur reject tanpa efek.
  const store = createStore();
  const run = createRun(store, 'ulasan-kedai-kopi');
  const rejected = applyDecision(run, store, { decision: 'reject' });
  assert.equal(rejected.state, 'escalated');
  assert.equal(store.sentMessages.length, 0);
});
