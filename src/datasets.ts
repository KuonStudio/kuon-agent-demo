/**
 * Dataset aktif per run: pack contoh (data/packs/<scenario>/) atau upload
 * pengunjung. Semua file hanya di memori; tidak ada yang ditulis ke disk.
 * Parser CSV/JSON/ICS + pemetaan header alias ID/EN dengan error ramah
 * berbahasa Indonesia menyebut kolom yang terdeteksi dan yang kurang.
 */

export const MAX_FILE_BYTES = 2_000_000;
export const MAX_ROWS_PER_FILE = 5000;

export class DatasetError extends Error {
  readonly code = 'dataset_invalid';
  constructor(message: string) {
    super(message);
    this.name = 'DatasetError';
  }
}

export interface UploadFileInput {
  name: string;
  content: string;
}

export interface OrderRow {
  orderId: string;
  pelanggan: string;
  barang: string;
  tglOrder: string;
  tglJanjiKirim: string;
  statusTerakhir: string;
  tglStatus: string;
  kurir: string;
  kota: string;
}

export interface Complaint {
  orderId: string | null;
  text: string;
}

export interface CatalogRow {
  id: string;
  nama: string;
  harga: number;
  minOrder: number;
  satuan: string;
}

export interface SalonSlot {
  id: string;
  staff: string;
  hari: string;
  tanggal: string;
  startMin: number;
  durationMin: number;
  status: 'free' | 'booked' | 'blocked';
  holder: string;
}

export interface SalonRequest {
  nama: string;
  staf: string;
  hari: string;
  tanggal: string;
  jamMin: number;
  durasiMenit: number;
  layanan: string;
}

export interface DocPo { id: string; supplier: string; item: string; qty: number; hargaSatuan: number; tanggal: string }
export interface DocSj { id: string; poId: string; item: string; qtyDiterima: number; tanggal: string }
export interface DocInvoice { id: string; poId: string; supplier: string; item: string; qty: number; hargaSatuan: number; total: number; tanggal: string }
export interface ReceiptRow { tanggal: string; item: string; qtyDiterima: number; penerima: string; catatan: string }

export interface ReviewRow {
  platform: string;
  cabang: string;
  rating: number;
  teks: string;
  tanggal: string;
}

export interface GuideSection {
  id: string;
  title: string;
  body: string;
}

export type ScenarioDataset =
  | { kind: 'keluhan'; orders: OrderRow[]; complaints: Complaint[] }
  | { kind: 'katering'; catalog: CatalogRow[]; chats: string[]; production: Record<string, { capacity: number; booked: number }> }
  | { kind: 'salon'; schedule: SalonSlot[]; requests: SalonRequest[] }
  | { kind: 'pengadaan'; po: DocPo; sj: DocSj; invoice: DocInvoice; receipts: ReceiptRow[] }
  | { kind: 'ulasan'; reviews: ReviewRow[] }
  | { kind: 'sdm'; guideText: string; sections: GuideSection[]; questions: string[] };

export const SCENARIO_IDS = [
  'keluhan-toko-online',
  'chat-katering',
  'reservasi-salon',
  'pengadaan-restoran',
  'ulasan-kedai-kopi',
  'tanya-sdm',
] as const;

export function assertFileLimits(files: UploadFileInput[]): void {
  for (const f of files) {
    const bytes = Buffer.byteLength(f.content, 'utf8');
    if (bytes > MAX_FILE_BYTES) {
      throw new DatasetError(`File "${f.name}" terlalu besar (${(bytes / 1_000_000).toFixed(1)} MB). Batasnya 2 MB per file — persempit datanya lalu coba lagi.`);
    }
    if (f.name.toLowerCase().endsWith('.xlsx') || f.name.toLowerCase().endsWith('.xls')) {
      throw new DatasetError(`File "${f.name}" berformat Excel (.xlsx). Versi demo ini membaca CSV/TXT/ICS/JSON — simpan ulang file-nya sebagai CSV (Save As → CSV) lalu unggah lagi.`);
    }
  }
}

export function slugify(s: string): string {
  return s.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 60) || 'item';
}

export function normalizeHeader(h: string): string {
  return h.trim().toLowerCase().replace(/^﻿/, '').replace(/[^a-z0-9]+/g, '_').replace(/^_+|_+$/g, '');
}

export interface ParsedCsv {
  headers: string[];
  rows: Record<string, string>[];
}

