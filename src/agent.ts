import { randomUUID } from 'node:crypto';
import { getTool, TOOLS, type ToolCtx } from './tools.js';
import {
  InvalidStateError,
  type Actor,
  type Lang,
  type Run,
  type RunOptions,
  type ScenarioMeta,
} from './types.js';
import type { Store } from './store.js';
import { formatTimeMin, type ScenarioDataset } from './datasets.js';
import { tryLoadPackDataset } from './packs.js';
import {
  kateringCheck,
  keluhanCheck,
  pengadaanCheck,
  salonCheck,
  sdmCheck,
  ulasanCheck,
} from './checks.js';

/**
 * Agent loop demo berbasis state machine eksplisit:
 * intake → checking → drafting → awaiting_approval → executing → done | escalated
 * (failed khusus untuk booking yang slotnya diambil sesi lain saat eksekusi).
 *
 * Setiap run memakai dataset aktif (pack contoh lengkap atau upload
 * pengunjung). Langkah checking menjalankan fungsi cek atas dataset itu;
 * angka temuan ditulis ke trace dan findings run. Awareness cabang draf
 * mengikuti hasil cek. Write-tool ditolak registry bila run belum executing.
 */

export const SCENARIO_META: ScenarioMeta[] = [
  {
    id: 'keluhan-toko-online',
    title: { id: 'Keluhan toko online', en: 'Online store complaint' },
    team: { id: 'Layanan pelanggan · Toko online', en: 'Customer support · Online store' },
    source: { id: 'orders.csv + komplain.txt', en: 'orders.csv + complaints.txt' },
    input: {
      id: '“Pesanan #842 seharusnya tiba kemarin. Paket saya di mana?”',
      en: '“Order #842 was due yesterday. Where is my package?”',
    },
  },
  {
    id: 'chat-katering',
    title: { id: 'Chat penjualan katering', en: 'Catering sales chat' },
    team: { id: 'Penjualan · Katering', en: 'Sales · Catering' },
    source: { id: 'katalog.csv + chat.txt + slot produksi', en: 'catalog.csv + chat.txt + production slots' },
    input: {
      id: '“Berapa harga 40 nasi kotak untuk Jumat?”',
      en: '“How much for 40 boxed lunches this Friday?”',
    },
  },
  {
    id: 'reservasi-salon',
    title: { id: 'Reservasi salon', en: 'Salon booking' },
    team: { id: 'Reservasi · Salon', en: 'Bookings · Hair salon' },
    source: { id: 'jadwal.json + requests.csv', en: 'schedule.json + requests.csv' },
    input: {
      id: '“Saya mau potong rambut dengan Rani hari Sabtu pukul 10.00.”',
      en: '“I would like a haircut with Rani this Saturday at 10 am.”',
    },
  },
  {
    id: 'pengadaan-restoran',
    title: { id: 'Pengadaan restoran', en: 'Restaurant procurement' },
    team: { id: 'Pengadaan · Restoran', en: 'Procurement · Restaurant' },
    source: { id: 'po.json + surat jalan + invoice', en: 'po.json + delivery note + invoice' },
    input: {
      id: 'Pemasok menagih Rp39.500.000 untuk 100 sak beras premium ukuran 25 kg.',
      en: 'The supplier billed Rp39,500,000 for 100 sacks of premium rice, 25 kg each.',
    },
  },
  {
    id: 'ulasan-kedai-kopi',
    title: { id: 'Ulasan kedai kopi', en: 'Coffee shop reviews' },
    team: { id: 'Pemasaran · Kedai kopi', en: 'Marketing · Coffee shops' },
    source: { id: 'ulasan.csv (60 baris)', en: 'reviews.csv (60 rows)' },
    input: {
      id: 'Tim ingin tahu apa yang paling sering pelanggan keluhkan selama sepekan terakhir.',
      en: 'The team wants to know what customers complained about most last week.',
    },
  },
  {
    id: 'tanya-sdm',
    title: { id: 'Tanya SDM', en: 'HR questions' },
    team: { id: 'SDM · Karyawan baru', en: 'HR · New hires' },
    source: { id: 'panduan.md + pertanyaan.txt', en: 'guide.md + questions.txt' },
    input: {
      id: '“Kalau mau cuti bulan depan, saya harus mengisi formulir apa?”',
      en: '“Which form do I need to take time off next month?”',
    },
  },
];

function now(): string {
  return new Date().toISOString();
}

function rec(value: unknown): Record<string, unknown> {
  return value as Record<string, unknown>;
}

function traceNote(run: Run, actor: Actor, summary: string, status: 'done' | 'error' = 'done'): void {
  run.trace.push({ seq: run.trace.length + 1, ts: now(), phase: run.state, actor, summary, status });
}

function audit(run: Run, actor: Actor, action: string, summary: string): void {
  run.audit.push({ ts: now(), actor, action, summary });
}

export function callTool(
  run: Run,
  store: Store,
  toolName: string,
  args: Record<string, unknown>,
  summarize: (result: Record<string, unknown>) => string,
): Record<string, unknown> {
  const tool = getTool(toolName);
  const stepSeq = run.trace.length + 1;
  const ts = now();
  try {
    const result = rec(tool.handler({ store, run, dataset: run.dataset } satisfies ToolCtx, args));
    run.trace.push({
      seq: stepSeq, ts, phase: run.state, actor: 'agen',
      tool: toolName, args, summary: summarize(result), detail: result, status: 'done',
    });
    return result;
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    run.trace.push({ seq: stepSeq, ts, phase: run.state, actor: 'agen', tool: toolName, args, summary: message, status: 'error' });
    throw err;
  }
}

export function callToolStandalone(store: Store, run: Run | null, toolName: string, args: Record<string, unknown>): unknown {
  const tool = getTool(toolName);
  return tool.handler({ store, run, dataset: run?.dataset } satisfies ToolCtx, args);
}

function daysLate(janji: string, asOf: string): number {
  const diff = Date.parse(`${asOf}T00:00:00Z`) - Date.parse(`${janji}T00:00:00Z`);
  return Number.isFinite(diff) ? Math.max(0, Math.round(diff / 86_400_000)) : 0;
}

