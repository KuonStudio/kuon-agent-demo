import { test } from 'node:test';
import assert from 'node:assert/strict';
import { applyDecision, createRun } from '../src/agent.js';
import { createStore } from '../src/store.js';
import { loadPackDataset } from '../src/packs.js';
import type { ScenarioDataset } from '../src/datasets.js';

function traceTools(run: ReturnType<typeof createRun>): string[] {
  return run.trace.filter((s) => s.tool).map((s) => s.tool as string);
}

test('S1 keluhan toko online: delay → draf + rencana tiket; approve mengeksekusi keduanya', () => {
  const store = createStore();
  const run = createRun(store, 'keluhan-toko-online');
  assert.equal(run.state, 'awaiting_approval');
  assert.deepEqual(traceTools(run), ['cek_status_order', 'cek_resi', 'simpan_draf']);
  assert.match(run.draft?.text ?? '', /terlambat/);
  assert.equal(run.draft?.meta?.willCreateTicket, true);
  assert.equal(store.tickets.length, 0, 'belum ada tiket sebelum approval');

  const done = applyDecision(run, store, { decision: 'approve' });
  assert.equal(done.state, 'done');
  assert.equal(store.tickets.length, 1);
  assert.equal(store.sentMessages.length, 1);
  assert.ok(done.effects.some((e) => e.includes('TIKET-SIM')), 'efek tiket tercatat');
  assert.ok(done.audit.some((a) => a.actor === 'manusia' && a.action === 'menyetujui_draf'));
});

test('S1 cabang delivered (#843): draf penjelasan tanpa tiket, approve hanya kirim pesan', () => {
  const store = createStore();
  const run = createRun(store, 'keluhan-toko-online', { orderId: '843' });
  assert.equal(run.draft?.meta?.willCreateTicket, false);
  assert.match(run.draft?.text ?? '', /diterima/);
  const done = applyDecision(run, store, { decision: 'approve' });
  assert.equal(done.state, 'done');
  assert.equal(store.tickets.length, 0);
  assert.equal(store.sentMessages.length, 1);
});

test('S1 reject: escalated tanpa efek tulis', () => {
  const store = createStore();
  const run = createRun(store, 'keluhan-toko-online');
  const done = applyDecision(run, store, { decision: 'reject' });
  assert.equal(done.state, 'escalated');
  assert.equal(store.tickets.length, 0);
  assert.equal(store.sentMessages.length, 0);
  assert.ok(done.audit.some((a) => a.actor === 'manusia' && a.action === 'menolak_dan_eskalasi'));
});

test('keputusan ganda ditolak (state bukan awaiting_approval)', () => {
  const store = createStore();
  const run = createRun(store, 'chat-katering');
  applyDecision(run, store, { decision: 'approve' });
  assert.throws(() => applyDecision(run, store, { decision: 'approve' }), /awaiting_approval|menunggu approval/);
});

test('S2 katering: katalog → hitung → slot produksi → draf penawaran editable; approve mengirim + pengingat', () => {
  const store = createStore();
  const run = createRun(store, 'chat-katering');
  assert.deepEqual(traceTools(run), ['cari_katalog', 'hitung_penawaran', 'cek_slot_produksi', 'simpan_draf']);
  assert.match(run.draft?.text ?? '', /Rp1\.800\.000/);

  const done = applyDecision(run, store, { decision: 'approve', editedDraft: 'Penawaran revisi: Rp1.800.000 untuk 40 kotak.' });
  assert.equal(done.state, 'done');
  assert.equal(store.sentMessages[0].text, 'Penawaran revisi: Rp1.800.000 untuk 40 kotak.');
  assert.ok(done.audit.some((a) => a.action === 'pengingat_tindak_lanjut'));
});

test('S2 cabang kapasitas kurang: draf memuat catatan jadwal (mutasi dataset pack)', () => {
  // Test lama memutasi seed store; kini dataset aktif yang dimutasi (clone
  // dari pack) — lebih kuat karena membuktikan cek membaca slot_produksi.json.
  const store = createStore();
  const ds = structuredClone(loadPackDataset('chat-katering')) as Extract<ScenarioDataset, { kind: 'katering' }>;
  ds.production.Jumat!.booked = 100; // sisa 20 < 40
  const run = createRun(store, 'chat-katering', { dataset: ds, source: 'pack' });
  assert.equal(run.draft?.meta?.enoughCapacity, false);
  assert.match(run.draft?.text ?? '', /perlu mengatur jadwalnya|jadwal/);
});

test('S3 salon: bentrok → cari slot → approve mem-booking slot pilihan setelah recheck', () => {
  const store = createStore();
  const run = createRun(store, 'reservasi-salon');
  assert.deepEqual(traceTools(run), ['cek_kalender', 'cari_slot_kosong', 'simpan_draf']);
  assert.equal(run.draft?.slotOptions?.length, 2);
  assert.equal(run.draft?.chosenSlotId, 'sabtu-1100');

  const done = applyDecision(run, store, { decision: 'approve', chosenSlotId: 'sabtu-1400' });
  assert.equal(done.state, 'done');
  assert.equal(store.bookings.length, 1);
  assert.equal(store.bookings[0].slotId, 'sabtu-1400');
  assert.ok(store.sentMessages.length >= 1);
});

test('S3 slot diambil sesi lain sebelum eksekusi: gagal sopan, tanpa booking', () => {
  const store = createStore();
  const run = createRun(store, 'reservasi-salon');
  store.slotHolders['sabtu-1100'] = 'Sesi lain (simulasi eksternal)';
  const done = applyDecision(run, store, { decision: 'approve' });
  assert.equal(done.state, 'failed');
  assert.match(done.error ?? '', /diambil sesi lain/);
  assert.equal(store.bookings.length, 0);
});

test('S3 reject: escalated, tidak ada booking', () => {
  const store = createStore();
  const run = createRun(store, 'reservasi-salon');
  const done = applyDecision(run, store, { decision: 'reject' });
  assert.equal(done.state, 'escalated');
  assert.equal(store.bookings.length, 0);
});

test('S4 pengadaan: temuan selisih Rp2.925.000; approve mencatat penerimaan 95 sak + revisi tagihan', () => {
  const store = createStore();
  const run = createRun(store, 'pengadaan-restoran');
  assert.deepEqual(traceTools(run), ['cocokkan_dokumen', 'simpan_draf']);
  assert.equal(run.draft?.meta?.gap, 2925000);
  assert.match(run.draft?.text ?? '', /Rp36\.575\.000/);

  const done = applyDecision(run, store, { decision: 'approve' });
  assert.equal(done.state, 'done');
  assert.equal(store.receipts.length, 1);
  assert.equal(store.receipts[0].receivedQty, 95);
  assert.equal(store.receipts[0].correctAmount, 36575000);
  assert.ok(done.effects.some((e) => e.includes('revisi')));
});

test('S4 cabang dokumen cocok: draf tanpa selisih', () => {
  const store = createStore();
  const run = createRun(store, 'pengadaan-restoran', { docsVariant: 'matched' });
  assert.equal(run.draft?.meta?.hasGap, false);
  assert.match(run.draft?.text ?? '', /cocok/);
});