export function parseCsvText(text: string, fileName: string): ParsedCsv {
  const clean = text.replace(/^\uFEFF/, '');
  const firstLine = clean.split(/\r?\n/, 1)[0] ?? '';
  const delimiter = (firstLine.match(/;/g)?.length ?? 0) > (firstLine.match(/,/g)?.length ?? 0) ? ';' : ',';
  const table: string[][] = [];
  let row: string[] = [];
  let cell = '';
  let inQuotes = false;
  const pushCell = () => { row.push(cell); cell = ''; };
  const pushRow = () => { pushCell(); table.push(row); row = []; };
  for (let i = 0; i < clean.length; i++) {
    const ch = clean[i];
    if (inQuotes) {
      if (ch === '"') {
        if (clean[i + 1] === '"') { cell += '"'; i++; } else inQuotes = false;
      } else cell += ch;
    } else if (ch === '"') inQuotes = true;
    else if (ch === delimiter) pushCell();
    else if (ch === '\n') pushRow();
    else if (ch !== '\r') cell += ch;
  }
  if (cell !== '' || row.length > 0) pushRow();
  const nonEmpty = table.filter((r) => r.some((c) => c.trim() !== ''));
  if (nonEmpty.length < 2) {
    throw new DatasetError(`File "${fileName}" belum berisi baris data. Pastikan baris pertama adalah header kolom, lalu ada baris datanya.`);
  }
  const headers = nonEmpty[0].map((h) => normalizeHeader(h));
  const dataRows = nonEmpty.slice(1);
  if (dataRows.length > MAX_ROWS_PER_FILE) {
    throw new DatasetError(`File "${fileName}" punya ${dataRows.length} baris data, melebihi batas demo ${MAX_ROWS_PER_FILE} baris. Persempit datanya lalu coba lagi.`);
  }
  const rows = dataRows.map((r) => {
    const rec: Record<string, string> = {};
    headers.forEach((h, idx) => { rec[h] = (r[idx] ?? '').trim(); });
    return rec;
  });
  return { headers, rows };
}

const MONTHS_ID: Record<string, string> = {
  jan: '01', januari: '01', feb: '02', februari: '02', mar: '03', maret: '03',
  apr: '04', april: '04', mei: '05', jun: '06', juni: '06', jul: '07', juli: '07',
  agu: '08', agustus: '08', sep: '09', september: '09', okt: '10', oktober: '10',
  nov: '11', november: '11', des: '12', desember: '12',
};

/** Normalisasi tanggal ke ISO yyyy-mm-dd (bisa dibandingkan sebagai string). Kosong bila tak terbaca. */
export function parseDateId(raw: string): string {
  const s = (raw ?? '').trim();
  if (!s) return '';
  let m = s.match(/^(\d{4})-(\d{1,2})-(\d{1,2})/);
  if (m) return `${m[1]}-${m[2].padStart(2, '0')}-${m[3].padStart(2, '0')}`;
  m = s.match(/^(\d{1,2})[/-](\d{1,2})[/-](\d{4})/);
  if (m) return `${m[3]}-${m[2].padStart(2, '0')}-${m[1].padStart(2, '0')}`;
  m = s.match(/^(\d{1,2})\s+([A-Za-z]+)\s+(\d{4})$/);
  if (m && MONTHS_ID[m[2].toLowerCase()]) return `${m[3]}-${MONTHS_ID[m[2].toLowerCase()]}-${m[1].padStart(2, '0')}`;
  return '';
}

/** "Rp45.000" / "45,000" / "45000" -> angka. NaN bila tak terbaca. */
export function parseNumberId(raw: unknown): number {
  if (typeof raw === 'number') return raw;
  const s = String(raw ?? '').replace(/rp/gi, '').replace(/\s+/g, '').trim();
  if (!s) return NaN;
  let t = s.replace(/[^0-9.,-]/g, '');
  if (t.includes('.') && t.includes(',')) t = t.replace(/\./g, '').replace(',', '.');
  else if (/^\d{1,3}(\.\d{3})+$/.test(t)) t = t.replace(/\./g, '');
  else if (/^\d{1,3}(,\d{3})+$/.test(t)) t = t.replace(/,/g, '');
  else t = t.replace(',', '.');
  return Number(t);
}

/** "10.00" / "10:00" / "9.30" -> menit sejak tengah malam. NaN bila tak terbaca. */
export function parseTimeMin(raw: unknown): number {
  const m = String(raw ?? '').trim().match(/^(\d{1,2})[:.](\d{2})/);
  if (!m) return NaN;
  return Number(m[1]) * 60 + Number(m[2]);
}

export function formatTimeMin(min: number): string {
  return `${String(Math.floor(min / 60)).padStart(2, '0')}.${String(min % 60).padStart(2, '0')}`;
}

type AliasMap = Record<string, string[]>;

function pickField(row: Record<string, string>, aliases: string[]): string {
  for (const a of aliases) {
    const v = row[a];
    if (v !== undefined && v !== '') return v;
  }
  return '';
}