/** Dataset dari seed store lama — hanya dipakai bila pack tidak tersedia (uji unit lama). */
export function deriveDatasetFromStore(store: Store, scenarioId: string, opts: RunOptions): ScenarioDataset {
  switch (scenarioId) {
    case 'keluhan-toko-online': {
      const statusMap: Record<string, string> = { in_transit: 'dalam perjalanan', delivered: 'terkirim', processing: 'diproses' };
      return {
        kind: 'keluhan',
        orders: Object.values(store.orders).map((o) => ({
          orderId: o.orderId, pelanggan: o.customer, barang: o.item,
          tglOrder: '2026-12-07', tglJanjiKirim: o.delayed ? '2026-12-10' : o.status === 'delivered' ? '2026-12-11' : '2026-12-14',
          statusTerakhir: statusMap[o.status] ?? o.status, tglStatus: '2026-12-11',
          kurir: 'JNE', kota: o.lastScan?.place ?? 'Jakarta',
        })),
        complaints: [{ orderId: opts.orderId ?? '842', text: 'Komplain pelanggan (seed store).' }],
      };
    }
    case 'chat-katering':
      return {
        kind: 'katering',
        catalog: store.catalog.map((c) => ({ id: c.id, nama: c.name, harga: c.priceIdr, minOrder: c.minQty, satuan: c.unit })),
        chats: ['Halo, berapa harga 40 nasi kotak untuk Jumat?'],
        production: Object.fromEntries(Object.entries(store.production).map(([day, p]) => [day, { capacity: p.capacityBoxes, booked: p.bookedBoxes }])),
      };
    case 'reservasi-salon':
      return {
        kind: 'salon',
        schedule: store.calendar.map((s) => ({
          id: s.id, staff: s.staff, hari: s.label.split(' ')[0] ?? 'Sabtu', tanggal: '',
          startMin: s.startMin, durationMin: s.durationMin, status: s.seedStatus, holder: s.seedHolder ?? '',
        })),
        requests: [{ nama: 'Pelanggan formulir reservasi', staf: 'Rani', hari: 'Sabtu', tanggal: '', jamMin: 600, durasiMenit: 45, layanan: 'Potong rambut' }],
      };
    case 'pengadaan-restoran': {
      const doc = store.documents[opts.docsVariant ?? 'mismatch'] ?? store.documents.mismatch!;
      return {
        kind: 'pengadaan',
        po: { id: doc.poId, supplier: doc.supplier, item: doc.item, qty: doc.orderedQty, hargaSatuan: doc.agreedUnitPrice, tanggal: '' },
        sj: { id: doc.sjId, poId: doc.poId, item: doc.item, qtyDiterima: doc.receivedQty, tanggal: '' },
        invoice: { id: doc.invoiceId, poId: doc.poId, supplier: doc.supplier, item: doc.item, qty: doc.billedQty, hargaSatuan: doc.billedUnitPrice, total: doc.billedQty * doc.billedUnitPrice, tanggal: '' },
        receipts: [],
      };
    }
    case 'ulasan-kedai-kopi':
      return { kind: 'ulasan', reviews: [] };
    case 'tanya-sdm':
      return {
        kind: 'sdm',
        guideText: store.handbook.map((h) => `## ${h.title}\n${h.summary}`).join('\n\n'),
        sections: store.handbook.map((h) => ({ id: h.id, title: h.title, body: h.summary })),
        questions: ['Kalau mau cuti bulan depan, saya harus mengisi formulir apa?'],
      };
    default:
      throw new Error(`Skenario "${scenarioId}" tidak dikenal. Pilihan: ${SCENARIO_META.map((s) => s.id).join(', ')}.`);
  }
}

function resolveDataset(store: Store, scenarioId: string, opts: RunOptions): { dataset: ScenarioDataset; source: 'pack' | 'upload' | 'store' } {
  if (opts.dataset) return { dataset: opts.dataset, source: opts.source ?? 'upload' };
  if (scenarioId === 'pengadaan-restoran' && opts.docsVariant === 'matched') {
    return { dataset: deriveDatasetFromStore(store, scenarioId, opts), source: 'store' };
  }
  const pack = tryLoadPackDataset(scenarioId);
  if (pack) return { dataset: pack, source: 'pack' };
  return { dataset: deriveDatasetFromStore(store, scenarioId, opts), source: 'store' };
}

function newRun(scenarioId: string, lang: Lang, dataset: ScenarioDataset, source: 'pack' | 'upload' | 'store'): Run {
  return {
    id: `run-${randomUUID().slice(0, 8)}`,
    scenarioId, lang, state: 'intake', createdAt: now(),
    trace: [], audit: [], draft: null, effects: [], observations: {},
    dataset, source,
  };
}

function toAwaiting(run: Run, lang: Lang): void {
  run.state = 'awaiting_approval';
  traceNote(run, 'sistem', lang === 'id'
    ? 'Agen berhenti di titik keputusan. Draf menunggu persetujuan manusia; belum ada aksi yang dieksekusi.'
    : 'The agent stops at the decision point. The draft waits for human approval; nothing has been executed yet.');
  audit(run, 'agen', 'draf_siap', lang === 'id' ? 'Draf aksi siap dan menunggu keputusan manusia.' : 'Action draft is ready and waits for a human decision.');
}

function slotOptionsFrom(result: Record<string, unknown>): Array<{ id: string; label: string }> {
  const slots = result.slots as Array<Record<string, unknown>>;
  return slots.map((s) => ({ id: String(s.id), label: String(s.label) }));
}

/* ---------------------------------- S1 ---------------------------------- */

function runTokoOnline(run: Run, store: Store, opts: RunOptions): void {
  const lang = run.lang;
  if (run.dataset?.kind !== 'keluhan') throw new Error('Dataset keluhan tidak tersedia untuk run ini.');
  const ds = run.dataset;
  const target = opts.orderId ?? (ds.complaints.length ? ds.complaints[0].orderId ?? '-' : undefined);
  const check = keluhanCheck(ds, lang, { orderId: target });
  run.findings = check.findings;
  if (target && target !== check.primary?.orderId) {
    const row = run.findings.rows.find(r => r.order_id === target);
    if (!row?.draf) throw new Error(`Pesanan #${target} tidak ditemukan. Periksa kembali nomornya.`);
    run.rowIndex = opts.rowIndex ?? run.findings.rows.indexOf(row);
    traceNote(run, 'agen', lang === 'id' ? 'Nomor pesanan tidak cocok dengan data. Minta detail tambahan.' : 'No matching order. Ask for details.');
    run.state = 'drafting';
    callTool(run, store, 'simpan_draf', { kind: 'balasan-email', text: row.draf }, () => lang === 'id' ? 'Draf klarifikasi disimpan.' : 'Clarification draft saved.');
    run.draft = { kind: 'balasan-email', text: row.draf, meta: { orderId: target, willCreateTicket: false } };
    toAwaiting(run, lang);
    return;
  }
  if (!check.primary) throw new Error('Dataset aktif tidak punya order yang bisa dicek. Periksa isi orders.csv lalu coba lagi.');
  const orderId = check.primary.orderId;
  const rowIndex = run.findings.rows.findIndex(r => r.order_id === orderId);
  if (rowIndex >= 0) run.rowIndex = opts.rowIndex ?? rowIndex;
  traceNote(run, 'agen', lang === 'id'
    ? `Menerima ${ds.orders.length} pesanan dan ${ds.complaints.length} keluhan. Memeriksa pesanan #${orderId}.`
    : `Received ${ds.orders.length} orders and ${ds.complaints.length} complaints. Checking order #${orderId}.`);

  run.state = 'checking';
  const status = callTool(run, store, 'cek_status_order', { orderId }, (r) =>
    lang === 'id'
      ? `Status pesanan #${orderId}: ${String(r.rawStatus ?? r.status)}${r.delayed ? ' (terlambat dari janji)' : ''}.`
      : `Order #${orderId} status: ${String(r.rawStatus ?? r.status)}${r.delayed ? ' (past its promised date)' : ''}.`);
  run.observations.statusOrder = status;

  const resi = callTool(run, store, 'cek_resi', { orderId }, (r) => {
    const scan = rec(r.lastScan ?? null);
    return lang === 'id'
      ? r.delayed
        ? `Resi ${String(r.kurir ?? '-')}: scan/status terakhir ${String(scan.place ?? '-')} ${String(scan.when ?? '-')}, janji kirim ${String(r.eta ?? '-')}.`
        : `Resi: ${String(r.rawStatus ?? r.status)}, status terakhir ${String(scan.place ?? '-')} ${String(scan.when ?? '-')}.`
      : r.delayed
        ? `Tracking ${String(r.kurir ?? '-')}: last scan ${String(scan.place ?? '-')} ${String(scan.when ?? '-')}, promised ${String(r.eta ?? '-')}.`
        : `Tracking: ${String(r.rawStatus ?? r.status)}, last scan ${String(scan.place ?? '-')} ${String(scan.when ?? '-')}.`;
  });
  run.observations.resi = resi;
  traceNote(run, 'agen', lang === 'id'
    ? `Hitung tanggal: ${check.lateCount} dari ${ds.orders.length} order melewati tgl janji per ${check.asOf}; ${check.deliveredCount} sudah terkirim.`
    : `Date math: ${check.lateCount} of ${ds.orders.length} orders are past their promised date as of ${check.asOf}; ${check.deliveredCount} delivered.`);

  run.state = 'drafting';
  const o = check.primary;
  const delivered = String(status.status) === 'delivered';
  const delayed = check.willCreateTicket;
  const text = lang === 'id'
    ? delivered
      ? `Kabar baik: pesanan #${orderId} (${o.barang}) sudah diterima (status terakhir ${o.tglStatus || '-'}). Terima kasih sudah berbelanja di toko kami.`
      : delayed
        ? `Maaf, paket Anda terlambat ${daysLate(o.tglJanjiKirim, check.asOf)} hari dari janji kirim ${o.tglJanjiKirim}. Kami membuka laporan ke kurir (${o.kurir}) untuk meminta pengecekan dan akan memberi kabar terbaru hari ini.`
        : `Pesanan #${orderId} (${o.barang}) sedang berstatus ${o.statusTerakhir} (janji kirim ${o.tglJanjiKirim || '-'}). Terima kasih sudah menunggu; kami kabari lagi lewat email setelah ada perubahan.`
    : delivered
      ? `Good news: order #${orderId} (${o.barang}) has been delivered (last status ${o.tglStatus || '-'}). Thank you for shopping with us.`
      : delayed
        ? `Sorry, your parcel is ${daysLate(o.tglJanjiKirim, check.asOf)} day(s) late against its ${o.tglJanjiKirim} promised date. We are opening a ticket with the courier (${o.kurir}) to request a check and will update you today.`
        : `Order #${orderId} (${o.barang}) is currently "${o.statusTerakhir}" (promised by ${o.tglJanjiKirim || '-'}). Thank you for waiting; we will email you once it moves.`;

  const saved = callTool(run, store, 'simpan_draf', { kind: 'balasan-email', text }, (r) =>
    lang === 'id' ? `Draf balasan disimpan (${String(r.draftId)}).` : `Reply draft saved (${String(r.draftId)}).`);
  run.observations.draf = saved;
  run.draft = {
    kind: 'balasan-email', text,
    meta: { orderId, willCreateTicket: check.willCreateTicket, customer: o.pelanggan, kurir: o.kurir, kota: o.kota, barang: o.barang, tglStatus: o.tglStatus },
  };
  toAwaiting(run, lang);
}

