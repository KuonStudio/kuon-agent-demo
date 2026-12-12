import type { Lang } from './types.js';
import type {
  CatalogRow,
  GuideSection,
  OrderRow,
  SalonRequest,
  SalonSlot,
  ScenarioDataset,
} from './datasets.js';
import { formatTimeMin } from './datasets.js';
import { formatRupiah } from './store.js';

/**
 * Fungsi cek deterministik atas dataset aktif. Semua angka di findings
 * dihitung dari baris data (pack atau upload) — tidak ada kalimat temuan
 * yang ditulis tangan per skenario.
 */

export interface Metric {
  key: string;
  label: Record<Lang, string>;
  value: string;
}

export type FindingRow = Record<string, string>;

export interface Findings {
  metrics: Metric[];
  rows: FindingRow[];
  columns: string[];
}

type KeluhanDs = Extract<ScenarioDataset, { kind: 'keluhan' }>;
type KateringDs = Extract<ScenarioDataset, { kind: 'katering' }>;
type SalonDs = Extract<ScenarioDataset, { kind: 'salon' }>;
type PengadaanDs = Extract<ScenarioDataset, { kind: 'pengadaan' }>;
type UlasanDs = Extract<ScenarioDataset, { kind: 'ulasan' }>;
type SdmDs = Extract<ScenarioDataset, { kind: 'sdm' }>;

const trunc = (s: string, n: number) => (s.length > n ? `${s.slice(0, n - 1)}…` : s);
const L = (id: string, en: string): Record<Lang, string> => ({ id, en });

export function isDeliveredStatus(status: string): boolean {
  return /terkirim|diterima|selesai|delivered|completed/i.test(status);
}

/** Tanggal acuan cek keterlambatan: tgl_status terbaru di dataset (bukan tgl janji). */
export function datasetAsOf(orders: OrderRow[]): string {
  const statusDates = orders.map((o) => o.tglStatus).filter(Boolean).sort();
  if (statusDates.length > 0) return statusDates[statusDates.length - 1];
  const all = orders.flatMap((o) => [o.tglStatus, o.tglJanjiKirim]).filter(Boolean).sort();
  return all[all.length - 1] ?? '';
}

export function isLateOrder(order: OrderRow, asOf: string): boolean {
  return !isDeliveredStatus(order.statusTerakhir) && order.tglJanjiKirim !== '' && asOf > order.tglJanjiKirim;
}

function daysBetween(a: string, b: string): number {
  const diff = Date.parse(`${b}T00:00:00Z`) - Date.parse(`${a}T00:00:00Z`);
  return Number.isFinite(diff) ? Math.round(diff / 86_400_000) : 0;
}

function topGroup(orders: OrderRow[], key: (o: OrderRow) => string): string {
  const counts = new Map<string, number>();
  for (const o of orders) {
    const k = key(o) || '-';
    counts.set(k, (counts.get(k) ?? 0) + 1);
  }
  return [...counts.entries()].sort((a, b) => b[1] - a[1]).map(([k, v]) => `${k} ${v}`).join(', ') || '-';
}

export interface KeluhanResult {
  findings: Findings;
  primary: OrderRow | null;
  primaryComplaintText: string;
  lateCount: number;
  deliveredCount: number;
  asOf: string;
  willCreateTicket: boolean;
}