function missingColumnsError(fileName: string, parsed: ParsedCsv, aliasMap: AliasMap, required: string[]): DatasetError {
  const detected = parsed.headers.filter(Boolean).join(', ') || '(tidak terbaca)';
  const missing = required.filter((r) => !parsed.headers.includes(r));
  const accepted = required.map((r) => `${r} (${aliasMap[r].join('/')})`).join('; ');
  return new DatasetError(
    `Kolom wajib belum ada di file "${fileName}": ${missing.join(', ')}. Kolom yang terbaca: ${detected}. ` +
      `Samakan nama kolomnya dengan salah satu sebutan ini: ${accepted}.`,
  );
}

function requireColumns(fileName: string, parsed: ParsedCsv, aliasMap: AliasMap, required: string[]): void {
  if (required.some((r) => !parsed.headers.includes(r))) throw missingColumnsError(fileName, parsed, aliasMap, required);
}

const nameHas = (name: string, ...words: string[]) => words.some((w) => name.toLowerCase().includes(w));
const isCsvName = (name: string) => /\.csv$/i.test(name);
const isJsonName = (name: string) => /\.json$/i.test(name);
const isTextName = (name: string) => /\.(txt|md)$/i.test(name);
export const looksCsv = (content: string) => {
  const first = content.replace(/^\uFEFF/, '').split(/\r?\n/, 1)[0] ?? '';
  if (!/[,;]/.test(first)) return false;
  const delimiter = (first.match(/;/g)?.length ?? 0) > (first.match(/,/g)?.length ?? 0) ? ';' : ',';
  const fields = first.split(delimiter).map((f) => f.trim().replace(/^"|"$/g, ''));
  // Header sungguhan: tiap field pendek berbentuk nama kolom (bukan kalimat chat).
  return fields.length >= 2 && fields.every((f) => /^[A-Za-z][A-Za-z0-9_ ]{0,29}$/.test(f));
};