function executeTokoOnline(run: Run, store: Store): void {
  const lang = run.lang;
  const meta = run.draft?.meta ?? {};
  const orderId = String(meta.orderId ?? '');
  if (meta.willCreateTicket === true) {
    const ticket = callTool(run, store, 'buat_tiket', {
      title: lang === 'id' ? `Cek paket #${orderId} terlambat (${String(meta.kurir ?? 'kurir')}, ${String(meta.kota ?? '-')})` : `Check delayed parcel #${orderId}`,
      detail: lang === 'id'
        ? `Pelanggan ${String(meta.customer ?? '')} menunggu. Barang: ${String(meta.barang ?? '-')}; kota: ${String(meta.kota ?? '-')}; status terakhir tercatat. Mohon kabar estimasi tiba terbaru.`
        : `Customer ${String(meta.customer ?? '')} is waiting. Item: ${String(meta.barang ?? '-')}; city: ${String(meta.kota ?? '-')}. Please send a fresh delivery estimate.`,
      to: `Kurir — ${String(meta.kurir ?? 'simulasi')}`,
    }, (r) => (lang === 'id' ? `Tiket kurir dibuat: ${String(r.ticketId)} (simulasi).` : `Courier ticket created: ${String(r.ticketId)} (simulated).`));
    run.effects.push(`${String(ticket.ticketId)} — tiket kurir untuk pesanan #${orderId} (simulasi)`);
    audit(run, 'agen', 'buat_tiket', `Tiket ${String(ticket.ticketId)} dibuka ke kurir untuk pesanan #${orderId} (simulasi).`);
  }
  const sent = callTool(run, store, 'kirim_pesan_simulasi', {
    channel: 'email', to: 'pelanggan@contoh.id', text: run.draft?.text ?? '',
  }, (r) => (lang === 'id' ? `Balasan email “terkirim” sebagai pesan simulasi ${String(r.messageId)}.` : `Email reply “sent” as simulated message ${String(r.messageId)}.`));
  run.effects.push(`${String(sent.messageId)} — balasan email ke pelanggan (simulasi)`);
  audit(run, 'agen', 'kirim_pesan_simulasi', `Balasan untuk pesanan #${orderId} dikirim sebagai simulasi (${String(sent.messageId)}).`);
}

/* ---------------------------------- S2 ---------------------------------- */