export function keluhanCheck(ds: KeluhanDs, lang: Lang, opts: { orderId?: string } = {}): KeluhanResult {
  const asOf = datasetAsOf(ds.orders);
  const byId = new Map(ds.orders.map((o) => [o.orderId, o]));
  const late = ds.orders.filter((o) => isLateOrder(o, asOf));
  const delivered = ds.orders.filter((o) => isDeliveredStatus(o.statusTerakhir));
  const rowDraft = (o: OrderRow | null, orderId: string): string => {
    if (!o) {
      if (orderId === '-') return lang === 'id'
        ? 'Halo, boleh kirim nomor pesanan atau nomor resi agar kami bisa memeriksa paket Anda?'
        : 'Hi, could you send your order or tracking number so we can check your parcel?';
      return lang === 'id'
        ? `Halo, kami belum menemukan pesanan #${orderId} di data kami. Boleh kirim nomor resi atau tanggal pesanannya agar kami cek manual?`
        : `Hi, we could not find order #${orderId} in our records yet. Could you share the tracking number or order date so we can check manually?`;
    }
    if (isDeliveredStatus(o.statusTerakhir)) {
      return lang === 'id'
        ? `Kabar baik: pesanan #${o.orderId} (${o.barang}) untuk ${o.pelanggan} sudah diterima (status terakhir ${o.tglStatus || '-'}). Terima kasih sudah berbelanja.`
        : `Good news: order #${o.orderId} (${o.barang}) for ${o.pelanggan} has been delivered (last status ${o.tglStatus || '-'}). Thank you for shopping with us.`;
    }
    if (isLateOrder(o, asOf)) {
      const days = Math.max(1, daysBetween(o.tglJanjiKirim, asOf));
      return lang === 'id'
        ? `Halo ${o.pelanggan}, maaf pesanan #${o.orderId} (${o.barang}) terlambat ${days} hari dari janji kirim ${o.tglJanjiKirim} (kurir ${o.kurir}, ${o.kota}). Kami membuka laporan ke kurir dan mengabari hari ini.`
        : `Hi ${o.pelanggan}, sorry — order #${o.orderId} (${o.barang}) is ${days} day(s) past its ${o.tglJanjiKirim} promise (via ${o.kurir}, ${o.kota}). We are opening a courier ticket and will update you today.`;
    }
    return lang === 'id'
      ? `Halo ${o.pelanggan}, pesanan #${o.orderId} (${o.barang}) berstatus ${o.statusTerakhir} (janji kirim ${o.tglJanjiKirim || '-'}). Kami kabari lagi begitu ada perubahan.`
      : `Hi ${o.pelanggan}, order #${o.orderId} (${o.barang}) is currently "${o.statusTerakhir}" (promised by ${o.tglJanjiKirim || '-'}). We will update you as soon as it moves.`;
  };
  const rows: FindingRow[] = [];
  let matched = 0;
  const complainedIds = new Set<string>();
  for (const c of ds.complaints) {
    const o = c.orderId ? byId.get(c.orderId) ?? null : null;
    if (o) { matched += 1; complainedIds.add(o.orderId); }
    rows.push({
      order_id: c.orderId ?? '-',
      pelanggan: o?.pelanggan ?? '-',
      barang: o?.barang ?? '-',
      status: o?.statusTerakhir ?? 'tidak ditemukan',
      tgl_janji: o?.tglJanjiKirim ?? '-',
      kurir: o?.kurir ?? '-',
      kota: o?.kota ?? '-',
      keterangan: !o
        ? (lang === 'id' ? 'Tidak ditemukan di orders.csv' : 'Not found in orders.csv')
        : isLateOrder(o, asOf)
          ? (lang === 'id' ? `Terlambat ${daysBetween(o.tglJanjiKirim, asOf)} hari` : `${daysBetween(o.tglJanjiKirim, asOf)} day(s) late`)
          : isDeliveredStatus(o.statusTerakhir)
            ? (lang === 'id' ? 'Sudah diterima' : 'Delivered')
            : (lang === 'id' ? 'Masih dalam proses' : 'Still in progress'),
      draf: rowDraft(o, c.orderId ?? '-'),
    });
  }
  for (const o of late) {
    if (complainedIds.has(o.orderId)) continue;
    rows.push({
      order_id: o.orderId, pelanggan: o.pelanggan, barang: o.barang, status: o.statusTerakhir,
      tgl_janji: o.tglJanjiKirim, kurir: o.kurir, kota: o.kota,
      keterangan: lang === 'id' ? `Terlambat ${daysBetween(o.tglJanjiKirim, asOf)} hari (tanpa komplain tercatat)` : `${daysBetween(o.tglJanjiKirim, asOf)} day(s) late (no complaint on record)`,
      draf: rowDraft(o, o.orderId),
    });
  }
  const primaryByOpt = opts.orderId ? byId.get(opts.orderId) ?? null : null;
  const firstComplaintOrder = ds.complaints.map((c) => (c.orderId ? byId.get(c.orderId) : undefined)).find(Boolean) ?? null;
  const primary = primaryByOpt ?? firstComplaintOrder ?? late[0] ?? ds.orders[0] ?? null;
  const primaryComplaint = ds.complaints.find((c) => c.orderId === primary?.orderId);
  return {
    findings: {
      metrics: [
        { key: 'total_order', label: L('Total order dihitung', 'Orders counted'), value: String(ds.orders.length) },
        { key: 'terlambat', label: L(`Terlambat (per ${asOf || '-'})`, `Late (as of ${asOf || '-'})`), value: String(late.length) },
        { key: 'terkirim', label: L('Sudah terkirim/diterima', 'Delivered'), value: String(delivered.length) },
        { key: 'komplain', label: L('Baris komplain masuk', 'Complaint lines'), value: String(ds.complaints.length) },
        { key: 'komplain_cocok', label: L('Komplain cocok ke order', 'Complaints matched to orders'), value: String(matched) },
        { key: 'komplain_tak_cocok', label: L('Komplain tanpa order', 'Complaints without a matching order'), value: String(ds.complaints.length - matched) },
        { key: 'terlambat_per_kurir', label: L('Terlambat per kurir', 'Late by courier'), value: topGroup(late, (o) => o.kurir) },
        { key: 'terlambat_per_kota', label: L('Terlambat per kota', 'Late by city'), value: topGroup(late, (o) => o.kota) },
      ],
      rows: rows.slice(0, 80),
      columns: ['order_id', 'pelanggan', 'barang', 'status', 'tgl_janji', 'kurir', 'kota', 'keterangan'],
    },
    primary,
    primaryComplaintText: primaryComplaint?.text ?? '',
    lateCount: late.length,
    deliveredCount: delivered.length,
    asOf,
    willCreateTicket: primary !== null && isLateOrder(primary, asOf),
  };
}