/** Peran tiap file upload per skenario, dari nama file lalu isi (tempelan teks). */
export function assignFileRoles(scenarioId: string, files: UploadFileInput[]): Map<string, UploadFileInput> {
  const roles = new Map<string, UploadFileInput>();
  const set = (role: string, f: UploadFileInput) => { if (!roles.has(role)) roles.set(role, f); };
  const textLines = (content: string) => content.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
  for (const f of files) {
    const n = f.name.toLowerCase();
    const content = f.content ?? '';
    switch (scenarioId) {
      case 'keluhan-toko-online':
        if (nameHas(n, 'komplain', 'complaint', 'chat') || (isTextName(n) && !looksCsv(content))) set('complaints', f);
        else set('orders', f);
        break;
      case 'chat-katering':
        if (nameHas(n, 'katalog', 'catalog', 'menu')) set('catalog', f);
        else if (nameHas(n, 'slot', 'produksi', 'production')) set('production', f);
        else if (nameHas(n, 'chat')) set('chats', f);
        else if (isJsonName(n)) set(/kapasitas|terisi|capacity/i.test(content) ? 'production' : 'catalog', f);
        else if (isCsvName(n) || looksCsv(content)) set('catalog', f);
        else set('chats', f);
        break;
      case 'reservasi-salon':
        if (/BEGIN:VCALENDAR/i.test(content) || /\.ics$/i.test(n)) set('schedule', f);
        else if (nameHas(n, 'jadwal', 'schedule', 'kalender', 'calendar')) set('schedule', f);
        else if (nameHas(n, 'request', 'permintaan', 'reservasi')) set('requests', f);
        else if (isJsonName(n)) set('schedule', f);
        else if (looksCsv(content)) {
          const head = (content.split(/\r?\n/, 1)[0] ?? '').toLowerCase();
          set(/status|keterangan|mulai/.test(head) && !/nama|layanan/.test(head) ? 'schedule' : 'requests', f);
        }
        break;
      case 'pengadaan-restoran':
        if (nameHas(n, 'penerimaan', 'receipt')) set('receipts', f);
        else if (nameHas(n, 'surat', 'jalan', 'sj-')) set('sj', f);
        else if (nameHas(n, 'invoice', 'tagihan', 'inv')) set('invoice', f);
        else if (nameHas(n, 'po')) set('po', f);
        else if (isJsonName(n) || content.trim().startsWith('{')) {
          try {
            const obj = JSON.parse(content) as Record<string, unknown>;
            if (obj.po || obj.surat_jalan || obj.suratJalan || obj.invoice) {
              set('po', { name: `${f.name}#po`, content: JSON.stringify(obj.po ?? obj.PO ?? {}) });
              set('sj', { name: `${f.name}#sj`, content: JSON.stringify(obj.surat_jalan ?? obj.suratJalan ?? obj.SJ ?? {}) });
              set('invoice', { name: `${f.name}#invoice`, content: JSON.stringify(obj.invoice ?? obj.faktur ?? {}) });
              break;
            }
          } catch { /* jatuh ke sniff bawah */ }
          set('po', f);
        }
        else set('receipts', f);
        break;
      case 'ulasan-kedai-kopi':
        set('reviews', f);
        break;
      case 'tanya-sdm':
        if (nameHas(n, 'panduan', 'guide', 'sop', 'handbook') || /^##\s+/m.test(content)) set('guide', f);
        else if (nameHas(n, 'pertanyaan', 'question')) set('questions', f);
        else if (textLines(content).length && !roles.has('guide')) set('questions', f);
        else set('guide', f);
        break;
      default:
        break;
    }
  }
  return roles;
}

export function parseComplaints(text: string): Complaint[] {
  return text.split(/\r?\n/).map((l) => l.trim()).filter(Boolean).map((line) => {
    const m = line.match(/#?\b([A-Za-z]{2,}-\d+|\d{3,})\b/);
    return { orderId: m ? m[1] : null, text: line };
  });
}

export function parseGuideSections(text: string): GuideSection[] {
  const sections: GuideSection[] = [];
  const parts = text.split(/^##\s+(.+)$/m);
  // parts[0] = prolog, lalu berpasangan judul/isi.
  for (let i = 1; i + 1 <= parts.length - 1; i += 2) {
    const title = parts[i].trim();
    const body = parts[i + 1].replace(/\s+/g, ' ').trim();
    if (title) sections.push({ id: slugify(title), title, body });
  }
  if (sections.length === 0 && text.trim()) {
    return [{ id: 'panduan', title: 'Panduan', body: text.replace(/\s+/g, ' ').trim() }];
  }
  return sections;
}

const ORDER_ALIASES: AliasMap = {
  order_id: ['order_id', 'orderid', 'id_pesanan', 'pesanan', 'no_pesanan', 'nomor_pesanan', 'order'],
  pelanggan: ['pelanggan', 'customer', 'nama_pelanggan', 'pembeli', 'nama'],
  barang: ['barang', 'item', 'produk'],
  tgl_order: ['tgl_order', 'tanggal_order', 'order_date', 'tgl_pesan', 'tanggal_pesan'],
  tgl_janji_kirim: ['tgl_janji_kirim', 'janji_kirim', 'tgl_janji', 'tanggal_janji', 'promised_date', 'janji'],
  status_terakhir: ['status_terakhir', 'status', 'last_status', 'status_pengiriman'],
  tgl_status: ['tgl_status', 'tanggal_status', 'status_date'],
  kurir: ['kurir', 'courier', 'ekspedisi'],
  kota: ['kota', 'city', 'kota_tujuan', 'tujuan'],
};

const CATALOG_ALIASES: AliasMap = {
  nama: ['nama', 'nama_menu', 'menu', 'item', 'produk', 'name'],
  harga: ['harga', 'harga_satuan', 'price', 'price_idr', 'harga_idr'],
  min_order: ['min_order', 'pesanan_minimum', 'minimum', 'min'],
  satuan: ['satuan', 'unit', 'kemasan'],
};

const REQUEST_ALIASES: AliasMap = {
  nama: ['nama', 'nama_pelanggan', 'pelanggan', 'customer'],
  staf: ['staf', 'staff', 'terapis'],
  hari: ['hari', 'day', 'hari_reservasi'],
  tanggal: ['tanggal', 'date', 'tgl'],
  jam_mulai: ['jam_mulai', 'mulai', 'jam', 'waktu', 'jam_reservasi', 'time'],
  durasi_menit: ['durasi_menit', 'durasi', 'duration_menit', 'duration'],
  layanan: ['layanan', 'service', 'treatment'],
};

const RECEIPT_ALIASES: AliasMap = {
  tanggal: ['tanggal', 'date', 'tgl'],
  item: ['item', 'barang', 'nama'],
  qty_diterima: ['qty_diterima', 'jumlah_diterima', 'qty', 'jumlah'],
  penerima: ['penerima', 'receiver', 'gudang'],
  catatan: ['catatan', 'note', 'keterangan'],
};

const REVIEW_ALIASES: AliasMap = {
  platform: ['platform', 'sumber', 'channel'],
  cabang: ['cabang', 'outlet', 'branch', 'lokasi'],
  rating: ['rating', 'bintang', 'score', 'skor'],
  teks: ['teks', 'text', 'ulasan', 'review', 'komentar'],
  tanggal: ['tanggal', 'date', 'tgl'],
};

function parseJsonFile(file: UploadFileInput): unknown {
  try {
    return JSON.parse(file.content);
  } catch {
    throw new DatasetError(`File "${file.name}" bukan JSON yang valid. Periksa kembali isinya lalu coba lagi.`);
  }
}

function asRecord(v: unknown): Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v) ? (v as Record<string, unknown>) : {};
}

function fieldOf(obj: Record<string, unknown>, ...names: string[]): unknown {
  for (const n of names) if (obj[n] !== undefined) return obj[n];
  const lower = new Map(Object.keys(obj).map((k) => [normalizeHeader(k), obj[k]]));
  for (const n of names) {
    const v = lower.get(normalizeHeader(n));
    if (v !== undefined) return v;
  }
  return undefined;
}

function strField(obj: Record<string, unknown>, ...names: string[]): string {
  const v = fieldOf(obj, ...names);
  return v === undefined || v === null ? '' : String(v).trim();
}

function numField(obj: Record<string, unknown>, ...names: string[]): number {
  return parseNumberId(fieldOf(obj, ...names));
}

function buildKeluhan(roles: Map<string, UploadFileInput>): ScenarioDataset {
  const ordersFile = roles.get('orders');
  if (!ordersFile) throw new DatasetError('File orders.csv belum ada. Unggah CSV pesanan (dengan kolom order_id dan status_terakhir) untuk skenario ini.');
  const parsed = parseCsvText(ordersFile.content, ordersFile.name);
  requireColumns(ordersFile.name, parsed, ORDER_ALIASES, ['order_id', 'status_terakhir']);
  const orders: OrderRow[] = parsed.rows.map((r) => ({
    orderId: pickField(r, ORDER_ALIASES.order_id),
    pelanggan: pickField(r, ORDER_ALIASES.pelanggan),
    barang: pickField(r, ORDER_ALIASES.barang),
    tglOrder: parseDateId(pickField(r, ORDER_ALIASES.tgl_order)),
    tglJanjiKirim: parseDateId(pickField(r, ORDER_ALIASES.tgl_janji_kirim)),
    statusTerakhir: pickField(r, ORDER_ALIASES.status_terakhir),
    tglStatus: parseDateId(pickField(r, ORDER_ALIASES.tgl_status)),
    kurir: pickField(r, ORDER_ALIASES.kurir),
    kota: pickField(r, ORDER_ALIASES.kota),
  })).filter((o) => o.orderId !== '');
  const complaintsFile = roles.get('complaints');
  return { kind: 'keluhan', orders, complaints: complaintsFile ? parseComplaints(complaintsFile.content) : [] };
}

function buildKatering(roles: Map<string, UploadFileInput>): ScenarioDataset {
  const catalogFile = roles.get('catalog');
  if (!catalogFile) throw new DatasetError('File katalog.csv belum ada. Unggah CSV menu (dengan kolom nama dan harga) untuk skenario ini.');
  const parsed = parseCsvText(catalogFile.content, catalogFile.name);
  requireColumns(catalogFile.name, parsed, CATALOG_ALIASES, ['nama', 'harga']);
  const catalog: CatalogRow[] = parsed.rows.map((r) => {
    const nama = pickField(r, CATALOG_ALIASES.nama);
    const minOrder = parseNumberId(pickField(r, CATALOG_ALIASES.min_order));
    return {
      id: slugify(nama || 'item'),
      nama,
      harga: parseNumberId(pickField(r, CATALOG_ALIASES.harga)),
      minOrder: Number.isFinite(minOrder) && minOrder > 0 ? minOrder : 1,
      satuan: pickField(r, CATALOG_ALIASES.satuan) || 'paket',
    };
  }).filter((c) => c.nama !== '' && Number.isFinite(c.harga));
  const chatsFile = roles.get('chats');
  const chats = chatsFile ? chatsFile.content.split(/\r?\n/).map((l) => l.trim()).filter(Boolean) : [];
  const production: Record<string, { capacity: number; booked: number }> = {};
  const prodFile = roles.get('production');
  if (prodFile) {
    const data = parseJsonFile(prodFile);
    const entries: Array<[string, Record<string, unknown>]> = Array.isArray(data)
      ? data.map((d) => [strField(asRecord(d), 'hari', 'day'), asRecord(d)])
      : Object.entries(asRecord(data)).map(([k, v]) => [k, asRecord(v)]);
    for (const [day, v] of entries) {
      if (!day) continue;
      production[day] = {
        capacity: numField(v, 'kapasitas', 'kapasitas_kotak', 'capacity', 'total'),
        booked: numField(v, 'terisi', 'terpakai', 'booked', 'sudah_pesan'),
      };
    }
    for (const [day, v] of Object.entries(production)) {
      if (!Number.isFinite(v.capacity)) production[day] = { capacity: 0, booked: 0 };
      else if (!Number.isFinite(v.booked)) production[day].booked = 0;
    }
  }
  return { kind: 'katering', catalog, chats, production };
}

const HARI_NAMES = ['Minggu', 'Senin', 'Selasa', 'Rabu', 'Kamis', 'Jumat', 'Sabtu'];

function slotStatusFromRaw(raw: string): SalonSlot['status'] {
  const s = raw.toLowerCase().trim();
  if (/bebas|kosong|free|available/.test(s)) return 'free';
  if (/istirahat|blocked|block|tutup/.test(s)) return 'blocked';
  return 'booked';
}

function slotsFromJson(file: UploadFileInput): SalonSlot[] {
  const data = parseJsonFile(file);
  if (!Array.isArray(data)) {
    throw new DatasetError(`File jadwal "${file.name}" harus berupa array slot JSON (atau file .ics). Contoh kolom: staff, hari, mulai, durasi_menit, status.`);
  }
  if (data.length > MAX_ROWS_PER_FILE) throw new DatasetError(`File "${file.name}" punya ${data.length} slot, melebihi batas demo ${MAX_ROWS_PER_FILE}.`);
  return data.map((raw, idx) => {
    const o = asRecord(raw);
    const staff = strField(o, 'staff', 'staf') || 'Rani';
    const hari = strField(o, 'hari', 'day');
    const mulaiRaw = fieldOf(o, 'mulai', 'jam_mulai', 'start', 'jam');
    const startMin = typeof mulaiRaw === 'number' ? mulaiRaw : parseTimeMin(mulaiRaw);
    const dur = numField(o, 'durasi_menit', 'durasi', 'duration_menit', 'duration');
    const tanggal = parseDateId(strField(o, 'tanggal', 'date', 'tgl'));
    const hariFinal = hari || (tanggal ? HARI_NAMES[new Date(`${tanggal}T00:00:00Z`).getUTCDay()] : 'Sabtu');
    const mulaiLabel = Number.isFinite(startMin) ? formatTimeMin(startMin) : '09.00';
    return {
      id: strField(o, 'id') || slugify(`${staff}-${hariFinal}-${mulaiLabel}`) || `slot-${idx}`,
      staff,
      hari: hariFinal,
      tanggal,
      startMin: Number.isFinite(startMin) ? startMin : 540,
      durationMin: Number.isFinite(dur) && dur > 0 ? dur : 45,
      status: slotStatusFromRaw(strField(o, 'status', 'keterangan_status')),
      holder: strField(o, 'keterangan', 'holder', 'pelanggan', 'catatan'),
    };
  });
}

function slotsFromIcs(file: UploadFileInput): SalonSlot[] {
  const events = [...file.content.matchAll(/BEGIN:VEVENT([\s\S]*?)END:VEVENT/g)].map((m) => {
    const block = m[1];
    const get = (key: string) => block.match(new RegExp(`^${key}(?:;[^:\\r\\n]*)?:(.*)$`, 'm'))?.[1]?.trim() ?? '';
    const parseDt = (v: string) => {
      const mm = v.match(/^(\d{4})(\d{2})(\d{2})(?:T(\d{2})(\d{2}))?/);
      if (!mm) return { tanggal: '', min: NaN };
      return { tanggal: `${mm[1]}-${mm[2]}-${mm[3]}`, min: mm[4] ? Number(mm[4]) * 60 + Number(mm[5]) : 540 };
    };
    const start = parseDt(get('DTSTART'));
    const end = parseDt(get('DTEND'));
    if (!start.tanggal) throw new DatasetError(`Waktu mulai di "${file.name}" tidak terbaca. Periksa DTSTART di kalender.`);
    const summary = get('SUMMARY').replace(/\\,/g, ',');
    const desc = get('DESCRIPTION');
    const staffMatch = desc.match(/staf\s*:\s*([A-Za-z ]+)/i) ?? summary.match(/^([A-Za-z]+)\s*[-–—]/);
    const hari = start.tanggal ? HARI_NAMES[new Date(`${start.tanggal}T00:00:00Z`).getUTCDay()] : '';
    return {
      id: slugify(`${staffMatch?.[1] ?? 'staf'}-${start.tanggal}-${start.min}`),
      staff: (staffMatch?.[1] ?? 'Rani').trim(),
      hari,
      tanggal: start.tanggal,
      startMin: start.min,
      durationMin: Number.isFinite(end.min) && Number.isFinite(start.min) && end.min > start.min ? end.min - start.min : 45,
      status: 'booked' as const,
      holder: summary,
    };
  });
  if (events.length === 0) {
    throw new DatasetError(`File ICS "${file.name}" tidak berisi acara (BEGIN:VEVENT). Ekspor kalender yang berisi janji terisi, lalu coba lagi.`);
  }
  return events;
}

function buildSalon(roles: Map<string, UploadFileInput>): ScenarioDataset {
  const scheduleFile = roles.get('schedule');
  const schedule = scheduleFile
    ? (/BEGIN:VCALENDAR/i.test(scheduleFile.content) || /\.ics$/i.test(scheduleFile.name) ? slotsFromIcs(scheduleFile) : slotsFromJson(scheduleFile))
    : [];
  const reqFile = roles.get('requests');
  let requests: SalonRequest[] = [];
  if (reqFile) {
    const parsed = parseCsvText(reqFile.content, reqFile.name);
    requireColumns(reqFile.name, parsed, REQUEST_ALIASES, ['staf', 'jam_mulai']);
    requests = parsed.rows.map((r) => ({
      nama: pickField(r, REQUEST_ALIASES.nama),
      staf: pickField(r, REQUEST_ALIASES.staf),
      hari: pickField(r, REQUEST_ALIASES.hari),
      tanggal: parseDateId(pickField(r, REQUEST_ALIASES.tanggal)),
      jamMin: parseTimeMin(pickField(r, REQUEST_ALIASES.jam_mulai)),
      durasiMenit: (() => { const d = parseNumberId(pickField(r, REQUEST_ALIASES.durasi_menit)); return Number.isFinite(d) && d > 0 ? d : 45; })(),
      layanan: pickField(r, REQUEST_ALIASES.layanan),
    })).filter((r) => r.staf !== '' && Number.isFinite(r.jamMin));
  }
  return { kind: 'salon', schedule, requests };
}

function buildPengadaan(roles: Map<string, UploadFileInput>): ScenarioDataset {
  const poFile = roles.get('po');
  const sjFile = roles.get('sj');
  const invFile = roles.get('invoice');
  const missing: string[] = [];
  if (!poFile) missing.push('po.json (pesanan)');
  if (!sjFile) missing.push('surat_jalan.json');
  if (!invFile) missing.push('invoice.json (tagihan)');
  if (missing.length > 0) {
    throw new DatasetError(`Dokumen pengadaan belum lengkap: kurang ${missing.join(', ')}. Unggah ketiganya (atau satu JSON berisi kunci po, surat_jalan, invoice).`);
  }
  const poO = asRecord(parseJsonFile(poFile!));
  const sjO = asRecord(parseJsonFile(sjFile!));
  const invO = asRecord(parseJsonFile(invFile!));
  const po: DocPo = {
    id: strField(poO, 'id', 'po_id', 'nomor') || poFile!.name,
    supplier: strField(poO, 'supplier', 'pemasok', 'vendor'),
    item: strField(poO, 'item', 'barang', 'nama'),
    qty: numField(poO, 'qty', 'jumlah', 'quantity'),
    hargaSatuan: numField(poO, 'harga_satuan', 'harga', 'unit_price', 'price'),
    tanggal: parseDateId(strField(poO, 'tanggal', 'date', 'tgl')),
  };
  const sj: DocSj = {
    id: strField(sjO, 'id', 'sj_id', 'nomor') || sjFile!.name,
    poId: strField(sjO, 'po_id', 'po') || po.id,
    item: strField(sjO, 'item', 'barang', 'nama') || po.item,
    qtyDiterima: numField(sjO, 'qty_diterima', 'jumlah_diterima', 'qty', 'jumlah'),
    tanggal: parseDateId(strField(sjO, 'tanggal', 'date', 'tgl')),
  };
  const invoiceTotal = numField(invO, 'total', 'nominal', 'amount');
  const invQty = numField(invO, 'qty', 'jumlah', 'quantity');
  const invPrice = numField(invO, 'harga_satuan', 'harga', 'unit_price', 'price');
  const invoice: DocInvoice = {
    id: strField(invO, 'id', 'invoice_id', 'nomor') || invFile!.name,
    poId: strField(invO, 'po_id', 'po') || po.id,
    supplier: strField(invO, 'supplier', 'pemasok', 'vendor') || po.supplier,
    item: strField(invO, 'item', 'barang', 'nama') || po.item,
    qty: invQty,
    hargaSatuan: invPrice,
    total: Number.isFinite(invoiceTotal) && invoiceTotal > 0 ? invoiceTotal : invQty * invPrice,
    tanggal: parseDateId(strField(invO, 'tanggal', 'date', 'tgl')),
  };
  const receiptsFile = roles.get('receipts');
  let receipts: ReceiptRow[] = [];
  if (receiptsFile) {
    const parsed = parseCsvText(receiptsFile.content, receiptsFile.name);
    receipts = parsed.rows.map((r) => ({
      tanggal: parseDateId(pickField(r, RECEIPT_ALIASES.tanggal)),
      item: pickField(r, RECEIPT_ALIASES.item),
      qtyDiterima: parseNumberId(pickField(r, RECEIPT_ALIASES.qty_diterima)),
      penerima: pickField(r, RECEIPT_ALIASES.penerima),
      catatan: pickField(r, RECEIPT_ALIASES.catatan),
    }));
  }
  return { kind: 'pengadaan', po, sj, invoice, receipts };
}

function buildUlasan(roles: Map<string, UploadFileInput>): ScenarioDataset {
  const file = roles.get('reviews');
  if (!file) throw new DatasetError('File ulasan.csv belum ada. Unggah CSV ulasan (dengan kolom rating dan teks) untuk skenario ini.');
  const parsed = parseCsvText(file.content, file.name);
  requireColumns(file.name, parsed, REVIEW_ALIASES, ['rating', 'teks']);
  const reviews = parsed.rows.map((r) => ({
    platform: pickField(r, REVIEW_ALIASES.platform),
    cabang: pickField(r, REVIEW_ALIASES.cabang),
    rating: parseNumberId(pickField(r, REVIEW_ALIASES.rating)),
    teks: pickField(r, REVIEW_ALIASES.teks),
    tanggal: parseDateId(pickField(r, REVIEW_ALIASES.tanggal)),
  })).filter((r) => r.teks !== '');
  return { kind: 'ulasan', reviews };
}

function buildSdm(roles: Map<string, UploadFileInput>): ScenarioDataset {
  const guideFile = roles.get('guide');
  const qFile = roles.get('questions');
  const guideText = guideFile?.content ?? '';
  const questions = qFile
    ? qFile.content.split(/\r?\n/).map((l) => l.replace(/^\s*(?:[-*•]|\d+[.)])\s*/, '').trim()).filter(Boolean)
    : [];
  return { kind: 'sdm', guideText, sections: parseGuideSections(guideText), questions };
}

