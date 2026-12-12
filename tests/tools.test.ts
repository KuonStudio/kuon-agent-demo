import { test } from 'node:test';
import assert from 'node:assert/strict';
import { getTool, TOOLS } from '../src/tools.js';
import { createStore } from '../src/store.js';
import { ApprovalRequiredError, SlotTakenError } from '../src/types.js';

function call(store: ReturnType<typeof createStore>, name: string, args: Record<string, unknown>): Record<string, unknown> {
  return getTool(name).handler({ store, run: null }, args) as Record<string, unknown>;
}

test('registry memuat 14 tool yang disyaratkan', () => {
  const names = TOOLS.map((t) => t.name).sort();
  assert.deepEqual(names, [
    'buat_booking_simulasi',
    'buat_tiket',
    'cari_katalog',
    'cari_panduan',
    'cari_slot_kosong',
    'catat_penerimaan_simulasi',
    'cek_kalender',
    'cek_resi',
    'cek_slot_produksi',
    'cek_status_order',
    'cocokkan_dokumen',
    'hitung_penawaran',
    'kirim_pesan_simulasi',
    'simpan_draf',
  ]);
});

test('cek_resi: cabang delay (#842) berbeda dari cabang delivered (#843)', () => {
  const store = createStore();
  const delayed = call(store, 'cek_resi', { orderId: '842' });
  assert.equal(delayed.delayed, true);
  assert.equal(delayed.status, 'in_transit');
  assert.equal((delayed.lastScan as Record<string, unknown>).place, 'Bandung');

  const delivered = call(store, 'cek_resi', { orderId: '843' });
  assert.equal(delivered.delayed, false);
  assert.equal(delivered.status, 'delivered');
  assert.equal(delivered.signedBy, 'Budi Santoso');
});

test('hitung_penawaran: cabang di bawah minimum vs memenuhi minimum', () => {
  const store = createStore();
  const below = call(store, 'hitung_penawaran', { itemId: 'paket-a', qty: 20 });
  assert.equal(below.meetsMinimum, false);
  const above = call(store, 'hitung_penawaran', { itemId: 'paket-a', qty: 40 });
  assert.equal(above.meetsMinimum, true);
  assert.equal(above.subtotal, 1800000);
});

test('cek_kalender + cari_slot_kosong: 10.00 bentrok, tawaran 11.00 dan 14.00', () => {
  const store = createStore();
  const check = call(store, 'cek_kalender', { staff: 'Rani', dateLabel: 'Sabtu', timeLabel: '10.00' });
  assert.equal(check.busy, true);
  const free = call(store, 'cari_slot_kosong', { staff: 'Rani', durationMin: 45, limit: 2 });
  const labels = (free.slots as Array<Record<string, unknown>>).map((s) => s.label);
  assert.deepEqual(labels, ['Sabtu 11.00', 'Sabtu 14.00']);
});

test('cari_panduan menemukan Bab 4 untuk pertanyaan cuti', () => {
  const store = createStore();
  const result = call(store, 'cari_panduan', { query: 'Kalau mau cuti bulan depan, formulir apa?' });
  const sections = result.sections as Array<Record<string, unknown>>;
  assert.equal(sections.length, 1);
  assert.match(String(sections[0].title), /Bab 4/);
});

test('cocokkan_dokumen: selisih Rp2.925.000 dan variansi 2,6% melebihi toleransi 2%', () => {
  const store = createStore();
  const r = call(store, 'cocokkan_dokumen', { docSetId: 'mismatch' });
  assert.equal(r.receivedQty, 95);
  assert.equal(r.correctAmount, 36575000);
  assert.equal(r.billedAmount, 39500000);
  assert.equal(r.gap, 2925000);
  assert.equal(r.priceVariancePct, 2.6);
  assert.equal(r.exceedsTolerance, true);
  assert.equal(r.hasGap, true);

  const matched = call(store, 'cocokkan_dokumen', { docSetId: 'matched' });
  assert.equal(matched.hasGap, false);
  assert.equal(matched.gap, 0);
});

test('write-tool tanpa approval ditolak (konteks MCP langsung)', () => {
  const store = createStore();
  assert.throws(
    () => call(store, 'kirim_pesan_simulasi', { channel: 'email', to: 'x@contoh.id', text: 'halo' }),
    ApprovalRequiredError,
  );
  assert.throws(() => call(store, 'buat_tiket', { title: 't', detail: 'd', to: 'Kurir' }), ApprovalRequiredError);
  assert.equal(store.sentMessages.length, 0);
  assert.equal(store.tickets.length, 0);
});

test('buat_booking_simulasi gagal sopan bila slot sudah diambil', () => {
  const store = createStore();
  store.slotHolders['sabtu-1100'] = 'Sesi lain (simulasi eksternal)';
  const fakeApprovedRun = { state: 'executing' } as never;
  assert.throws(
    () =>
      getTool('buat_booking_simulasi').handler(
        { store, run: fakeApprovedRun },
        { slotId: 'sabtu-1100', customer: 'Pelanggan', service: 'Potong rambut' },
      ),
    SlotTakenError,
  );
  assert.equal(store.bookings.length, 0);
});

test('cek_slot_produksi Jumat: sisa 60 kotak', () => {
  const store = createStore();
  const r = call(store, 'cek_slot_produksi', { day: 'Jumat' });
  assert.equal(r.remainingBoxes, 60);
});