/* ---------------- katering ---------------- */

export interface ParsedChat {
  text: string;
  qty: number | null;
  day: string | null;
  item: CatalogRow | null;
}

const DAY_NAMES_ID = ['senin', 'selasa', 'rabu', 'kamis', 'jumat', 'sabtu', 'minggu'];
const capDay = (d: string) => d.charAt(0).toUpperCase() + d.slice(1);

export function matchCatalog(catalog: CatalogRow[], text: string): CatalogRow | null {
  const lower = text.toLowerCase();
  let best: CatalogRow | null = null;
  let bestScore = 0;
  for (const item of catalog) {
    const tokens = item.nama.toLowerCase().split(/[^a-z0-9]+/).filter((t) => t.length > 2);
    const score = tokens.filter((t) => lower.includes(t)).length;
    if (score > bestScore) { bestScore = score; best = item; }
  }
  return bestScore > 0 ? best : null;
}

export function parseChatRequest(text: string, catalog: CatalogRow[]): ParsedChat {
  const qtyMatch =
    text.match(/(\d+)\s+(?:[a-z]+\s+){0,2}?(kotak|porsi|box|paket|orang|pax|cup)\b/i)
    ?? text.match(/(\d+)\s*(kotak|porsi|box|paket|orang|pax|cup)/i)
    ?? text.match(/\b(\d{1,5})\s+(?!untuk\b|di\b|hari\b)[a-z]/i);
  const dayMatch = text.toLowerCase().match(new RegExp(`\\b(${DAY_NAMES_ID.join('|')})\\b`));
  return {
    text,
    qty: qtyMatch ? Number(qtyMatch[1]) : null,
    day: dayMatch ? capDay(dayMatch[1]) : null,
    item: matchCatalog(catalog, text),
  };
}

export function productionForDay(ds: KateringDs, day: string | null): { day: string; capacity: number; booked: number; remaining: number } | null {
  if (!day) return null;
  const key = Object.keys(ds.production).find((k) => k.toLowerCase() === day.toLowerCase());
  if (!key) return null;
  const p = ds.production[key];
  return { day: key, capacity: p.capacity, booked: p.booked, remaining: p.capacity - p.booked };
}

export interface KateringResult {
  findings: Findings;
  primary: ParsedChat;
  total: number | null;
  meetsMinimum: boolean;
  enoughCapacity: boolean;
  remaining: number | null;
}