/** Membangun dataset dari file-file terpilih. Bila peran wajib kurang, lempar DatasetError ramah. */
export function buildDataset(scenarioId: string, files: UploadFileInput[]): ScenarioDataset {
  assertFileLimits(files);
  const roles = assignFileRoles(scenarioId, files);
  switch (scenarioId) {
    case 'keluhan-toko-online': return buildKeluhan(roles);
    case 'chat-katering': return buildKatering(roles);
    case 'reservasi-salon': return buildSalon(roles);
    case 'pengadaan-restoran': return buildPengadaan(roles);
    case 'ulasan-kedai-kopi': return buildUlasan(roles);
    case 'tanya-sdm': return buildSdm(roles);
    default: throw new DatasetError(`Skenario "${scenarioId}" tidak dikenal.`);
  }
}

export interface PreviewFile {
  name: string;
  columns: string[];
  rows: Record<string, string>[];
  totalRows: number;
}

/** Pratinjau generik per file (≤10 baris) untuk panel data; tidak mengubah dataset. */
export function previewFiles(files: UploadFileInput[]): PreviewFile[] {
  return files.map((f) => {
    const content = f.content ?? '';
    try {
      if (/BEGIN:VCALENDAR/i.test(content) || /\.ics$/i.test(f.name)) {
        const slots = slotsFromIcs(f);
        const rows = slots.slice(0, 10).map((s) => ({
          staf: s.staff, hari: s.hari, tanggal: s.tanggal, mulai: formatTimeMin(s.startMin), durasi_menit: String(s.durationMin), keterangan: s.holder,
        }));
        return { name: f.name, columns: ['staf', 'hari', 'tanggal', 'mulai', 'durasi_menit', 'keterangan'], rows, totalRows: slots.length };
      }
      if (isJsonName(f.name) || content.trim().startsWith('{') || content.trim().startsWith('[')) {
        const data = parseJsonFile(f);
        if (Array.isArray(data)) {
          const cols = [...new Set(data.flatMap((d) => Object.keys(asRecord(d))))].slice(0, 8);
          return {
            name: f.name, columns: cols,
            rows: data.slice(0, 10).map((d) => Object.fromEntries(cols.map((c) => [c, String(asRecord(d)[c] ?? '')]))),
            totalRows: data.length,
          };
        }
        const obj = asRecord(data);
        const subArrays = Object.values(obj).filter(Array.isArray);
        if (subArrays.length === 1 && subArrays[0].length > 0 && typeof subArrays[0][0] === 'object') {
          const arr = subArrays[0] as Record<string, unknown>[];
          const cols = [...new Set(arr.flatMap((d) => Object.keys(d)))].slice(0, 8);
          return { name: f.name, columns: cols, rows: arr.slice(0, 10).map((d) => Object.fromEntries(cols.map((c) => [c, String(d[c] ?? '')]))), totalRows: arr.length };
        }
        return {
          name: f.name, columns: ['kunci', 'nilai'],
          rows: Object.entries(obj).slice(0, 10).map(([k, v]) => ({ kunci: k, nilai: typeof v === 'object' ? JSON.stringify(v) : String(v) })),
          totalRows: Object.keys(obj).length,
        };
      }
      if (isCsvName(f.name) || f.name.startsWith('tempelan') && looksCsv(content)) {
        const parsed = parseCsvText(content, f.name);
        const cols = parsed.headers.filter(Boolean);
        return {
          name: f.name, columns: cols,
          rows: parsed.rows.slice(0, 10).map((r) => Object.fromEntries(cols.map((c) => [c, r[c] ?? '']))),
          totalRows: parsed.rows.length,
        };
      }
    } catch {
      return { name: f.name, columns: ['pesan'], rows: [{ pesan: 'File ini tidak bisa dipratinjau sebagai tabel.' }], totalRows: 0 };
    }
    const lines = content.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
    return { name: f.name, columns: ['baris'], rows: lines.slice(0, 10).map((l) => ({ baris: l })), totalRows: lines.length };
  });
}