function runKatering(run: Run, store: Store): void {
  const lang = run.lang;
  if (run.dataset?.kind !== 'katering') throw new Error('Dataset katering tidak tersedia untuk run ini.');
  const ds = run.dataset;
  const check = kateringCheck(ds, lang, run.rowIndex);
  run.findings = check.findings;
  const primary = check.primary;
  traceNote(run, 'agen', lang === 'id'
    ? `Menerima ${ds.chats.length} chat pelanggan. Chat terpilih: “${primary.text.slice(0, 90)}”`
    : `Received ${ds.chats.length} customer chats. Selected chat: “${primary.text.slice(0, 90)}”`);

  run.state = 'checking';
  if (!primary.item || primary.qty === null) {
    traceNote(run, 'agen', lang === 'id'
      ? `Chat terpilih belum bisa dihitung: menu cocok katalog = ${primary.item ? 'ada' : 'tidak ada'}, jumlah terbaca = ${primary.qty ?? 'tidak'}. Draf akan meminta klarifikasi.`
      : `Selected chat cannot be priced yet: catalog match = ${primary.item ? 'yes' : 'none'}, quantity read = ${primary.qty ?? 'no'}. The draft will ask for clarification.`);
    run.state = 'drafting';
    const text = lang === 'id'
      ? 'Halo, terima kasih sudah menghubungi kami. Boleh sebutkan menu yang diinginkan dan jumlahnya (mis. “40 nasi kotak”), serta hari pengirimannya? Setelah itu kami hitung estimasi harganya dari katalog.'
      : 'Hi, thanks for contacting us. Could you tell us the menu and quantity you need (e.g. “40 boxed lunches”) and the delivery day? Then we will price it from our catalog.';
    callTool(run, store, 'simpan_draf', { kind: 'penawaran-whatsapp', text }, () =>
      lang === 'id' ? 'Draf klarifikasi disimpan.' : 'Clarification draft saved.');
    run.draft = { kind: 'penawaran-whatsapp', text, meta: { needsClarification: true } };
    toAwaiting(run, lang);
    return;
  }

  const katalog = callTool(run, store, 'cari_katalog', { query: primary.item.nama.split(/\s+/).slice(0, 3).join(' ') }, (r) => {
    const items = r.items as Array<Record<string, unknown>>;
    return lang === 'id'
      ? `Katalog aktif (${ds.catalog.length} menu) menemukan ${items.length} menu untuk kata kunci: ${items.map((i) => `${String(i.name)} (${String(i.priceIdr)})`).join('; ')}.`
      : `Active catalog (${ds.catalog.length} items) found ${items.length} matches: ${items.map((i) => `${String(i.name)} (${String(i.priceIdr)})`).join('; ')}.`;
  });
  run.observations.katalog = katalog;
  const chosen = primary.item;

  const hitung = callTool(run, store, 'hitung_penawaran', { itemId: chosen.id, qty: primary.qty }, (r) =>
    lang === 'id'
      ? `Estimasi ${String(r.qty)} × ${String(r.unitPriceLabel)} = ${String(r.subtotalLabel)}; memenuhi minimum: ${r.meetsMinimum ? 'ya' : 'belum'}.`
      : `Estimate ${String(r.qty)} × ${String(r.unitPriceLabel)} = ${String(r.subtotalLabel)}; meets minimum: ${r.meetsMinimum ? 'yes' : 'no'}.`);
  run.observations.hitung = hitung;

  let produksi: Record<string, unknown> | null = null;
  if (primary.day) {
    produksi = callTool(run, store, 'cek_slot_produksi', { day: primary.day }, (r) =>
      lang === 'id'
        ? `Slot produksi ${String(r.day)}: kapasitas ${String(r.capacityBoxes)}, terisi ${String(r.bookedBoxes)}, sisa ${String(r.remainingBoxes)} kotak.`
        : `${String(r.day)} production: capacity ${String(r.capacityBoxes)}, booked ${String(r.bookedBoxes)}, remaining ${String(r.remainingBoxes)} boxes.`);
    run.observations.produksi = produksi;
  }
  traceNote(run, 'agen', lang === 'id'
    ? `Hitung katalog: ${primary.qty} × ${formatRupiahSafe(chosen.harga)} = ${formatRupiahSafe(check.total ?? 0)} untuk “${chosen.nama}”.`
    : `Catalog math: ${primary.qty} × ${formatRupiahSafe(chosen.harga)} = ${formatRupiahSafe(check.total ?? 0)} for “${chosen.nama}”.`);

  run.state = 'drafting';
  const meetsMinimum = check.meetsMinimum;
  const dayLabel = primary.day ?? (lang === 'id' ? 'hari yang diminta' : 'the requested day');
  const capacityNote = lang === 'id'
    ? `Halo, untuk ${primary.qty} ${chosen.satuan} ${chosen.nama} total estimasinya ${String(hitung.subtotalLabel)} (belum termasuk ongkos kirim).`
    : `Hi, the estimate for ${primary.qty} ${chosen.satuan} of ${chosen.nama} is ${String(hitung.subtotalLabel)} (before delivery).`;
  const text = check.remaining === null && meetsMinimum
    ? lang === 'id'
      ? `${capacityNote} Boleh sebutkan hari pengiriman agar kami bisa memeriksa jadwal produksi?`
      : `${capacityNote} Which delivery day should we check for production capacity?`
    : lang === 'id'
    ? check.enoughCapacity && meetsMinimum
      ? `${capacityNote} Produksi ${dayLabel} masih muat (${check.remaining} kotak tersisa). Boleh kami minta alamat pengirimannya untuk menghitung ongkir?`
      : !meetsMinimum
        ? `${capacityNote} Catatan: jumlah ini belum memenuhi pesanan minimum ${chosen.minOrder} ${chosen.satuan}. Boleh tambah jumlahnya atau pilih paket lain? Kami juga perlu alamat untuk ongkir.`
        : `${capacityNote} Catatan: sisa produksi ${dayLabel} ${check.remaining} kotak, jadi kami perlu mengatur jadwalnya dulu dengan tim dapur. Boleh kami minta alamatnya untuk menghitung ongkir?`
    : check.enoughCapacity && meetsMinimum
      ? `${capacityNote} ${dayLabel} production still fits (${check.remaining} boxes left). Could you share the delivery address so we can quote shipping?`
      : !meetsMinimum
        ? `${capacityNote} Note: this is below the ${chosen.minOrder} ${chosen.satuan} minimum. Could you increase the quantity or pick another set? We also need the address for shipping.`
        : `${capacityNote} Note: ${dayLabel} production has ${check.remaining} boxes left, so we need to arrange timing with the kitchen first. Could you share the address for a shipping quote?`;

  const saved = callTool(run, store, 'simpan_draf', { kind: 'penawaran-whatsapp', text }, () =>
    lang === 'id' ? 'Draf penawaran disimpan.' : 'Quote draft saved.');
  run.observations.draf = saved;
  run.draft = {
    kind: 'penawaran-whatsapp', text,
    meta: { itemId: chosen.id, itemName: chosen.nama, qty: primary.qty, day: primary.day, subtotal: check.total, meetsMinimum, enoughCapacity: check.enoughCapacity },
  };
  toAwaiting(run, lang);
}

function formatRupiahSafe(n: number): string {
  return `Rp${n.toLocaleString('id-ID')}`;
}

function executeKatering(run: Run, store: Store): void {
  const lang = run.lang;
  const sent = callTool(run, store, 'kirim_pesan_simulasi', {
    channel: 'whatsapp', to: 'calon-pelanggan@contoh.id', text: run.draft?.text ?? '',
  }, (r) => (lang === 'id' ? `Penawaran “terkirim” lewat WhatsApp simulasi ${String(r.messageId)}.` : `Quote “sent” via simulated WhatsApp ${String(r.messageId)}.`));
  run.effects.push(`${String(sent.messageId)} — penawaran WhatsApp terkirim (simulasi)`);
  audit(run, 'agen', 'kirim_pesan_simulasi', `Penawaran katering dikirim sebagai simulasi (${String(sent.messageId)}).`);
  const reminder = lang === 'id'
    ? 'Pengingat tindak lanjut besok pukul 09.00 tercatat untuk tim penjualan (simulasi).'
    : 'A tomorrow 09:00 follow-up reminder is recorded for the sales team (simulated).';
  traceNote(run, 'agen', reminder);
  run.effects.push(reminder);
  audit(run, 'agen', 'pengingat_tindak_lanjut', reminder);
}

/* ---------------------------------- S3 ---------------------------------- */