export function kateringCheck(ds: KateringDs, lang: Lang, rowIndex = 0): KateringResult {
  const parsed = ds.chats.map((t) => parseChatRequest(t, ds.catalog));
  const rows: FindingRow[] = parsed.map((p) => {
    const issues: string[] = [];
    const total = p.item && p.qty !== null ? p.item.harga * p.qty : null;
    if (!p.item) issues.push(lang === 'id' ? 'Menu tidak cocok katalog' : 'No catalog match');
    if (p.qty === null) issues.push(lang === 'id' ? 'Jumlah tidak terbaca' : 'Quantity unreadable');
    if (p.item && p.qty !== null && p.qty < p.item.minOrder) issues.push(lang === 'id' ? `Di bawah minimum ${p.item.minOrder}` : `Below minimum ${p.item.minOrder}`);
    const prod = productionForDay(ds, p.day);
    if (p.qty !== null && prod && prod.remaining < p.qty) issues.push(lang === 'id' ? `Sisa produksi ${prod.day} ${prod.remaining} < ${p.qty}` : `${prod.day} production left ${prod.remaining} < ${p.qty}`);
    return {
      chat: trunc(p.text, 56),
      menu: p.item?.nama ?? '-',
      qty: p.qty === null ? '-' : String(p.qty),
      hari: p.day ?? '-',
      harga: p.item ? formatRupiah(p.item.harga) : '-',
      total: total === null ? '-' : formatRupiah(total),
      status: issues.length ? issues.join('; ') : (lang === 'id' ? 'Siap ditawarkan' : 'Ready to quote'),
    };
  });
  const primary = parsed[rowIndex] ?? { text: '', qty: null, day: null, item: null };
  const prod = productionForDay(ds, primary.day);
  const total = primary.item && primary.qty !== null ? primary.item.harga * primary.qty : null;
  const meetsMinimum = primary.item !== null && primary.qty !== null && primary.qty >= primary.item.minOrder;
  const enoughCapacity = prod !== null && primary.qty !== null && prod.remaining >= primary.qty;
  return {
    findings: {
      metrics: [
        { key: 'menu_katalog', label: L('Menu di katalog aktif', 'Items in active catalog'), value: String(ds.catalog.length) },
        { key: 'chat', label: L('Chat dihitung', 'Chats counted'), value: String(parsed.length) },
        { key: 'menu_pilihan', label: L('Menu dari chat terpilih', 'Selected chat menu match'), value: primary.item?.nama ?? '-' },
        { key: 'harga_satuan', label: L('Harga satuan dari katalog', 'Unit price from catalog'), value: primary.item ? formatRupiah(primary.item.harga) : '-' },
        { key: 'qty', label: L('Jumlah diminta', 'Requested quantity'), value: primary.qty === null ? '-' : `${primary.qty} ${primary.item?.satuan ?? ''}`.trim() },
        { key: 'total', label: L('Total estimasi (harga × qty)', 'Estimated total (price × qty)'), value: total === null ? '-' : formatRupiah(total) },
        { key: 'minimum', label: L('Memenuhi pesanan minimum', 'Meets minimum order'), value: primary.item ? (meetsMinimum ? `${lang === 'id' ? 'Ya' : 'Yes'} (min ${primary.item.minOrder})` : `${lang === 'id' ? 'Belum' : 'No'} (min ${primary.item.minOrder})`) : '-' },
        { key: 'kapasitas', label: L('Sisa kapasitas produksi', 'Remaining production capacity'), value: prod ? `${prod.day}: ${prod.remaining} dari ${prod.capacity}` : '-' },
      ],
      rows,
      columns: ['chat', 'menu', 'qty', 'hari', 'harga', 'total', 'status'],
    },
    primary,
    total,
    meetsMinimum,
    enoughCapacity,
    remaining: prod?.remaining ?? null,
  };
}

/* ---------------- salon ---------------- */

export function slotLabel(slot: Pick<SalonSlot, 'hari' | 'startMin'>): string {
  return `${slot.hari} ${formatTimeMin(slot.startMin)}`;
}

export interface SlotOptionView { id: string; label: string }

export function freeSlotsFor(
  ds: SalonDs,
  staff: string,
  durMin: number,
  opts: { hari?: string; taken?: (slotId: string) => boolean; limit?: number } = {},
): SalonSlot[] {
  const weekOrder = ['Senin', 'Selasa', 'Rabu', 'Kamis', 'Jumat', 'Sabtu', 'Minggu'];
  return ds.schedule
    .filter((s) => s.staff.toLowerCase() === staff.toLowerCase()
      && s.status === 'free'
      && s.durationMin >= durMin
      && (!opts.hari || s.hari.toLowerCase() === opts.hari.toLowerCase())
      && !(opts.taken?.(s.id) ?? false))
    .sort((a, b) => {
      const da = weekOrder.findIndex((d) => d.toLowerCase() === a.hari.toLowerCase());
      const db = weekOrder.findIndex((d) => d.toLowerCase() === b.hari.toLowerCase());
      return (da === -1 ? 99 : da) - (db === -1 ? 99 : db) || a.startMin - b.startMin;
    })
    .slice(0, opts.limit ?? 2);
}

export interface SalonRequestEval {
  request: SalonRequest;
  available: boolean;
  holderLabel: string;
  options: SlotOptionView[];
  reasonId: string;
  reasonEn: string;
}

export function evaluateSalonRequest(
  ds: SalonDs,
  req: SalonRequest,
  taken?: (slotId: string) => boolean,
): SalonRequestEval {
  const sameStaffDay = ds.schedule.filter(
    (s) => s.staff.toLowerCase() === req.staf.toLowerCase() && (!req.hari || s.hari.toLowerCase() === req.hari.toLowerCase()),
  );
  const exact = sameStaffDay.find((s) => s.startMin === req.jamMin);
  const overlap = sameStaffDay.find(
    (s) => s.status !== 'free' && s.startMin < req.jamMin + req.durasiMenit && req.jamMin < s.startMin + s.durationMin,
  );
  const options = freeSlotsFor(ds, req.staf, req.durasiMenit, { hari: req.hari || undefined, taken, limit: 2 })
    .map((s) => ({ id: s.id, label: slotLabel(s) }));
  if (exact && exact.status === 'free' && exact.durationMin >= req.durasiMenit && !(taken?.(exact.id) ?? false) && !overlap) {
    return {
      request: req, available: true, holderLabel: '',
      options: [{ id: exact.id, label: slotLabel(exact) }],
      reasonId: 'Slot yang diminta masih kosong.', reasonEn: 'The requested slot is still free.',
    };
  }
  const holder = exact && exact.status !== 'free' ? exact.holder : overlap?.holder ?? '';
  return {
    request: req, available: false, holderLabel: holder, options,
    reasonId: exact ? `Sudah terisi${holder ? ` (${holder})` : ''} pada ${slotLabel(exact)}.` : `Tidak ada slot ${req.staf} hari ${req.hari || '-'} pukul ${formatTimeMin(req.jamMin)}.`,
    reasonEn: exact ? `Already booked${holder ? ` (${holder})` : ''} at ${slotLabel(exact)}.` : `No ${req.staf} slot on ${req.hari || '-'} at ${formatTimeMin(req.jamMin)}.`,
  };
}

export interface SalonResult {
  findings: Findings;
  primary: SalonRequestEval | null;
  conflictCount: number;
}

export function salonCheck(ds: SalonDs, lang: Lang, taken?: (slotId: string) => boolean, rowIndex = 0): SalonResult {
  const evals = ds.requests.map((r) => evaluateSalonRequest(ds, r, taken));
  const conflicts = evals.filter((e) => !e.available).length;
  const rows: FindingRow[] = evals.map((e) => ({
    nama: e.request.nama || '-',
    staf: e.request.staf,
    hari: e.request.hari || '-',
    jam: formatTimeMin(e.request.jamMin),
    durasi: `${e.request.durasiMenit} mnt`,
    layanan: e.request.layanan || '-',
    status: e.available ? (lang === 'id' ? 'Tersedia' : 'Available') : (lang === 'id' ? 'Bentrok' : 'Conflict'),
    usulan: e.options.map((o) => o.label).join(', ') || '-',
  }));
  const primary = evals[rowIndex] ?? null;
  return {
    findings: {
      metrics: [
        { key: 'slot', label: L('Slot jadwal dihitung', 'Schedule slots counted'), value: String(ds.schedule.length) },
        { key: 'permintaan', label: L('Permintaan reservasi', 'Booking requests'), value: String(evals.length) },
        { key: 'bentrok', label: L('Permintaan bentrok', 'Conflicting requests'), value: String(conflicts) },
        { key: 'tersedia', label: L('Permintaan bisa langsung dipenuhi', 'Requests bookable as asked'), value: String(evals.length - conflicts) },
        { key: 'permintaan_pertama', label: L('Permintaan terpilih', 'Selected request'), value: primary ? `${primary.request.nama} · ${primary.request.staf} ${primary.request.hari} ${formatTimeMin(primary.request.jamMin)}` : '-' },
      ],
      rows,
      columns: ['nama', 'staf', 'hari', 'jam', 'durasi', 'layanan', 'status', 'usulan'],
    },
    primary,
    conflictCount: conflicts,
  };
}

/* ---------------- pengadaan ---------------- */

export const PROCUREMENT_TOLERANCE_PCT = 2;