function runSalon(run: Run, store: Store): void {
  const lang = run.lang;
  if (run.dataset?.kind !== 'salon') throw new Error('Dataset salon tidak tersedia untuk run ini.');
  const ds = run.dataset;
  const taken = (id: string) => Boolean(store.slotHolders[id]);
  const check = salonCheck(ds, lang, taken, run.rowIndex);
  run.findings = check.findings;
  const primary = check.primary;
  if (!primary) throw new Error('Dataset aktif tidak punya permintaan reservasi. Unggah requests.csv yang berisi staf, hari, dan jam mulai.');
  const req = primary.request;
  traceNote(run, 'agen', lang === 'id'
    ? `Menerima ${ds.requests.length} permintaan reservasi dari jadwal ${ds.schedule.length} slot. ${req.nama || 'Pelanggan'} ingin ${req.layanan || 'layanan'} dengan ${req.staf} hari ${req.hari || '-'} pukul ${formatTimeMin(req.jamMin)}.`
    : `Received ${ds.requests.length} booking requests against a ${ds.schedule.length}-slot schedule. ${req.nama || 'A customer'} wants ${req.layanan || 'a service'} with ${req.staf} on ${req.hari || '-'} at ${formatTimeMin(req.jamMin)}.`);

  run.state = 'checking';
  const kalender = callTool(run, store, 'cek_kalender', { staff: req.staf, dateLabel: req.hari, timeLabel: formatTimeMin(req.jamMin) }, (r) =>
    r.busy
      ? lang === 'id'
        ? `Kalender ${req.staf}: ${String(r.label)} sudah terisi${r.holder ? ` (${String(r.holder)})` : ''}.`
        : `${req.staf}'s calendar: ${String(r.label)} is already booked${r.holder ? ` (${String(r.holder)})` : ''}.`
      : lang === 'id'
        ? `Kalender ${req.staf}: ${String(r.label)} masih kosong.`
        : `${req.staf}'s calendar: ${String(r.label)} is still free.`);
  run.observations.kalender = kalender;
  traceNote(run, 'agen', lang === 'id'
    ? `Hitung interval: ${check.conflictCount} dari ${ds.requests.length} permintaan bentrok dengan slot terisi/istirahat atau slot yang sudah diambil sesi lain.`
    : `Interval check: ${check.conflictCount} of ${ds.requests.length} requests clash with booked/blocked slots or slots taken by other sessions.`);
  const metaBase = { staff: req.staf, hari: req.hari, durationMin: req.durasiMenit, customerName: req.nama || 'Pelanggan formulir reservasi', service: req.layanan || 'Layanan salon' };

  run.state = 'drafting';
  if (primary.available) {
    const label = primary.options[0]?.label ?? String(kalender.label);
    const text = lang === 'id'
      ? `Baik, ${req.layanan || 'layanan'} dengan ${req.staf} hari ${req.hari} pukul ${formatTimeMin(req.jamMin)} masih bisa. Kami catat janji Anda setelah Anda menyetujui pesan ini.`
      : `Good news, ${req.layanan || 'the service'} with ${req.staf} on ${req.hari} at ${formatTimeMin(req.jamMin)} is still available. We will record your appointment once you approve this message.`;
    callTool(run, store, 'simpan_draf', { kind: 'konfirmasi-reservasi', text }, () => (lang === 'id' ? 'Draf konfirmasi disimpan.' : 'Confirmation draft saved.'));
    run.draft = {
      kind: 'konfirmasi-reservasi', text,
      slotOptions: [{ id: primary.options[0]?.id ?? String(kalender.slotId), label }],
      chosenSlotId: primary.options[0]?.id ?? String(kalender.slotId),
      meta: { ...metaBase, requestedFree: true },
    };
    toAwaiting(run, lang);
    return;
  }

  const kosong = callTool(run, store, 'cari_slot_kosong', { staff: req.staf, durationMin: req.durasiMenit, limit: 2, dayLabel: req.hari }, (r) => {
    const opts = slotOptionsFrom(r);
    return lang === 'id'
      ? `Slot kosong ${req.durasiMenit} menit untuk ${req.staf} hari ${req.hari}: ${opts.map((o) => o.label).join(', ') || '(tidak ada)'}.`
      : `Free ${req.durasiMenit}-minute slots for ${req.staf} on ${req.hari}: ${opts.map((o) => o.label).join(', ') || '(none)'}.`;
  });
  run.observations.slotKosong = kosong;
  const options = slotOptionsFrom(kosong);

  if (options.length === 0) {
    const text = lang === 'id'
      ? `Kami belum menemukan jadwal kosong ${req.durasiMenit} menit dengan ${req.staf} pada ${req.hari} pukul ${formatTimeMin(req.jamMin)}. Boleh kirim pilihan hari atau jam lain?`
      : `We could not find a free ${req.durasiMenit}-minute appointment with ${req.staf} on ${req.hari} at ${formatTimeMin(req.jamMin)}. Could you suggest another time or day?`;
    callTool(run, store, 'simpan_draf', { kind: 'tawaran-slot', text }, () => (lang === 'id' ? 'Draf tawaran slot disimpan.' : 'Slot offer draft saved.'));
    run.draft = { kind: 'tawaran-slot', text, slotOptions: [], meta: { ...metaBase, requestedBusy: true, noSlot: true } };
    toAwaiting(run, lang);
    return;
  }

  const text = lang === 'id'
    ? `Halo ${metaBase.customerName}, kami mengonfirmasi jadwal ${metaBase.service} dengan ${req.staf} pada ${options[0].label}.`
    : `Hi ${metaBase.customerName}, your ${metaBase.service} appointment with ${req.staf} is confirmed for ${options[0].label}.`;

  callTool(run, store, 'simpan_draf', { kind: 'tawaran-slot', text }, () => (lang === 'id' ? 'Draf tawaran slot disimpan.' : 'Slot offer draft saved.'));
  run.draft = {
    kind: 'tawaran-slot', text,
    slotOptions: options,
    chosenSlotId: options[0]?.id,
    meta: { ...metaBase, requestedBusy: true },
  };
  toAwaiting(run, lang);
}

function executeSalon(run: Run, store: Store): void {
  const lang = run.lang;
  const meta = run.draft?.meta ?? {};
  const staff = String(meta.staff ?? 'Rani');
  const durationMin = Number(meta.durationMin ?? 45);
  const hari = typeof meta.hari === 'string' ? meta.hari : undefined;
  const chosenId = run.draft?.chosenSlotId ?? '';
  const chosenLabel = run.draft?.slotOptions?.find((o) => o.id === chosenId)?.label ?? chosenId;

  if (!chosenId && meta.noSlot) {
    const sent = callTool(run, store, 'kirim_pesan_simulasi', {
      channel: 'whatsapp', to: 'pelanggan-reservasi@contoh.id', text: run.draft?.text ?? '',
    }, () => lang === 'id' ? 'Meminta pilihan jadwal lain. Tidak ada pemesanan.' : 'Requested another time. No booking made.');
    const summary = lang === 'id'
      ? `${String(sent.messageId)} — meminta jadwal lain tanpa membuat janji (simulasi)`
      : `${String(sent.messageId)} — requested another time without booking (simulation)`;
    run.effects.push(summary);
    audit(run, 'agen', 'kirim_pesan_simulasi', summary);
    return;
  }
  if (!chosenId) {
    run.state = 'failed';
    run.error = lang === 'id'
      ? 'Tidak ada slot kosong yang bisa dibooking dari draf ini. Booking tidak dicatat.'
      : 'No free slot can be booked from this draft. Nothing was recorded.';
    traceNote(run, 'sistem', run.error, 'error');
    audit(run, 'sistem', 'booking_gagal', run.error);
    return;
  }

  const limit = run.dataset?.kind === 'salon' ? run.dataset.schedule.length : 6;
  const recheck = callTool(run, store, 'cari_slot_kosong', { staff, durationMin, limit, dayLabel: hari }, (r) => {
    const opts = slotOptionsFrom(r);
    return lang === 'id'
      ? `Pemeriksaan ulang sebelum booking: ${chosenLabel} ${opts.some((o) => o.id === chosenId) ? 'masih kosong' : 'sudah tidak kosong'}.`
      : `Pre-booking recheck: ${chosenLabel} is ${opts.some((o) => o.id === chosenId) ? 'still free' : 'no longer free'}.`;
  });
  const stillFree = slotOptionsFrom(recheck).some((o) => o.id === chosenId);
  if (!stillFree) {
    run.state = 'failed';
    run.error = lang === 'id'
      ? `${chosenLabel} baru saja diambil sesi lain. Booking tidak dicatat; silakan tawarkan slot lain kepada pelanggan.`
      : `${chosenLabel} was just taken by another session. No booking was recorded; please offer the customer another slot.`;
    traceNote(run, 'sistem', run.error, 'error');
    audit(run, 'sistem', 'booking_gagal', run.error);
    return;
  }

  const booking = callTool(run, store, 'buat_booking_simulasi', {
    slotId: chosenId,
    customer: String(meta.customerName ?? 'Pelanggan formulir reservasi'),
    service: `${String(meta.service ?? 'Layanan salon')} dengan ${staff} (${durationMin} menit)`,
  }, (r) => (lang === 'id' ? `Booking simulasi tercatat: ${String(r.bookingId)} untuk ${String(r.slotLabel)}.` : `Simulated booking recorded: ${String(r.bookingId)} for ${String(r.slotLabel)}.`));
  run.effects.push(`${String(booking.bookingId)} — booking ${chosenLabel} dengan ${staff} (simulasi)`);
  audit(run, 'agen', 'buat_booking_simulasi', `Janji ${chosenLabel} dengan ${staff} dicatat sebagai simulasi (${String(booking.bookingId)}).`);

  const sent = callTool(run, store, 'kirim_pesan_simulasi', {
    channel: 'whatsapp', to: 'pelanggan-reservasi@contoh.id', text: run.draft?.text ?? '',
  }, (r) => (lang === 'id' ? `Konfirmasi “terkirim” sebagai pesan simulasi ${String(r.messageId)}.` : `Confirmation “sent” as simulated message ${String(r.messageId)}.`));
  run.effects.push(`${String(sent.messageId)} — konfirmasi ke pelanggan (simulasi)`);
  audit(run, 'agen', 'kirim_pesan_simulasi', `Konfirmasi reservasi ${chosenLabel} dikirim sebagai simulasi (${String(sent.messageId)}).`);
}