export interface PengadaanCalc {
  correctAmount: number;
  billedAmount: number;
  gap: number;
  priceVariancePct: number;
  exceedsTolerance: boolean;
  hasGap: boolean;
  missingQty: number;
  receiptsTotal: number;
}

export function pengadaanCalc(ds: PengadaanDs): PengadaanCalc {
  const correctAmount = ds.sj.qtyDiterima * ds.po.hargaSatuan;
  const billedAmount = ds.invoice.total;
  const gap = billedAmount - correctAmount;
  const priceVariancePct = ds.po.hargaSatuan === 0 ? 0 : ((ds.invoice.hargaSatuan - ds.po.hargaSatuan) / ds.po.hargaSatuan) * 100;
  return {
    correctAmount,
    billedAmount,
    gap,
    priceVariancePct: Math.round(priceVariancePct * 10) / 10,
    exceedsTolerance: priceVariancePct > PROCUREMENT_TOLERANCE_PCT,
    hasGap: gap !== 0,
    missingQty: ds.po.qty - ds.sj.qtyDiterima,
    receiptsTotal: ds.receipts.reduce((s, r) => s + (Number.isFinite(r.qtyDiterima) ? r.qtyDiterima : 0), 0),
  };
}

export interface PengadaanResult {
  findings: Findings;
  calc: PengadaanCalc;
}

export function pengadaanCheck(ds: PengadaanDs, lang: Lang): PengadaanResult {
  const c = pengadaanCalc(ds);
  const rows: FindingRow[] = [];
  if (c.hasGap) {
    rows.push({
      dokumen: `${ds.po.id} vs ${ds.invoice.id}`,
      rincian: lang === 'id'
        ? `Harga PO ${formatRupiah(ds.po.hargaSatuan)} vs faktur ${formatRupiah(ds.invoice.hargaSatuan)} (${c.priceVariancePct}%${c.exceedsTolerance ? ' > toleransi 2%' : ''})`
        : `PO price ${formatRupiah(ds.po.hargaSatuan)} vs invoice ${formatRupiah(ds.invoice.hargaSatuan)} (${c.priceVariancePct}%${c.exceedsTolerance ? ' > 2% tolerance' : ''})`,
      selisih: formatRupiah(Math.abs(c.gap)),
    });
    if (c.missingQty !== 0) {
      rows.push({
        dokumen: `${ds.sj.id} vs ${ds.po.id}`,
        rincian: lang === 'id' ? `Diterima ${ds.sj.qtyDiterima} dari ${ds.po.qty} (kurang ${c.missingQty})` : `Received ${ds.sj.qtyDiterima} of ${ds.po.qty} (short ${c.missingQty})`,
        selisih: formatRupiah(Math.abs(c.missingQty * ds.po.hargaSatuan)),
      });
    }
  } else {
    rows.push({
      dokumen: `${ds.po.id} / ${ds.sj.id} / ${ds.invoice.id}`,
      rincian: lang === 'id' ? 'Semua dokumen cocok' : 'All documents match',
      selisih: 'Rp0',
    });
  }
  for (const r of ds.receipts) {
    rows.push({
      dokumen: lang === 'id' ? `Penerimaan ${r.tanggal || '-'}` : `Receipt ${r.tanggal || '-'}`,
      rincian: `${r.item} ×${r.qtyDiterima} — ${r.penerima}${r.catatan ? ` (${r.catatan})` : ''}`,
      selisih: '-',
    });
  }
  return {
    findings: {
      metrics: [
        { key: 'po', label: L('PO dihitung', 'PO counted'), value: `${ds.po.id} · ${ds.po.qty} × ${formatRupiah(ds.po.hargaSatuan)}` },
        { key: 'diterima', label: L('Diterima (surat jalan)', 'Received (delivery note)'), value: `${ds.sj.qtyDiterima} (kurang ${c.missingQty})` },
        { key: 'faktur', label: L('Tagihan', 'Billed'), value: `${ds.invoice.id} · ${formatRupiah(c.billedAmount)}` },
        { key: 'nilai_benar', label: L('Nilai benar (diterima × harga PO)', 'Correct amount (received × PO price)'), value: formatRupiah(c.correctAmount) },
        { key: 'variansi', label: L('Variansi harga', 'Price variance'), value: `${c.priceVariancePct}% (batas ${PROCUREMENT_TOLERANCE_PCT}%)` },
        { key: 'selisih', label: L('Selisih tagihan', 'Invoice gap'), value: formatRupiah(c.gap) },
      ],
      rows,
      columns: ['dokumen', 'rincian', 'selisih'],
    },
    calc: c,
  };
}