/* ---------------------------------- S4 ---------------------------------- */

function runPengadaan(run: Run, store: Store, opts: RunOptions): void {
  const lang = run.lang;
  if (run.dataset?.kind !== 'pengadaan') throw new Error('Dataset pengadaan tidak tersedia untuk run ini.');
  const ds = run.dataset;
  const check = pengadaanCheck(ds, lang);
  run.findings = check.findings;
  traceNote(run, 'agen', lang === 'id'
    ? `Menerima dokumen ${ds.po.id}, ${ds.sj.id}, dan ${ds.invoice.id} dari ${ds.po.supplier} untuk ${ds.po.item}.`
    : `Received documents ${ds.po.id}, ${ds.sj.id}, and ${ds.invoice.id} from ${ds.po.supplier} for ${ds.po.item}.`);

  run.state = 'checking';
  const docSetId = opts.docsVariant ?? 'pack';
  const cocok = callTool(run, store, 'cocokkan_dokumen', { docSetId }, (r) =>
    lang === 'id'
      ? `Cocokkan dokumen: PO ${String(r.poId)}, surat jalan ${String(r.sjId)} (${String(r.receivedQty)} diterima), tagihan ${String(r.invoiceId)} ${String(r.billedAmountLabel)}. Selisih ${String(r.gapLabel)}; variansi harga ${String(r.priceVariancePct)}% (batas ${String(r.tolerancePct)}%).`
      : `Document match: PO ${String(r.poId)}, delivery note ${String(r.sjId)} (${String(r.receivedQty)} received), invoice ${String(r.invoiceId)} ${String(r.billedAmountLabel)}. Gap ${String(r.gapLabel)}; price variance ${String(r.priceVariancePct)}% (limit ${String(r.tolerancePct)}%).`);
  run.observations.cocokkan = cocok;
  const c = check.calc;
  traceNote(run, 'agen', lang === 'id'
    ? `Hitung 3-way match: variansi harga ${c.priceVariancePct}% ${c.exceedsTolerance ? 'melebihi' : 'dalam'} toleransi 2%; selisih terhadap nilai benar ${formatRupiahSafe(c.gap)}.`
    : `3-way match math: price variance ${c.priceVariancePct}% is ${c.exceedsTolerance ? 'over' : 'within'} the 2% tolerance; gap vs correct amount ${formatRupiahSafe(c.gap)}.`);

  run.state = 'drafting';
  const hasGap = c.hasGap;
  const exceeds = c.exceedsTolerance;
  const unit = ds.po.item;
  const text = lang === 'id'
    ? hasGap
      ? `Nilai ${ds.sj.qtyDiterima} ${unit} sesuai harga pesanan adalah ${String(cocok.correctAmountLabel)}. Tagihan ${String(cocok.invoiceId)} sebesar ${String(cocok.billedAmountLabel)} perlu dikoreksi: selisih ${String(cocok.gapLabel)}${exceeds ? `, harga ${String(cocok.priceVariancePct)}% di atas PO (batas toleransi 2%)` : ''}; ${c.missingQty} belum tiba menurut ${String(cocok.sjId)}. Minta pemasok merevisi tagihan sebelum pembayaran; tim keuangan tetap memutuskan pembayaran.`
      : `Dokumen ${String(cocok.poId)}, ${String(cocok.sjId)}, dan ${String(cocok.invoiceId)} cocok: ${String(cocok.receivedQty)} × harga PO = ${String(cocok.correctAmountLabel)}. Tidak ada selisih untuk dikoreksi.`
    : hasGap
      ? `The ${ds.sj.qtyDiterima} received units of ${unit} are worth ${String(cocok.correctAmountLabel)} at the agreed price. Invoice ${String(cocok.invoiceId)} at ${String(cocok.billedAmountLabel)} needs correction: a ${String(cocok.gapLabel)} gap${exceeds ? `, price ${String(cocok.priceVariancePct)}% above the PO (2% tolerance)` : ''}; ${c.missingQty} have not arrived per ${String(cocok.sjId)}. Ask the supplier to revise the invoice before payment; finance still decides payment.`
      : `Documents ${String(cocok.poId)}, ${String(cocok.sjId)}, and ${String(cocok.invoiceId)} match: ${String(cocok.receivedQty)} at the PO price = ${String(cocok.correctAmountLabel)}. There is no gap to correct.`;

  callTool(run, store, 'simpan_draf', { kind: 'koreksi-tagihan', text }, () => (lang === 'id' ? 'Draf koreksi disimpan.' : 'Correction draft saved.'));
  run.draft = {
    kind: 'koreksi-tagihan', text,
    meta: {
      docSetId, poId: cocok.poId, invoiceId: cocok.invoiceId, item: unit,
      receivedQty: cocok.receivedQty, correctAmount: cocok.correctAmount,
      billedAmount: cocok.billedAmount, gap: cocok.gap, hasGap,
    },
  };
  toAwaiting(run, lang);
}

function executePengadaan(run: Run, store: Store): void {
  const lang = run.lang;
  const meta = run.draft?.meta ?? {};
  const receipt = callTool(run, store, 'catat_penerimaan_simulasi', {
    poId: String(meta.poId ?? ''),
    receivedQty: Number(meta.receivedQty ?? 0),
    correctAmount: Number(meta.correctAmount ?? 0),
    note: lang === 'id'
      ? 'Penerimaan sesuai surat jalan; selisih tagihan menunggu revisi pemasok.'
      : 'Receipt per delivery note; invoice gap awaits supplier revision.',
  }, (r) => (lang === 'id' ? `Penerimaan simulasi tercatat: ${String(r.receiptId)} untuk ${String(r.receivedQty)} unit.` : `Simulated receipt recorded: ${String(r.receiptId)} for ${String(r.receivedQty)} units.`));
  run.effects.push(`${String(receipt.receiptId)} — penerimaan ${String(receipt.receivedQty)} ${String(meta.item ?? 'unit')} sesuai PO (simulasi)`);
  audit(run, 'agen', 'catat_penerimaan_simulasi', `Penerimaan ${String(receipt.receivedQty)} unit dicatat sebagai simulasi (${String(receipt.receiptId)}).`);

  if (meta.hasGap === true) {
    const summary = lang === 'id'
      ? `Meminta revisi ${String(meta.invoiceId)} dari tagihan ke nilai yang benar sebelum pembayaran (simulasi).`
      : `Requested a revision of ${String(meta.invoiceId)} to the correct amount before payment (simulated).`;
    traceNote(run, 'agen', summary);
    run.effects.push(summary);
    audit(run, 'agen', 'minta_revisi_tagihan', summary);
  }
}

/* ---------------------------------- S5 ---------------------------------- */

function runUlasan(run: Run, store: Store): void {
  const lang = run.lang;
  if (run.dataset?.kind !== 'ulasan') throw new Error('Dataset ulasan tidak tersedia untuk run ini.');
  const ds = run.dataset;
  const check = ulasanCheck(ds, lang);
  run.findings = check.findings;
  traceNote(run, 'agen', lang === 'id'
    ? `Menerima ${ds.reviews.length} ulasan. Agen mengelompokkan tema dengan aturan kata kunci dan menghitung rata-rata per cabang.`
    : `Received ${ds.reviews.length} reviews. The agent groups themes with keyword rules and computes per-branch averages.`);

  run.state = 'checking';
  const themeLine = check.findings.metrics
    .filter((m) => m.key.startsWith('tema_'))
    .map((m) => `${m.label[lang]} ${m.value}`)
    .join('; ');
  traceNote(run, 'agen', lang === 'id'
    ? `Hitung tema: ${themeLine}. Rating rata-rata ${check.avgRating.toFixed(1)}; ulasan rating ≤2 ada ${check.lowCount}.`
    : `Theme counts: ${themeLine}. Average rating ${check.avgRating.toFixed(1)}; ${check.lowCount} reviews rated ≤2.`);

  run.state = 'drafting';
  const top = check.topTheme;
  const weak = check.weakestBranch;
  const text = lang === 'id'
    ? `Ringkasan ${ds.reviews.length} ulasan (rata-rata ${check.avgRating.toFixed(1)}): tema terbanyak ${top ? `${top.label.id} (${top.count})` : '-'}.${weak ? ` Cabang paling lemah ${weak.name} (rata-rata ${weak.avg.toFixed(1)} dari ${weak.count} ulasan).` : ''} Prioritas: periksa penyebab tema terbanyak di cabang terlemah minggu ini, lalu bagikan laporan lengkapnya ke tim cabang.`
    : `Summary of ${ds.reviews.length} reviews (average ${check.avgRating.toFixed(1)}): top theme ${top ? `${top.label.en} (${top.count})` : '-'}.${weak ? ` Weakest branch ${weak.name} (average ${weak.avg.toFixed(1)} from ${weak.count} reviews).` : ''} Priority: inspect the drivers of the top theme at the weakest branch this week, then share the full report with the branch team.`;
  callTool(run, store, 'simpan_draf', { kind: 'laporan-ulasan', text }, () =>
    lang === 'id' ? 'Draf laporan ulasan disimpan.' : 'Review report draft saved.');
  run.draft = {
    kind: 'laporan-ulasan', text,
    meta: { totalReviews: ds.reviews.length, avgRating: check.avgRating, topThemeKey: top?.key ?? null, weakestBranch: weak?.name ?? null, lowCount: check.lowCount },
  };
  toAwaiting(run, lang);
}

function executeUlasan(run: Run, store: Store): void {
  const lang = run.lang;
  const sent = callTool(run, store, 'kirim_pesan_simulasi', {
    channel: 'email', to: 'tim-pemasaran@contoh.id', text: run.draft?.text ?? '',
  }, (r) => (lang === 'id' ? `Laporan “terkirim” sebagai pesan simulasi ${String(r.messageId)}.` : `Report “sent” as simulated message ${String(r.messageId)}.`));
  run.effects.push(`${String(sent.messageId)} — laporan ulasan ke tim pemasaran (simulasi)`);
  audit(run, 'agen', 'kirim_pesan_simulasi', `Laporan ulasan dikirim sebagai simulasi (${String(sent.messageId)}).`);
  const task = lang === 'id'
    ? `Tugas pemeriksaan cabang ${String(run.draft?.meta?.weakestBranch ?? '-')} tercatat untuk kepala cabang (simulasi).`
    : `A branch inspection task for ${String(run.draft?.meta?.weakestBranch ?? '-')} is recorded for the branch manager (simulated).`;
  traceNote(run, 'agen', task);
  run.effects.push(task);
  audit(run, 'agen', 'tugas_cabang', task);
}

/* ---------------------------------- S6 ---------------------------------- */

function runSdm(run: Run, store: Store): void {
  const lang = run.lang;
  if (run.dataset?.kind !== 'sdm') throw new Error('Dataset panduan SDM tidak tersedia untuk run ini.');
  const ds = run.dataset;
  const check = sdmCheck(ds, lang, run.rowIndex);
  run.findings = check.findings;
  const primary = check.primary;
  traceNote(run, 'agen', lang === 'id'
    ? `Menerima ${ds.questions.length} pertanyaan staf dan panduan dengan ${ds.sections.length} bagian. Pertanyaan terpilih: “${(primary?.question ?? '').slice(0, 90)}”`
    : `Received ${ds.questions.length} staff questions and a guide with ${ds.sections.length} sections. Selected question: “${(primary?.question ?? '').slice(0, 90)}”`);

  run.state = 'checking';
  if (primary) {
    const panduan = callTool(run, store, 'cari_panduan', { query: primary.question }, (r) => {
      const sections = r.sections as Array<Record<string, unknown>>;
      return lang === 'id'
        ? `cari_panduan menemukan ${sections.length} bagian: ${sections.map((s) => String(s.title)).join('; ') || '(tidak ada)'}.`
        : `cari_panduan found ${sections.length} section(s): ${sections.map((s) => String(s.title)).join('; ') || '(none)'}.`;
    });
    run.observations.panduan = panduan;
  }
  traceNote(run, 'agen', lang === 'id'
    ? `Hitung pencocokan: ${check.answeredCount} dari ${ds.questions.length} pertanyaan menemukan rujukan bab di panduan.`
    : `Match count: ${check.answeredCount} of ${ds.questions.length} questions found a chapter reference in the guide.`);

  run.state = 'drafting';
  const section = primary?.section ?? null;
  const excerpt = section ? section.body.slice(0, 280) : '';
  const text = lang === 'id'
    ? section
      ? `Untuk pertanyaan “${primary?.question ?? ''}”: menurut ${section.title} — ${excerpt} Atasan/HRD tetap menyetujui pengajuan terkait bila ada.`
      : `Untuk pertanyaan “${primary?.question ?? ''}”: aturan ini belum ditemukan di panduan karyawan yang terbaca, jadi kami teruskan ke HRD untuk jawaban resmi. Kami tidak mengarang aturannya.`
    : section
      ? `For “${primary?.question ?? ''}”: per ${section.title} — ${excerpt} Your manager/HR still approves any related request.`
      : `For “${primary?.question ?? ''}”: this is not covered in the readable employee guide, so we are passing it to HR for an official answer. We are not inventing a rule.`;
  callTool(run, store, 'simpan_draf', { kind: 'jawaban-sdm', text }, () =>
    lang === 'id' ? 'Draf jawaban SDM disimpan.' : 'HR answer draft saved.');
  run.draft = {
    kind: 'jawaban-sdm', text,
    meta: { sectionId: section?.id ?? null, sectionTitle: section?.title ?? null, answeredCount: check.answeredCount, totalQuestions: ds.questions.length },
  };
  toAwaiting(run, lang);
}