/* ---------------- ulasan ---------------- */

export const REVIEW_THEMES: Array<{ key: string; label: Record<Lang, string>; words: string[] }> = [
  { key: 'tunggu', label: L('Antre & waktu tunggu', 'Queue & wait time'), words: ['antre', 'antri', 'ngantri', 'tunggu', 'nunggu', 'lama', 'lambat', 'antriannya'] },
  { key: 'rasa', label: L('Rasa & kualitas makanan', 'Taste & food quality'), words: ['rasa', 'rasanya', 'dingin', 'hambar', 'asin', 'sambal', 'sambel', 'enak', 'mantap'] },
  { key: 'harga', label: L('Harga', 'Price'), words: ['mahal', 'harga', 'murah', 'kantong', 'worth', 'price'] },
  { key: 'layanan', label: L('Layanan & staf', 'Service & staff'), words: ['kasir', 'staf', 'staff', 'pelayan', 'ramah', 'barista', 'sigap', 'jutek'] },
  { key: 'kebersihan', label: L('Kebersihan', 'Cleanliness'), words: ['bersih', 'kotor', 'lengket', 'sampah', 'toilet', 'jorok', 'kebersihan'] },
];

export function reviewThemes(text: string): string[] {
  const lower = text.toLowerCase();
  return REVIEW_THEMES.filter((t) => t.words.some((w) => lower.includes(w))).map((t) => t.key);
}

export interface UlasanResult {
  findings: Findings;
  topTheme: { key: string; label: Record<Lang, string>; count: number } | null;
  weakestBranch: { name: string; count: number; avg: number } | null;
  lowCount: number;
  avgRating: number;
}

export function ulasanCheck(ds: UlasanDs, lang: Lang): UlasanResult {
  const valid = ds.reviews.filter((r) => Number.isFinite(r.rating));
  const avg = valid.length ? valid.reduce((s, r) => s + r.rating, 0) / valid.length : 0;
  const themeCounts = REVIEW_THEMES.map((t) => ({
    ...t,
    count: ds.reviews.filter((r) => reviewThemes(r.teks).includes(t.key)).length,
  }));
  const topTheme = [...themeCounts].sort((a, b) => b.count - a.count)[0] ?? null;
  const branchMap = new Map<string, { count: number; sum: number; low: number }>();
  for (const r of valid) {
    const name = r.cabang || '-';
    const cur = branchMap.get(name) ?? { count: 0, sum: 0, low: 0 };
    cur.count += 1; cur.sum += r.rating; if (r.rating <= 2) cur.low += 1;
    branchMap.set(name, cur);
  }
  const branches = [...branchMap.entries()].map(([name, v]) => ({ name, count: v.count, avg: v.count ? v.sum / v.count : 0, low: v.low }));
  const weakest = [...branches].filter((b) => b.count >= 3).sort((a, b) => a.avg - b.avg)[0] ?? [...branches].sort((a, b) => a.avg - b.avg)[0] ?? null;
  const lowReviews = ds.reviews.filter((r) => Number.isFinite(r.rating) && r.rating <= 2);
  const rows: FindingRow[] = lowReviews.slice(0, 60).map((r) => ({
    tanggal: r.tanggal || '-',
    platform: r.platform || '-',
    cabang: r.cabang || '-',
    rating: String(r.rating),
    tema: reviewThemes(r.teks).join(', ') || '-',
    teks: trunc(r.teks, 90),
  }));
  return {
    findings: {
      metrics: [
        { key: 'total', label: L('Total ulasan dihitung', 'Reviews counted'), value: String(ds.reviews.length) },
        { key: 'rata_rata', label: L('Rating rata-rata', 'Average rating'), value: avg.toFixed(1) },
        { key: 'rating_rendah', label: L('Ulasan rating ≤2', 'Reviews rated ≤2'), value: String(lowReviews.length) },
        ...themeCounts.map((t) => ({ key: `tema_${t.key}`, label: t.label, value: String(t.count) })),
        ...branches.sort((a, b) => b.count - a.count).map((b) => ({
          key: `cabang_${slugBranch(b.name)}`,
          label: L(`Cabang ${b.name}`, `Branch ${b.name}`),
          value: `${b.count} · rata-rata ${b.avg.toFixed(1)}`,
        })),
        { key: 'prioritas', label: L('Prioritas tindak lanjut', 'Follow-up priority'), value: weakest && topTheme ? (lang === 'id' ? `${topTheme.label.id} — terlemah ${weakest.name} (${weakest.avg.toFixed(1)})` : `${topTheme.label.en} — weakest ${weakest.name} (${weakest.avg.toFixed(1)})`) : '-' },
      ],
      rows,
      columns: ['tanggal', 'platform', 'cabang', 'rating', 'tema', 'teks'],
    },
    topTheme: topTheme && topTheme.count > 0 ? topTheme : null,
    weakestBranch: weakest ? { name: weakest.name, count: weakest.count, avg: Math.round(weakest.avg * 10) / 10 } : null,
    lowCount: lowReviews.length,
    avgRating: Math.round(avg * 10) / 10,
  };
}

function slugBranch(s: string): string {
  return s.toLowerCase().replace(/[^a-z0-9]+/g, '_');
}

/* ---------------- tanya SDM ---------------- */

const SDM_TOPICS: Array<{ key: string; words: string[] }> = [
  { key: 'cuti', words: ['cuti', 'libur', 'annual leave'] },
  { key: 'reimbursement', words: ['reimburse', 'penggantian', 'kwitansi', 'nota', 'refund'] },
  { key: 'lembur', words: ['lembur', 'overtime'] },
  { key: 'kasbon', words: ['kasbon', 'pinjaman', 'uang muka'] },
];

export function guideMatch(sections: GuideSection[], question: string): GuideSection | null {
  const q = question.toLowerCase();
  const topic = SDM_TOPICS
    .map((t) => ({ key: t.key, score: t.words.filter((w) => q.includes(w)).length }))
    .sort((a, b) => b.score - a.score)[0];
  if (topic && topic.score > 0) {
    const topicWords = SDM_TOPICS.find((t) => t.key === topic.key)?.words ?? [topic.key];
    const scored = sections
      .map((s) => {
        const hay = `${s.title} ${s.body}`.toLowerCase();
        const titleHit = topicWords.some((w) => s.title.toLowerCase().includes(w)) ? 2 : 0;
        const bodyHit = topicWords.filter((w) => hay.includes(w)).length;
        return { s, score: titleHit + bodyHit };
      })
      .sort((a, b) => b.score - a.score);
    if (scored[0] && scored[0].score > 0) return scored[0].s;
    return null;
  }
  const tokens = q.split(/[^a-z]+/).filter((t) => t.length > 4);
  const scored = sections
    .map((s) => ({ s, score: tokens.filter((t) => `${s.title} ${s.body}`.toLowerCase().includes(t)).length }))
    .sort((a, b) => b.score - a.score);
  // Abstain lebih aman daripada asal cocok: perlu ≥2 token isi yang muncul di bab.
  return scored[0] && scored[0].score >= 2 ? scored[0].s : null;
}

export interface SdmResult {
  findings: Findings;
  primary: { question: string; section: GuideSection | null } | null;
  answeredCount: number;
}

export function sdmCheck(ds: SdmDs, lang: Lang, rowIndex = 0): SdmResult {
  const evaluated = ds.questions.map((q) => ({ question: q, section: guideMatch(ds.sections, q) }));
  const answered = evaluated.filter((e) => e.section !== null).length;
  const rows: FindingRow[] = evaluated.map((e) => ({
    pertanyaan: trunc(e.question, 80),
    bagian: e.section?.title ?? (lang === 'id' ? 'Tidak ditemukan di panduan' : 'Not found in the guide'),
    kutipan: e.section ? trunc(e.section.body, 140) : '-',
  }));
  return {
    findings: {
      metrics: [
        { key: 'bab', label: L('Bagian panduan terbaca', 'Guide sections read'), value: String(ds.sections.length) },
        { key: 'pertanyaan', label: L('Pertanyaan staf dihitung', 'Staff questions counted'), value: String(evaluated.length) },
        { key: 'terjawab', label: L('Terjawab dengan rujukan bab', 'Answered with a chapter reference'), value: String(answered) },
        { key: 'belum_ada', label: L('Belum diatur di panduan', 'Not covered in the guide'), value: String(evaluated.length - answered) },
      ],
      rows,
      columns: ['pertanyaan', 'bagian', 'kutipan'],
    },
    primary: evaluated[rowIndex] ?? null,
    answeredCount: answered,
  };
}