function executeSdm(run: Run, store: Store): void {
  const lang = run.lang;
  const sent = callTool(run, store, 'kirim_pesan_simulasi', {
    channel: 'whatsapp', to: 'grup-kantor@contoh.id', text: run.draft?.text ?? '',
  }, (r) => (lang === 'id' ? `Jawaban “terkirim” sebagai pesan simulasi ${String(r.messageId)}.` : `Answer “sent” as simulated message ${String(r.messageId)}.`));
  run.effects.push(`${String(sent.messageId)} — jawaban ke grup staf (simulasi)`);
  audit(run, 'agen', 'kirim_pesan_simulasi', `Jawaban SDM dikirim sebagai simulasi (${String(sent.messageId)}).`);
}

/* ------------------------------- Keputusan ------------------------------- */

export interface DecisionInput {
  decision: 'approve' | 'reject';
  editedDraft?: string;
  chosenSlotId?: string;
}

export function createRun(store: Store, scenarioId: string, opts: RunOptions = {}): Run {
  const { dataset, source } = resolveDataset(store, scenarioId, opts);
  const lang = opts.lang === 'en' ? 'en' : 'id';
  const run = newRun(scenarioId, lang, dataset, source);
  if (dataset.kind === 'katering' || dataset.kind === 'salon' || dataset.kind === 'sdm') {
    run.rowIndex = opts.rowIndex ?? 0;
  }
  audit(run, 'sistem', 'run_dibuat', lang === 'id'
    ? `Run demo ${run.id} dibuat untuk skenario ${scenarioId} (sumber data: ${source}).`
    : `Demo run ${run.id} created for scenario ${scenarioId} (data source: ${source}).`);
  switch (scenarioId) {
    case 'keluhan-toko-online': runTokoOnline(run, store, opts); break;
    case 'chat-katering': runKatering(run, store); break;
    case 'reservasi-salon': runSalon(run, store); break;
    case 'pengadaan-restoran': runPengadaan(run, store, opts); break;
    case 'ulasan-kedai-kopi': runUlasan(run, store); break;
    case 'tanya-sdm': runSdm(run, store); break;
    default:
      throw new Error(`Skenario "${scenarioId}" tidak dikenal. Pilihan: ${SCENARIO_META.map((s) => s.id).join(', ')}.`);
  }
  return run;
}

export function applyDecision(run: Run, store: Store, input: DecisionInput): Run {
  if (run.state !== 'awaiting_approval') {
    throw new InvalidStateError(`Keputusan hanya bisa diberikan saat run menunggu approval (state saat ini: ${run.state}).`);
  }
  const lang = run.lang;

  if (input.decision === 'reject') {
    run.decision = 'reject';
    run.state = 'escalated';
    traceNote(run, 'manusia', lang === 'id' ? 'Manusia menolak draf dan meng-eskalasikan ke tim terkait.' : 'A human rejected the draft and escalated it to the relevant team.');
    audit(run, 'manusia', 'menolak_dan_eskalasi', lang === 'id' ? 'Draf ditolak; kasus di-eskalasikan ke tim. Tidak ada aksi yang dieksekusi.' : 'Draft rejected; the case was escalated to the team. Nothing was executed.');
    audit(run, 'sistem', 'status_escalated', lang === 'id' ? 'Run berstatus escalated. Nol efek tulis terjadi.' : 'Run is escalated. Zero write effects occurred.');
    return run;
  }

  if (input.chosenSlotId && !run.draft?.slotOptions?.some(o => o.id === input.chosenSlotId)) {
    throw new InvalidStateError(`Slot ${input.chosenSlotId} bukan salah satu pilihan draf.`);
  }
  run.decision = 'approve';
  if (typeof input.editedDraft === 'string' && input.editedDraft.trim() !== '' && run.draft) {
    run.draft.text = input.editedDraft;
    traceNote(run, 'manusia', lang === 'id' ? 'Manusia mengedit draf sebelum menyetujui.' : 'A human edited the draft before approving.');
  }
  if (typeof input.chosenSlotId === 'string' && input.chosenSlotId !== '' && run.draft) {
    const prior = run.draft.slotOptions?.find(o => o.id === run.draft?.chosenSlotId);
    run.draft.chosenSlotId = input.chosenSlotId;
    const label = run.draft.slotOptions?.find((o) => o.id === input.chosenSlotId)?.label ?? input.chosenSlotId;
    if (prior && !input.editedDraft) run.draft.text = run.draft.text.replace(prior.label, label);
    traceNote(run, 'manusia', lang === 'id' ? `Manusia memilih slot ${label}.` : `A human chose slot ${label}.`);
  }

  run.state = 'executing';
  traceNote(run, 'manusia', lang === 'id' ? 'Manusia menyetujui draf. Agen mulai mengeksekusi aksi simulasi.' : 'A human approved the draft. The agent starts executing simulated actions.');
  audit(run, 'manusia', 'menyetujui_draf', lang === 'id' ? 'Approval diberikan; write-tool simulasi diizinkan berjalan.' : 'Approval granted; simulated write tools may run.');

  switch (run.scenarioId) {
    case 'keluhan-toko-online': executeTokoOnline(run, store); break;
    case 'chat-katering': executeKatering(run, store); break;
    case 'reservasi-salon': executeSalon(run, store); break;
    case 'pengadaan-restoran': executePengadaan(run, store); break;
    case 'ulasan-kedai-kopi': executeUlasan(run, store); break;
    case 'tanya-sdm': executeSdm(run, store); break;
  }

  if (run.state === 'executing') {
    run.state = 'done';
    const row = run.rowIndex !== undefined ? run.findings?.rows[run.rowIndex] : undefined;
    if (row && run.draft) row.draf = run.draft.text;
    traceNote(run, 'sistem', lang === 'id' ? 'Eksekusi simulasi selesai. Semua langkah tercatat di log audit.' : 'Simulated execution finished. Every step is recorded in the audit log.');
    audit(run, 'sistem', 'run_selesai', lang === 'id' ? 'Run selesai (done) dengan efek simulasi tercatat. Berkas hasil kini bisa diunduh.' : 'Run finished (done) with simulated effects recorded. Result files can now be downloaded.');
  }
  return run;
}

export function toolNames(): string[] {
  return TOOLS.map((t) => t.name);
}





