import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import { getTool } from './tools.js';
import type { Lang } from './types.js';
import { formatRupiah, type Store } from './store.js';
import { formatTimeMin, parseNumberId, slugify, type CatalogRow, type ScenarioDataset } from './datasets.js';
import { tryLoadPackDataset } from './packs.js';
import {
  datasetAsOf, evaluateSalonRequest, freeSlotsFor, guideMatch, isDeliveredStatus, isLateOrder,
  keluhanCheck, parseChatRequest, pengadaanCheck, productionForDay,
  sdmCheck, slotLabel, ulasanCheck,
} from './checks.js';

/**
 * Percakapan chat sesi untuk ruang kerja utama /demo-agentic.
 *
 * Satu sesi = satu katalog sandbox di memori server (salinan 15 menu pack
 * chat-katering + produk baru sesi ini), satu draf produk, satu draf
 * penawaran. Tulis hanya terjadi lewat tombol Simpan/Setujui di UI yang
 * memanggil endpoint keputusan server; server menerbitkan approval token
 * satu kali yang terikat (sessionId, draftId, version) lalu memanggil
 * tool `simpan_menu_katalog` internal. Teks chat biasa ("setuju") dan
 * panggilan MCP langsung tanpa token sama-sama ditolak untuk menulis.
 *
 * Jalur percakapan ini berbasis aturan deterministik di server (bukan
 * model Kuon 1 live): setiap langkah memilih tool berdasarkan hasil tool
 * sebelumnya dan jejaknya disimpan apa adanya di pesan asisten.
 */

export type { Lang };

export interface SessionCatalogItem extends CatalogRow {
  kategori: string;
  deskripsi: string;
  isNew?: boolean;
}

export interface ChatTraceStep {
  tool: string;
  summary: string;
  detail?: unknown;
}

export interface ChatMessage {
  id: string;
  context?: ChatContext;
  role: 'user' | 'assistant';
  text: string;
  ts: string;
  trace?: ChatTraceStep[];
}

export interface ProductDraft {
  id: string;
  version: number;
  nama: string;
  harga: number | null;
  minOrder: number | null;
  satuan: string;
  kategori: string;
  deskripsi: string;
  status: 'collecting' | 'ready';
  missing: Array<'harga' | 'minOrder'>;
  duplicateOf: { id: string; nama: string; harga: number; minOrder: number; satuan: string } | null;
  checks: string[];
}

export interface QuoteDraft {
  id: string;
  messageId?: string;
  itemId: string;
  nama: string;
  satuan?: string;
  harga: number;
  qty: number;
  day: string;
  total: number;
  minOrder: number;
  meetsMinimum: boolean;
  capacity: number;
  booked: number;
  remaining: number;
  fits: boolean;
  status: 'ready' | 'needs_attention' | 'approved';
  alternatives: Array<{ day: string; remaining: number }>;
  waText: string;
}

export interface ProductionDayView {
  day: string;
  capacity: number;
  booked: number;
  remaining: number;
}

export const CASE_IDS = [
  'chat-katering', 'keluhan-toko-online', 'reservasi-salon',
  'pengadaan-restoran', 'ulasan-kedai-kopi', 'tanya-sdm',
] as const;
export type CaseId = (typeof CASE_IDS)[number];
export type ChatContext = CaseId | 'all';

export interface RecommendationView {
  id: string;
  label: string;
  detail: string;
  scenarioId: CaseId;
  actionId: string;
}

export interface PendingApprovalView {
  id: string;
  kind: string;
  title: string;
  text: string;
  approveLabel: string;
  scenarioId: CaseId;
}

export interface CaseFactView {
  id: CaseId;
  title: Record<Lang, string>;
  fact: Record<Lang, string>;
}

export interface ChatPanelsView {
  toko?: {
    total: number; lateCount: number; deliveredCount: number; asOf: string;
    lateOrders: Array<{ orderId: string; pelanggan: string; barang: string; status: string; kurir: string; kota: string; lateDays: number; checked: boolean }>;
  };
  salon?: {
    requests: number; conflicts: number;
    bookings: Array<{ bookingId: string; slotLabel: string; staff: string; customer: string; service: string }>;
    focusStaff: string; focusDay: string;
    freeSlots: Array<{ id: string; label: string }>;
    conflictRequests: Array<{ nama: string; staf: string; hari: string; jam: string; layanan: string }>;
  };
  pengadaan?: {
    poId: string; sjId: string; invoiceId: string; supplier: string; item: string;
    billedLabel: string; correctLabel: string; gapLabel: string; hasGap: boolean;
    receivedQty: number; orderedQty: number; priceVariancePct: number;
  };
  ulasan?: {
    total: number; avg: number; lowCount: number; branch: string | null;
    branches: Array<{ name: string; count: number; low: number; avg: number }>;
    topThemeLabel: string | null;
    samples: Array<{ cabang: string; rating: number; teks: string; tanggal: string }>;
  };
  sdm?: {
    sections: Array<{ id: string; title: string }>;
    questions: Array<{ index: number; text: string; answered: boolean; sectionTitle: string | null }>;
  };
}

export interface ChatSessionView {
  welcome?: Record<Lang, { text: string; suggestions: string[] }>;
  sessionId: string;
  lang: Lang;
  engine: 'rule-based';
  shop: { name: string; tagline: Record<Lang, string> };
  catalog: SessionCatalogItem[];
  production: ProductionDayView[];
  messages: ChatMessage[];
  draftProduct: ProductDraft | null;
  quote: QuoteDraft | null;
  suggestions: string[];
  recommendations: RecommendationView[];
  activeContext: ChatContext;
  contextMeta: { title: Record<Lang, string>; greeting: Record<Lang, string> };
  cases: CaseFactView[];
  panels: ChatPanelsView;
  pendingApproval: PendingApprovalView | null;
  lastArtifact: { kind: string; label: string; text?: string } | null;
  artifacts: string[];
  expiresAt: string;
}

export interface SalonBookingRec {
  bookingId: string; slotId: string; slotLabel: string; staff: string;
  customer: string; service: string;
}

export interface PendingApprovalState {
  id: string;
  kind: 'toko-tiket' | 'salon-booking' | 'pengadaan-klarifikasi' | 'ulasan-response' | 'sdm-answer' | 'sdm-hr';
  scenarioId: CaseId;
  title: Record<Lang, string>;
  text: string;
  approveLabel: Record<Lang, string>;
  orderId?: string;
  slotId?: string;
  slotLabel?: string;
  staff?: string;
  customer?: string;
  service?: string;
  branch?: string;
  question?: string;
}

export interface ChatSession {
  id: string;
  lang: Lang;
  createdAt: number;
  expiresAt: number;
  catalog: SessionCatalogItem[];
  production: Record<string, { capacity: number; booked: number }>;
  messages: ChatMessage[];
  draftProduct: ProductDraft | null;
  quote: QuoteDraft | null;
  pendingQuote: { itemId: string | null; qty: number | null; day: string | null } | null;
  suggestions: string[];
  suggestionsManual: boolean;
  lastCreatedId: string | null;
  activeContext: ChatContext;
  recommendations: RecommendationView[];
  offeredActions: Map<string, string>;
  paused: Map<ChatContext, Pick<ChatSession, 'pendingApproval' | 'suggestionsManual' | 'suggestions' | 'recommendations' | 'lastArtifact'>>;
  waitingForMenu: boolean;
  waitingForStaffDay: string | null;
  salonAwaitDay: string | null;
  tokoAwaitingNumber: boolean;
  lateListViewed: boolean;
  pendingApproval: PendingApprovalState | null;
  lastArtifact: { kind: string; label: string } | null;
  artifacts: string[];
  artifactTexts: Record<string, string>;
  // State per kasus — hanya milik sesi ini (tidak menyentuh store global).
  tokoChecked: string[];
  tokoLastOrderId: string | null;
  tokoLastDelayed: boolean;
  tokoTickets: Array<{ ticketId: string; orderId: string }>;
  salonBookings: SalonBookingRec[];
  salonCheckedKeys: string[];
  salonPending: { staff: string; hari: string; jamMin: number; durasiMenit: number; nama: string; layanan: string; options: Array<{ id: string; label: string }> } | null;
  salonSeq: number;
  pengadaanViewed: boolean;
  pengadaanApproved: boolean;
  ulasanBranch: string | null;
  ulasanRespondedBranches: string[];
  sdmLastIndex: number | null;
  sdmHandledIndexes: number[];
  lastIntentKind: string | null;
}

const SESSION_TTL_MS = 2 * 60 * 60 * 1000;
const MAX_SESSIONS = 500;
const MAX_MESSAGE_CHARS = 1000;
const MAX_MESSAGES = 200;
const MAX_NEW_PRODUCTS = 50;
const WEEK_ORDER = ['Senin', 'Selasa', 'Rabu', 'Kamis', 'Jumat', 'Sabtu', 'Minggu'];
const DAY_ALIASES: Record<string, string> = {
  senin: 'Senin', monday: 'Senin', selasa: 'Selasa', tuesday: 'Selasa', rabu: 'Rabu',
  wednesday: 'Rabu', kamis: 'Kamis', thursday: 'Kamis', jumat: 'Jumat', friday: 'Jumat',
  sabtu: 'Sabtu', saturday: 'Sabtu', minggu: 'Minggu', sunday: 'Minggu',
};
const UNITS = ['kotak', 'box', 'porsi', 'paket', 'pax', 'cup', 'orang'];
const QUOTE_WORDS = new Set([
  ...UNITS, ...Object.keys(DAY_ALIASES), 'boxes', 'menu', 'produk', 'untuk', 'hari', 'ini', 'itu', 'yang', 'dan',
  'dengan', 'order', 'pesan', 'buat', 'buatkan', 'penawaran', 'estimasi', 'hitung', 'harga', 'tolong',
  'ganti', 'ubah', 'jadi', 'ke', 'saja', 'aja', 'tadi', 'baru', 'jumlah', 'jumlahnya', 'ya', 'kalau',
  'make', 'a', 'quote', 'quotation', 'for', 'on', 'the', 'of', 'please', 'change', 'to', 'item', 'new', 'instead',
  'portions', 'packages', 'people', 'cups',
]);

const L = (lang: Lang, id: string, en: string) => (lang === 'id' ? id : en);
const nowIso = () => new Date().toISOString();
const trunc = (s: string, n: number) => (s.length > n ? `${s.slice(0, n - 1)}…` : s);

export function suggestKategori(nama: string): string {
  const n = nama.toLowerCase();
  if (/snack|kue/.test(n)) return 'Snack box';
  if (/prasmanan|buffet/.test(n)) return 'Prasmanan';
  if (/tumpeng/.test(n)) return 'Tumpeng';
  if (/salad|buah/.test(n)) return 'Salad & buah';
  if (/bubur/.test(n)) return 'Bubur & sarapan';
  if (/kopi|roti|meeting/.test(n)) return 'Paket meeting';
  if (/bento/.test(n)) return 'Bento anak';
  if (/liwet/.test(n)) return 'Paket nasi';
  return 'Nasi kotak';
}

/** Normalisasi nama untuk deteksi duplikat: kecil, tanpa tanda baca, tanpa awalan "Paket X —". */
export function normalizeMenuName(nama: string): string {
  let s = nama.toLowerCase().replace(/&/g, ' dan ');
  s = s.replace(/[^a-z0-9]+/g, ' ').trim();
  s = s.replace(/^paket [a-z0-9] /, '');
  return s.replace(/\s+/g, ' ');
}

function tokenSet(s: string): Set<string> {
  return new Set(normalizeMenuName(s).split(' ').filter(Boolean));
}

export function findDuplicate(catalog: SessionCatalogItem[], nama: string): SessionCatalogItem | null {
  const target = normalizeMenuName(nama);
  if (!target) return null;
  const byEqual = catalog.find((c) => normalizeMenuName(c.nama) === target);
  if (byEqual) return byEqual;
  const targetTokens = tokenSet(nama);
  if (targetTokens.size < 2) return null;
  return catalog.find((c) => {
    const ts = tokenSet(c.nama);
    return ts.size === targetTokens.size && [...targetTokens].every((t) => ts.has(t));
  }) ?? null;
}

/** Baca harga Indonesia: Rp35.000, 35rb, 35k, 35 ribu, 37,5rb, 35000. Mengembalikan rupiah bulat atau null. */
export function parsePriceId(text: string): number | null {
  const t = text.toLowerCase();
  const clean = (n: number) => (Number.isFinite(n) && n >= 1000 && n <= 20_000_000 ? Math.round(n) : null);
  // 37,5rb / 35 rb / 35k / 35 ribu
  const suffix = t.match(/(\d+(?:[.,]\d+)?)\s*(rb|ribu|k)\b/);
  if (suffix) {
    const raw = suffix[1].replace(/\./g, '').replace(',', '.');
    const v = clean(Number(raw) * 1000);
    if (v !== null) return v;
  }
  // Rp35.000 atau angka ribuan bertitik 35.000
  const dotted = t.match(/(\d{1,3}(?:\.\d{3})+)/);
  if (dotted) {
    const v = clean(Number(dotted[1].replace(/\./g, '')));
    if (v !== null) return v;
  }
  // rp35000 / Rp 35000
  const rpPlain = t.match(/rp\s*(\d{3,})/);
  if (rpPlain) {
    const v = clean(Number(rpPlain[1]));
    if (v !== null) return v;
  }
  // 35000 telanjang (hanya dipakai bila konteksnya memang harga)
  const plain = t.match(/\b(\d{4,8})\b/);
  if (plain) {
    const v = clean(Number(plain[1]));
    if (v !== null) return v;
  }
  return null;
}

export function parseFieldPrice(value: unknown): number | null {
  if (typeof value === 'number') {
    return Number.isFinite(value) && value >= 1000 && value <= 20_000_000 ? Math.round(value) : null;
  }
  if (typeof value !== 'string') return null;
  const direct = parseNumberId(value);
  if (Number.isFinite(direct) && direct >= 1000) {
    // "35rb" dibaca parseNumberId sebagai 35; suffix rb/k/ribu berarti ribuan.
    if (/\d\s*(rb|ribu|k)\b/i.test(value) && direct < 1000) return cleanThousands(direct);
    return direct <= 20_000_000 ? Math.round(direct) : null;
  }
  return parsePriceId(value);
}

function cleanThousands(n: number): number | null {
  const v = n * 1000;
  return v >= 1000 && v <= 20_000_000 ? v : null;
}

export function parseMinOrder(text: string): { qty: number; unit: string | null } | null {
  const m = text.toLowerCase().match(/(?:minimal|minimum|min\.?)\s*(?:pesanan\s*)?(\d+)\s*(kotak|box|porsi|paket|pax|cup|orang)?/);
  if (!m) return null;
  const qty = Number(m[1]);
  if (!Number.isInteger(qty) || qty < 1 || qty > 100_000) return null;
  return { qty, unit: m[2] ?? null };
}

export function parseDay(text: string): string | null {
  const lower = text.toLowerCase();
  for (const [alias, canonical] of Object.entries(DAY_ALIASES)) {
    if (new RegExp(`\\b${alias}\\b`).test(lower)) return canonical;
  }
  return null;
}

function parseQty(text: string): number | null {
  const m = text.match(/(\d{1,6})\s*(kotak|box|porsi|paket|pax|cup|orang)?\b/i);
  if (!m) return null;
  const n = Number(m[1]);
  return Number.isInteger(n) && n >= 1 ? n : null;
}

/** Ekstrak nama menu dari perintah buat/tambah. Mengembalikan nama bersih atau null. */
export function extractMenuName(text: string): string | null {
  const raw = text.trim();
  const quoted = raw.match(/(?:menu|produk|item)["'\u201C\u201D]?\s*["'\u201C]([^"'\u201D]{3,80})["'\u201D]/i)
    ?? raw.match(/["'\u201C]([^"'\u201D]{3,80})["'\u201D]/);
  let name = quoted?.[1]?.trim();
  if (!name) {
    const pattern = /(?:buatkan|buat|tambahkan|tambah|add|create|make)(?:\s+menu|\s+produk|\s+item|\s+menu item)?(?:\s+baru)?(?:\s+menu|\s+produk)?\s*[:\-]?\s+(.+)/i;
    const m = raw.match(pattern);
    if (!m) return null;
    name = m[1].trim();
  }
  // Potong klausa harga/minimum yang menempel pada nama.
  name = name
    .replace(/\s+(?:seharga|dengan harga|harga|price|sebesar|rp\s*\d.*|minimal\s*\d.*|minimum\s*\d.*|min\.?\s*\d.*)$/i, '')
    .replace(/,?\s*(?:seharga|dengan harga|harga|price|sebesar)\s+.*$/i, '')
    .replace(/,?\s*(?:minimal|minimum|min\.?)\s+\d+.*$/i, '')
    .replace(/\s+(?:rp|idr)\s*[\d.,]+.*$/i, '')
    .replace(/\s+\d+(?:[.,]\d+)?\s*(?:rb|ribu|k)\b.*$/i, '')
    .replace(/\s+(?:\d{4,8}|\d{1,3}(?:\.\d{3})+)$/, '')
    .replace(/[\s,;:.]+$/u, '')
    .trim();
  // "Buat menu Ayam ... untuk Jumat" pada konteks produk: potong keterangan hari bila jelas keterangan.
  name = name.replace(/\s+(?:untuk|for)\s+(?:senin|selasa|rabu|kamis|jumat|sabtu|minggu|monday|tuesday|wednesday|thursday|friday|saturday|sunday)\b.*$/i, '').trim();
  if (name.length < 3 || name.length > 80) return null;
  if (/^(menu|produk|item|baru)$/i.test(name)) return null;
  return name;
}

function isCreateIntent(text: string): boolean {
  return /\b(buat|buatkan|tambahkan|tambah|add|create|make)\b/i.test(text)
    && /\b(menu|produk|item)\b/i.test(text);
}

function isQuoteIntent(text: string): boolean {
  return /\b(penawaran|quote|quotation|estimasi\s*harga|hitung\s*harga)\b/i.test(text)
    || /\bbuat(?:kan)?\s+penawaran\b/i.test(text);
}

export function baseCatalogFromPack(): SessionCatalogItem[] {
  const ds = tryLoadPackDataset('chat-katering');
  if (!ds || ds.kind !== 'katering') throw new Error('Pack katering tidak terbaca di server demo.');
  return ds.catalog.map((c) => ({
    ...c,
    kategori: suggestKategori(c.nama),
    deskripsi: '',
  }));
}

function baseProductionFromPack(): Record<string, { capacity: number; booked: number }> {
  const ds = tryLoadPackDataset('chat-katering');
  if (!ds || ds.kind !== 'katering') throw new Error('Pack katering tidak terbaca di server demo.');
  return structuredClone(ds.production);
}

function welcomeText(lang: Lang): string {
  return lang === 'id'
    ? 'Halo, saya Kuon. Mau kerjakan apa? Pilih saran di bawah atau tulis pesan Anda.'
    : 'Hi, I’m Kuon. What would you like to do? Pick a suggestion below or type a message.';
}

export const CONTEXT_META: Record<ChatContext, { title: Record<Lang, string>; greeting: Record<Lang, string> }> = {
  all: {
    title: { id: 'Kuon · Asisten bisnis', en: 'Kuon · Business assistant' },
    greeting: {
      id: 'Enam kasus bisnis · Data contoh',
      en: 'Six business cases · Sample data',
    },
  },
  'chat-katering': {
    title: { id: 'Kuon · Dapur Nusantara', en: 'Kuon · Dapur Nusantara' },
    greeting: {
      id: 'Katering — menu, kapasitas dapur, dan penawaran.',
      en: 'Catering — menu, kitchen capacity, and quotes.',
    },
  },
  'keluhan-toko-online': {
    title: { id: 'Kuon · Toko online', en: 'Kuon · Online store' },
    greeting: {
      id: 'Pesanan & pengiriman — cek status, resi, dan draf balasan.',
      en: 'Orders & delivery — check status, tracking, and reply drafts.',
    },
  },
  'reservasi-salon': {
    title: { id: 'Kuon · Salon', en: 'Kuon · Salon' },
    greeting: {
      id: 'Jadwal salon — cek bentrok dan tawarkan slot kosong.',
      en: 'Salon schedule — spot clashes and offer free slots.',
    },
  },
  'pengadaan-restoran': {
    title: { id: 'Kuon · Pengadaan', en: 'Kuon · Procurement' },
    greeting: {
      id: 'Pengadaan — cocokkan PO, surat jalan, dan tagihan.',
      en: 'Procurement — match PO, delivery note, and invoice.',
    },
  },
  'ulasan-kedai-kopi': {
    title: { id: 'Kuon · Kedai kopi', en: 'Kuon · Coffee shops' },
    greeting: {
      id: 'Ulasan — ringkasan per cabang dan draf balasan.',
      en: 'Reviews — per-branch summary and reply drafts.',
    },
  },
  'tanya-sdm': {
    title: { id: 'Kuon · SDM', en: 'Kuon · HR' },
    greeting: {
      id: 'Panduan karyawan — jawab dari bab SOP yang terbaca.',
      en: 'Employee guide — answered from the readable SOP chapters.',
    },
  },
};

interface ApprovalGrant {
  sessionId: string;
  draftId: string;
  version: number;
  expiresAt: number;
}

export class ChatSessions {
  private sessions = new Map<string, ChatSession>();
  private grants = new Map<string, ApprovalGrant>();

  sweep(): void {
    const now = Date.now();
    for (const [id, s] of this.sessions) {
      if (s.expiresAt <= now) this.sessions.delete(id);
    }
    for (const [token, g] of this.grants) {
      if (g.expiresAt <= now) this.grants.delete(token);
    }
  }

  create(lang: Lang): ChatSession {
    this.sweep();
    if (this.sessions.size >= MAX_SESSIONS) {
      const oldest = [...this.sessions.values()].sort((a, b) => a.createdAt - b.createdAt)[0];
      if (oldest) this.sessions.delete(oldest.id);
    }
    const session: ChatSession = {
      id: randomUUID(),
      lang,
      createdAt: Date.now(),
      expiresAt: Date.now() + SESSION_TTL_MS,
      catalog: baseCatalogFromPack(),
      production: baseProductionFromPack(),
      messages: [],
      draftProduct: null,
      quote: null,
      pendingQuote: null,
      suggestions: [],
      suggestionsManual: false,
      lastCreatedId: null,
      activeContext: 'all',
      recommendations: [],
      offeredActions: new Map(),
      paused: new Map(),
      waitingForMenu: false,
      waitingForStaffDay: null,
      salonAwaitDay: null,
      tokoAwaitingNumber: false,
      lateListViewed: false,
      pendingApproval: null,
      lastArtifact: null,
      artifacts: [],
      artifactTexts: {},
      tokoChecked: [],
      tokoLastOrderId: null,
      tokoLastDelayed: false,
      tokoTickets: [],
      salonBookings: [],
      salonCheckedKeys: [],
      salonPending: null,
      salonSeq: 0,
      pengadaanViewed: false,
      pengadaanApproved: false,
      ulasanBranch: null,
      ulasanRespondedBranches: [],
      sdmLastIndex: null,
      sdmHandledIndexes: [],
      lastIntentKind: null,
    };
    session.messages.push({
      id: randomUUID(),
      role: 'assistant',
      text: welcomeText(lang),
      ts: nowIso(),
    });
    finalizeRecommendations(session);
    this.sessions.set(session.id, session);
    return session;
  }

  get(id: string): ChatSession | null {
    this.sweep();
    const s = this.sessions.get(id);
    if (!s) return null;
    s.expiresAt = Date.now() + SESSION_TTL_MS;
    return s;
  }

  reset(id: string): ChatSession | null {
    const s = this.get(id);
    if (!s) return null;
    s.catalog = baseCatalogFromPack();
    s.production = baseProductionFromPack();
    s.draftProduct = null;
    s.quote = null;
    s.pendingQuote = null;
    s.lastCreatedId = null;
    s.messages = [{ id: randomUUID(), role: 'assistant', text: welcomeText(s.lang), ts: nowIso() }];
    s.suggestions = [];
    s.suggestionsManual = false;
    s.activeContext = 'all';
    s.paused.clear();
    s.waitingForMenu = false;
    s.waitingForStaffDay = null;
    s.salonAwaitDay = null;
    s.tokoAwaitingNumber = false;
    s.lateListViewed = false;
    s.salonSeq = 0;
    s.pendingApproval = null;
    s.lastArtifact = null;
    s.artifacts = [];
    s.artifactTexts = {};
    s.tokoChecked = [];
    s.tokoLastOrderId = null;
    s.tokoLastDelayed = false;
    s.tokoTickets = [];
    s.salonBookings = [];
    s.salonCheckedKeys = [];
    s.salonPending = null;
    s.pengadaanViewed = false;
    s.pengadaanApproved = false;
    s.ulasanBranch = null;
    s.ulasanRespondedBranches = [];
    s.sdmLastIndex = null;
    s.sdmHandledIndexes = [];
    s.lastIntentKind = null;
    finalizeRecommendations(s);
    for (const [token, g] of this.grants) {
      if (g.sessionId === id) this.grants.delete(token);
    }
    return s;
  }

  issueGrant(sessionId: string, draftId: string, version: number): string {
    const token = randomUUID();
    this.grants.set(token, { sessionId, draftId, version, expiresAt: Date.now() + 60_000 });
    return token;
  }

  consumeGrant(token: string, sessionId: string, draftId: string, version: number): boolean {
    const g = this.grants.get(token);
    if (!g) return false;
    this.grants.delete(token);
    return g.sessionId === sessionId && g.draftId === draftId && g.version === version && g.expiresAt > Date.now();
  }

  view(session: ChatSession): ChatSessionView {
    finalizeRecommendations(session);
    const production: ProductionDayView[] = WEEK_ORDER
      .filter((d) => session.production[d])
      .map((d) => {
        const p = session.production[d];
        return { day: d, capacity: p.capacity, booked: p.booked, remaining: p.capacity - p.booked };
      });
    for (const day of Object.keys(session.production)) {
      if (!production.some((p) => p.day === day)) {
        const p = session.production[day];
        production.push({ day, capacity: p.capacity, booked: p.booked, remaining: p.capacity - p.booked });
      }
    }
    return {
      sessionId: session.id,
      welcome: session.messages.length === 1 ? {
        id: { text: welcomeText('id'), suggestions: computeRecommendations(session, 'id').map((r) => r.label) },
        en: { text: welcomeText('en'), suggestions: computeRecommendations(session, 'en').map((r) => r.label) },
      } : undefined,
      lang: session.lang,
      engine: 'rule-based',
      shop: {
        name: 'Dapur Nusantara',
        tagline: {
          id: 'Katering & nasi kotak untuk rapat dan acara',
          en: 'Catering & boxed meals for meetings and events',
        },
      },
      catalog: session.catalog.map((c) => ({ ...c })),
      production,
      messages: session.messages.map((m) => ({ ...m })),
      draftProduct: session.draftProduct ? { ...session.draftProduct, checks: [...session.draftProduct.checks] } : null,
      quote: session.quote ? { ...session.quote, alternatives: [...session.quote.alternatives] } : null,
      suggestions: [...session.suggestions],
      recommendations: session.recommendations.map((r) => ({ ...r })),
      activeContext: session.activeContext,
      contextMeta: CONTEXT_META[session.activeContext],
      cases: computeCases(session),
      panels: computePanels(session),
      pendingApproval: session.pendingApproval ? {
        id: session.pendingApproval.id,
        kind: session.pendingApproval.kind,
        title: session.pendingApproval.title[session.lang],
        text: session.pendingApproval.text,
        approveLabel: session.pendingApproval.approveLabel[session.lang],
        scenarioId: session.pendingApproval.scenarioId,
      } : null,
      lastArtifact: session.lastArtifact ? { ...session.lastArtifact, text: session.artifactTexts[session.lastArtifact.kind] ?? '' } : null,
      artifacts: [...session.artifacts],
      expiresAt: new Date(session.expiresAt).toISOString(),
    };
  }
}

function sessionDataset(session: ChatSession): ScenarioDataset {
  return {
    kind: 'katering',
    catalog: session.catalog.map((c) => ({ id: c.id, nama: c.nama, harga: c.harga, minOrder: c.minOrder, satuan: c.satuan })),
    chats: [],
    production: session.production,
  };
}

function keluhanDataset(): ScenarioDataset | undefined {
  return tryLoadPackDataset('keluhan-toko-online');
}

function callReadTool(store: Store, dataset: ScenarioDataset | undefined, name: string, args: Record<string, unknown>): Record<string, unknown> {
  const tool = getTool(name);
  return tool.handler({ store, run: null, dataset }, args) as Record<string, unknown>;
}

/* ============ Enam kasus: fakta, panel, rekomendasi, aksi ============ */

type KeluhanPack = Extract<ScenarioDataset, { kind: 'keluhan' }>;
type SalonPack = Extract<ScenarioDataset, { kind: 'salon' }>;
type PengadaanPack = Extract<ScenarioDataset, { kind: 'pengadaan' }>;
type UlasanPack = Extract<ScenarioDataset, { kind: 'ulasan' }>;
type SdmPack = Extract<ScenarioDataset, { kind: 'sdm' }>;

function salonDataset(): SalonPack | undefined {
  const ds = tryLoadPackDataset('reservasi-salon');
  return ds?.kind === 'salon' ? ds : undefined;
}
function pengadaanDataset(): PengadaanPack | undefined {
  const ds = tryLoadPackDataset('pengadaan-restoran');
  return ds?.kind === 'pengadaan' ? ds : undefined;
}
function ulasanDataset(): UlasanPack | undefined {
  const ds = tryLoadPackDataset('ulasan-kedai-kopi');
  return ds?.kind === 'ulasan' ? ds : undefined;
}
function sdmDataset(): SdmPack | undefined {
  const ds = tryLoadPackDataset('tanya-sdm');
  return ds?.kind === 'sdm' ? ds : undefined;
}
function kateringPackChats(): string[] {
  const ds = tryLoadPackDataset('chat-katering');
  return ds?.kind === 'katering' ? ds.chats : [];
}

/** Slot yang sudah dibooking sesi ini dihitung terisi — sesi lain tidak tercemar. */
function salonTaken(session: ChatSession): (id: string) => boolean {
  const mine = new Set(session.salonBookings.map((b) => b.slotId));
  return (id: string) => mine.has(id);
}

/**
 * Permintaan asli yang masih bentrok dan belum diselesaikan booking sesi ini.
 * Satu perhitungan dipakai kartu kasus, panel, dan rekomendasi: bentrok dinilai
 * terhadap jadwal contoh asli, lalu permintaan yang sudah terbooking (pelanggan +
 * staf + layanan sama) dikeluarkan — booking tidak menciptakan bentrok baru.
 */
function unresolvedSalonConflictRequests(session: ChatSession, sal: SalonPack) {
  return sal.requests.filter((r) => !session.salonBookings.some((b) => b.customer === r.nama && b.staff === r.staf && b.service === r.layanan)
    && !evaluateSalonRequest(sal, r).available);
}

function daysLateOf(janji: string, asOf: string): number {
  const diff = Date.parse(`${asOf}T00:00:00Z`) - Date.parse(`${janji}T00:00:00Z`);
  return Number.isFinite(diff) ? Math.max(0, Math.round(diff / 86_400_000)) : 0;
}

interface BranchStat { name: string; count: number; low: number; avg: number }
function branchStats(ds: UlasanPack, branch?: string | null): BranchStat[] {
  const rows = branch ? ds.reviews.filter((r) => r.cabang.toLowerCase() === branch.toLowerCase()) : ds.reviews;
  const map = new Map<string, { count: number; sum: number; low: number }>();
  for (const r of rows) {
    if (!Number.isFinite(r.rating)) continue;
    const name = r.cabang || '-';
    const cur = map.get(name) ?? { count: 0, sum: 0, low: 0 };
    cur.count += 1; cur.sum += r.rating; if (r.rating <= 2) cur.low += 1;
    map.set(name, cur);
  }
  return [...map.entries()]
    .map(([name, v]) => ({ name, count: v.count, low: v.low, avg: v.count ? Math.round((v.sum / v.count) * 10) / 10 : 0 }))
    .sort((a, b) => b.low - a.low || a.avg - b.avg || b.count - a.count);
}

export function computeCases(session: ChatSession): CaseFactView[] {
  const kel = keluhanDataset();
  const sal = salonDataset();
  const pen = pengadaanDataset();
  const ula = ulasanDataset();
  const sdm = sdmDataset();
  const kelCheck = kel?.kind === 'keluhan' ? keluhanCheck(kel, session.lang) : null;
  const salConflicts = sal ? unresolvedSalonConflictRequests(session, sal).length : 0;
  const penCalc = pen ? pengadaanCheck(pen, session.lang).calc : null;
  const ulaCheck = ula ? ulasanCheck(ula, session.lang) : null;
  const sdmAnswered = sdm ? sdmCheck(sdm, session.lang).answeredCount : 0;
  const chatCount = kateringPackChats().length;
  return [
    {
      id: 'chat-katering',
      title: { id: 'Katering', en: 'Catering' },
      fact: {
        id: `${session.catalog.length} menu · ${chatCount} permintaan pelanggan`,
        en: `${session.catalog.length} menu items · ${chatCount} customer requests`,
      },
    },
    {
      id: 'keluhan-toko-online',
      title: { id: 'Toko online', en: 'Online store' },
      fact: {
        id: kelCheck ? `${kelCheck.lateCount} pengiriman terlambat dari ${kelCheck.findings.metrics[0]?.value ?? '-'} order contoh` : 'Data contoh belum terbaca',
        en: kelCheck ? `${kelCheck.lateCount} late deliveries out of ${kelCheck.findings.metrics[0]?.value ?? '-'} sample orders` : 'Sample data unavailable',
      },
    },
    {
      id: 'reservasi-salon',
      title: { id: 'Salon', en: 'Salon' },
      fact: {
        id: sal ? `${salConflicts} permintaan bentrok · ${sal.schedule.length} slot jadwal` : 'Data contoh belum terbaca',
        en: sal ? `${salConflicts} conflicting requests · ${sal.schedule.length} schedule slots` : 'Sample data unavailable',
      },
    },
    {
      id: 'pengadaan-restoran',
      title: { id: 'Pengadaan restoran', en: 'Restaurant procurement' },
      fact: penCalc ? {
        id: penCalc.hasGap ? `Selisih tagihan ${formatRupiah(penCalc.gap)} — perlu klarifikasi` : 'PO, surat jalan, dan tagihan cocok',
        en: penCalc.hasGap ? `Invoice gap ${formatRupiah(penCalc.gap)} — needs clarification` : 'PO, delivery note, and invoice match',
      } : { id: 'Data contoh belum terbaca', en: 'Sample data unavailable' },
    },
    {
      id: 'ulasan-kedai-kopi',
      title: { id: 'Ulasan kedai kopi', en: 'Coffee shop reviews' },
      fact: ulaCheck ? {
        id: `${ulaCheck.lowCount} ulasan bintang 1–2 dari ${ula?.reviews.length ?? 0} ulasan`,
        en: `${ulaCheck.lowCount} reviews rated 1–2 out of ${ula?.reviews.length ?? 0} reviews`,
      } : { id: 'Data contoh belum terbaca', en: 'Sample data unavailable' },
    },
    {
      id: 'tanya-sdm',
      title: { id: 'SDM', en: 'HR' },
      fact: sdm ? {
        id: `${sdmAnswered} dari ${sdm.questions.length} pertanyaan terjawab dari panduan`,
        en: `${sdmAnswered} of ${sdm.questions.length} questions answered from the guide`,
      } : { id: 'Data contoh belum terbaca', en: 'Sample data unavailable' },
    },
  ];
}

export function computePanels(session: ChatSession): ChatPanelsView {
  const panels: ChatPanelsView = {};
  const kel = keluhanDataset();
  if (kel?.kind === 'keluhan') {
    const check = keluhanCheck(kel, session.lang);
    const asOf = datasetAsOf(kel.orders);
    panels.toko = {
      total: kel.orders.length,
      lateCount: check.lateCount,
      deliveredCount: check.deliveredCount,
      asOf,
      lateOrders: kel.orders
        .filter((o) => isLateOrder(o, asOf))
        .sort((a, b) => a.orderId.localeCompare(b.orderId, 'en', { numeric: true }))
        .map((o) => ({
          orderId: o.orderId, pelanggan: o.pelanggan, barang: o.barang, status: o.statusTerakhir,
          kurir: o.kurir, kota: o.kota, lateDays: daysLateOf(o.tglJanjiKirim, asOf),
          checked: session.tokoChecked.includes(o.orderId),
        })),
    };
  }
  const sal = salonDataset();
  if (sal) {
    const taken = salonTaken(session);
    const conflicts = unresolvedSalonConflictRequests(session, sal);
    const pending = session.salonPending;
    const focusStaff = pending?.staff ?? conflicts.find((r) => !session.salonCheckedKeys.includes(`${r.staf}|${r.hari}|${r.jamMin}`))?.staf ?? conflicts[0]?.staf ?? sal.requests.find((r) => !session.salonCheckedKeys.includes(`${r.staf}|${r.hari}|${r.jamMin}`))?.staf ?? [...new Set(sal.schedule.map((s) => s.staff))][0] ?? 'Rani';
    const focusDay = pending?.hari ?? sal.requests.find((r) => r.staf === focusStaff)?.hari ?? 'Sabtu';
    const focusReq = sal.requests.find((r) => r.staf.toLowerCase() === focusStaff.toLowerCase());
    panels.salon = {
      requests: sal.requests.length,
      conflicts: conflicts.length,
      bookings: session.salonBookings.map((b) => ({ bookingId: b.bookingId, slotLabel: b.slotLabel, staff: b.staff, customer: b.customer, service: b.service })),
      focusStaff, focusDay,
      freeSlots: freeSlotsFor(sal, focusStaff, focusReq?.durasiMenit ?? 45, { hari: focusDay, taken, limit: 4 }).map((s) => ({ id: s.id, label: slotLabel(s) })),
      conflictRequests: conflicts.map(r => ({ nama: r.nama || '-', staf: r.staf, hari: r.hari || '-', jam: formatTimeMin(r.jamMin), layanan: r.layanan || '-' })),
    };
  }
  const pen = pengadaanDataset();
  if (pen) {
    const c = pengadaanCheck(pen, session.lang).calc;
    panels.pengadaan = {
      poId: pen.po.id, sjId: pen.sj.id, invoiceId: pen.invoice.id, supplier: pen.po.supplier, item: pen.po.item,
      billedLabel: formatRupiah(c.billedAmount), correctLabel: formatRupiah(c.correctAmount), gapLabel: formatRupiah(c.gap),
      hasGap: c.hasGap, receivedQty: pen.sj.qtyDiterima, orderedQty: pen.po.qty, priceVariancePct: c.priceVariancePct,
    };
  }
  const ula = ulasanDataset();
  if (ula) {
    const check = ulasanCheck(ula, session.lang);
    const branch = session.ulasanBranch;
    const scoped = branch ? ula.reviews.filter((r) => r.cabang.toLowerCase() === branch.toLowerCase()) : ula.reviews;
    const scopedCheck = ulasanCheck({ kind: 'ulasan', reviews: scoped }, session.lang);
    panels.ulasan = {
      total: scoped.length,
      avg: scopedCheck.avgRating,
      lowCount: scoped.filter((r) => Number.isFinite(r.rating) && r.rating <= 2).length,
      branch,
      branches: branchStats(ula),
      topThemeLabel: (branch ? scopedCheck.topTheme : check.topTheme)?.label[session.lang] ?? null,
      samples: scoped
        .filter((r) => Number.isFinite(r.rating) && r.rating <= 2)
        .slice(0, 3)
        .map((r) => ({ cabang: r.cabang, rating: r.rating, teks: trunc(r.teks, 110), tanggal: r.tanggal || '-' })),
    };
  }
  const sdm = sdmDataset();
  if (sdm) {
    panels.sdm = {
      sections: sdm.sections.map((s) => ({ id: s.id, title: s.title })),
      questions: sdm.questions.map((q, index) => {
        const sec = guideMatch(sdm.sections, q);
        return { index, text: q, answered: sec !== null, sectionTitle: sec?.title ?? null };
      }),
    };
  }
  return panels;
}

function rec(id: string, scenarioId: CaseId, actionId: string, label: string, detail: string): RecommendationView {
  return { id, label, detail, scenarioId, actionId };
}

/** Rekomendasi dinamis: dihitung dari data pack + state sesi. Nol kandidat = tanpa saran. */
export function computeRecommendations(session: ChatSession, lang: Lang): RecommendationView[] {
  const ll = (id: string, en: string) => (lang === 'id' ? id : en);
  if (session.pendingApproval) return [];
  const perCase = (caseId: CaseId): RecommendationView[] => {
    if (session.paused.get(caseId)?.pendingApproval) return [];
    if (caseId === 'chat-katering' && (session.quote || session.draftProduct || session.pendingQuote || session.waitingForMenu)) return [];
    if (caseId === 'keluhan-toko-online') {
      const kel = keluhanDataset();
      if (!kel || kel.kind !== 'keluhan') return [];
      const check = keluhanCheck(kel, lang);
      const locked = session.tokoLastOrderId;
      const lockedTicketed = locked ? session.tokoTickets.some((t) => t.orderId === locked) : false;
      const out: RecommendationView[] = [];
      if (locked && session.tokoLastDelayed && !lockedTicketed) {
        out.push(rec(`toko-tiket-${locked}`, caseId, `toko:ticket:${locked}`,
          ll(`Buat tiket kurir #${locked}`, `Create courier ticket #${locked}`),
          ll('Pesanan ini terlambat — tiket simulasi setelah Anda setujui', 'This order is late — simulated ticket after your approval')));
      }
      const nextLate = check.findings.rows.length ? kel.orders.find((o) => isLateOrder(o, check.asOf) && !session.tokoChecked.includes(o.orderId) && o.orderId !== locked) : undefined;
      if (nextLate) {
        out.push(rec(`toko-cek-${nextLate.orderId}`, caseId, `toko:check:${nextLate.orderId}`,
          ll(`Cek pesanan #${nextLate.orderId}`, `Check order #${nextLate.orderId}`),
          ll(`${check.lateCount} dari ${kel.orders.length} pesanan terlambat · ${nextLate.kurir}`, `${check.lateCount} late out of ${kel.orders.length} sample orders · ${nextLate.kurir}`)));
      }
      if (check.lateCount > 0 && !session.lateListViewed) {
        out.push(rec('toko-late-list', caseId, 'toko:late-list',
          ll('Lihat yang terlambat', 'View late orders'),
          ll(`${check.lateCount} order melewati janji kirim per ${check.asOf}`, `${check.lateCount} orders are past their promised date as of ${check.asOf}`)));
      }
      return out.slice(0, 3);
    }
    if (caseId === 'reservasi-salon') {
      const sal = salonDataset();
      if (!sal) return [];
      const out: RecommendationView[] = [];
      for (const r of unresolvedSalonConflictRequests(session, sal)) {
        const key = `${r.staf}|${r.hari}|${r.jamMin}`;
        if (session.salonCheckedKeys.includes(key)) continue;
        const label = ll(`Cek jadwal ${r.staf} ${r.hari || ''} ${formatTimeMin(r.jamMin)}`.trim(), `Check ${r.staf}'s ${r.hari || ''} ${formatTimeMin(r.jamMin)} schedule`.trim());
        out.push(rec(`salon-${key}`, caseId, `salon:check:${encodeURIComponent(key)}`, label,
          ll(`${r.nama || 'Pelanggan'} · ${r.layanan || 'layanan'} — bentrok di data jadwal`, `${r.nama || 'Customer'} · ${r.layanan || 'service'} — clashes in the schedule data`)));
        if (out.length >= 2) break;
      }
      return out.slice(0, 3);
    }
    if (caseId === 'pengadaan-restoran') {
      if (session.pengadaanApproved) return [];
      const pen = pengadaanDataset();
      if (!pen) return [];
      const c = pengadaanCheck(pen, lang).calc;
      if (!c.hasGap) return [];
      return [rec('pengadaan-match', caseId, 'pengadaan:match',
        ll('Cocokkan tagihan pemasok', 'Match the supplier invoice'),
        ll(`${pen.po.supplier} · selisih ${formatRupiah(c.gap)}`, `${pen.po.supplier} · gap ${formatRupiah(c.gap)}`))];
    }
    if (caseId === 'ulasan-kedai-kopi') {
      const ula = ulasanDataset();
      if (!ula) return [];
      const branches = branchStats(ula);
      const out: RecommendationView[] = [];
      const viewed = session.ulasanBranch;
      if (!viewed) {
        const top = branches[0];
        if (top && top.low > 0) {
          out.push(rec(`ulasan-${top.name}`, caseId, `ulasan:branch:${encodeURIComponent(top.name)}`,
            ll(`Lihat ulasan ${top.name}`, `View ${top.name} reviews`),
            ll(`${top.low} dari ${top.count} ulasan berbintang 1–2`, `${top.low} of ${top.count} reviews rated 1–2`)));
        }
      } else {
        const stat = branches.find((b) => b.name.toLowerCase() === viewed.toLowerCase());
        if (stat && stat.low > 0 && !session.ulasanRespondedBranches.some((b) => b.toLowerCase() === viewed.toLowerCase())) {
          out.push(rec(`ulasan-respond-${viewed}`, caseId, `ulasan:respond:${encodeURIComponent(viewed)}`,
            ll(`Buat draf balasan ${viewed}`, `Draft a reply for ${viewed}`),
            ll(`${stat.count} ulasan di ${viewed} · ${stat.low} bintang 1–2`, `${stat.count} reviews in ${viewed} · ${stat.low} rated 1–2`)));
        }
        const next = branches.find((b) => b.name.toLowerCase() !== viewed.toLowerCase() && b.low > 0 && !session.ulasanRespondedBranches.some((x) => x.toLowerCase() === b.name.toLowerCase()));
        if (next) {
          out.push(rec(`ulasan-next-${next.name}`, caseId, `ulasan:branch:${encodeURIComponent(next.name)}`,
            ll(`Lihat ulasan ${next.name}`, `View ${next.name} reviews`),
            ll(`${next.count} ulasan · ${next.low} bintang 1–2`, `${next.count} reviews · ${next.low} rated 1–2`)));
        }
      }
      return out.slice(0, 3);
    }
    if (caseId === 'tanya-sdm') {
      const sdm = sdmDataset();
      if (!sdm) return [];
      const out: RecommendationView[] = [];
      sdm.questions.forEach((q, index) => {
        if (out.length >= 2 || session.sdmHandledIndexes.includes(index)) return;
        const sec = guideMatch(sdm.sections, q);
        if (!sec) {
          out.push(rec(`sdm-hr-${index}`, caseId, `sdm:ask:${index}`,
            ll('Tanya HR: belum diatur di panduan', 'Ask HR: not covered in the guide'),
            ll(trunc(q, 72), trunc(q, 72))));
        }
      });
      sdm.questions.forEach((q, index) => {
        if (out.length >= 3 || session.sdmHandledIndexes.includes(index) || index === session.sdmLastIndex) return;
        const section = guideMatch(sdm.sections, q);
        if (section) out.push(rec(`sdm-${index}`, caseId, `sdm:ask:${index}`, section.title, trunc(q, 64)));
      });
      return out.slice(0, 3);
    }
    // katering
    const out: RecommendationView[] = [];
    const chats = kateringPackChats();
    let quoteRec: RecommendationView | null = null;
    for (const text of chats) {
      const p = parseChatRequest(text, session.catalog.map((c) => ({ id: c.id, nama: c.nama, harga: c.harga, minOrder: c.minOrder, satuan: c.satuan })));
      if (!p.item || p.qty === null || !p.day) continue;
      const prod = productionForDay({ kind: 'katering', catalog: [], chats: [], production: session.production }, p.day);
      const valid = p.qty >= p.item.minOrder && prod !== null && prod.remaining >= p.qty;
      if (!valid) continue;
      quoteRec = rec(`katering-chat-${slugify(p.item.id)}-${p.qty}-${p.day}`, 'chat-katering', `katering:quote-chat:${encodeURIComponent(text)}`,
        ll(`Buat penawaran ${p.qty} ${p.item.satuan} ${p.item.nama} untuk ${p.day}`, `Quote ${p.qty} ${p.item.satuan} of ${p.item.nama} for ${p.day}`),
        ll(`Dari chat pelanggan · ${formatRupiah(p.item.harga * p.qty)} · sisa ${p.day} ${prod.remaining}`, `From the customer chat · ${formatRupiah(p.item.harga * p.qty)} · ${p.day} has ${prod.remaining} left`));
      break;
    }
    if (quoteRec) out.push(quoteRec);
    if (session.lastCreatedId) {
      const item = session.catalog.find((c) => c.id === session.lastCreatedId);
      if (item) {
        const fitDay = WEEK_ORDER.map((d) => ({ day: d, remaining: session.production[d] ? session.production[d].capacity - session.production[d].booked : 0 }))
          .filter((x) => x.remaining >= item.minOrder)
          .sort((a, b) => b.remaining - a.remaining)[0];
        if (fitDay) {
          out.unshift(rec(`katering-new-${item.id}`, 'chat-katering', `katering:quote-new:${item.id}`,
            ll(`Buat penawaran ${item.nama} ${item.minOrder} ${item.satuan} untuk ${fitDay.day}`, `Quote ${item.minOrder} ${item.satuan} of ${item.nama} for ${fitDay.day}`),
            ll(`Menu baru sesi · ${formatRupiah(item.harga * item.minOrder)} · sisa ${fitDay.day} ${fitDay.remaining}`, `New session item · ${formatRupiah(item.harga * item.minOrder)} · ${fitDay.day} has ${fitDay.remaining} left`)));
        }
      }
    }
    out.push(rec('katering-create', 'chat-katering', 'katering:create',
      ll('Buat menu baru', 'Create a new menu item'),
      ll('Sebutkan nama dan harganya di chat', 'Tell me the name and price in chat')));
    return out.slice(0, 3);
  };
  if (session.activeContext !== 'all') return perCase(session.activeContext);
  const order: CaseId[] = ['keluhan-toko-online', 'ulasan-kedai-kopi', 'reservasi-salon', 'pengadaan-restoran', 'chat-katering', 'tanya-sdm'];
  const merged: RecommendationView[] = [];
  for (const c of order) {
    const first = perCase(c)[0];
    if (first) merged.push(first);
    if (merged.length >= 3) break;
  }
  return merged;
}

function finalizeRecommendations(session: ChatSession): void {
  if ((session.activeContext === 'chat-katering' && (session.quote || session.draftProduct)) || session.pendingApproval) {
    session.recommendations = [];
    session.offeredActions = new Map();
    if (!session.suggestionsManual) session.suggestions = [];
    return;
  }
  if (!session.suggestionsManual) {
    session.recommendations = computeRecommendations(session, session.lang);
    session.suggestions = session.recommendations.map((r) => r.label);
  }
  session.offeredActions = new Map(session.recommendations.map((r) => [r.actionId, r.scenarioId]));
}

function chips(session: ChatSession, labels: string[]): void {
  session.suggestions = labels;
  session.recommendations = [];
  session.suggestionsManual = true;
}

function markArtifact(session: ChatSession, kind: string, label: string, text?: string): void {
  if (!session.artifacts.includes(kind)) session.artifacts.push(kind);
  session.lastArtifact = { kind, label };
  if (text !== undefined) session.artifactTexts[kind] = text;
}

function newPending(session: ChatSession, p: Omit<PendingApprovalState, 'id'>): PendingApprovalState {
  const pending: PendingApprovalState = { ...p, id: `approval-${randomUUID()}` };
  session.pendingApproval = pending;
  session.suggestionsManual = false;
  return pending;
}

function doCheckOrder(session: ChatSession, store: Store, orderId: string): void {
  const ds = keluhanDataset();
  const orderCount = ds?.kind === 'keluhan' ? ds.orders.length : 0;
  session.lastIntentKind = 'toko';
  focusCase(session, 'keluhan-toko-online');
  session.pendingApproval = null;
  session.tokoAwaitingNumber = false;
  session.tokoLastOrderId = null;
  session.tokoLastDelayed = false;
  try {
    const status = callReadTool(store, ds, 'cek_status_order', { orderId });
    const resi = callReadTool(store, ds, 'cek_resi', { orderId });
    if (!session.tokoChecked.includes(orderId)) session.tokoChecked.push(orderId);
    session.tokoLastOrderId = orderId;
    session.tokoLastDelayed = Boolean(status.delayed);
    const trace: ChatTraceStep[] = [
      {
        tool: 'cek_status_order',
        summary: L(session.lang, `Pesanan #${orderId} ditemukan di data contoh: ${String(status.item ?? '')} untuk ${String(status.customer ?? '')}, status “${String(status.rawStatus ?? status.status ?? '')}”.`, `Order #${orderId} found in the sample data: ${String(status.item ?? '')} for ${String(status.customer ?? '')}, status “${String(status.rawStatus ?? status.status ?? '')}”.`),
        detail: status,
      },
      {
        tool: 'cek_resi',
        summary: L(session.lang, `Kurir ${String(resi.kurir ?? '-')}, scan terakhir ${String((resi.lastScan as Record<string, unknown>)?.place ?? '-')}, estimasi/janji ${String(resi.eta ?? '-')}${status.delayed ? ', terlambat dari janji kirim' : ''}.`, `Courier ${String(resi.kurir ?? '-')}, last scan ${String((resi.lastScan as Record<string, unknown>)?.place ?? '-')}, promised/ETA ${String(resi.eta ?? '-')}${status.delayed ? ', past the promised date' : ''}.`),
        detail: resi,
      },
    ];
    const reply = status.delayed
      ? `Halo ${String(status.customer ?? '')}, maaf pesanan #${orderId} (${String(status.item ?? '')}) belum tiba melewati janji kirim ${String(resi.eta ?? '-')}. Terakhir tercatat di ${String(status.kota ?? '-')}${status.kurir ? ` lewat ${String(status.kurir)}` : ''}. Kami akan cek ke kurir dan kabari Anda hari ini.`
      : String(status.rawStatus ?? status.status ?? '').toLowerCase().includes('terkirim') || status.status === 'delivered'
        ? `Halo ${String(status.customer ?? '')}, kabar baik: pesanan #${orderId} (${String(status.item ?? '')}) sudah diterima. Terima kasih sudah berbelanja.`
        : `Halo ${String(status.customer ?? '')}, pesanan #${orderId} (${String(status.item ?? '')}) berstatus “${String(status.rawStatus ?? status.status ?? '')}” (janji kirim ${String(resi.eta ?? '-')}). Kami kabari lagi begitu ada perubahan.`;
    // Balasan pelanggan disimpan apa adanya agar bisa disalin/diunduh dari panel, termasuk yang sudah terkirim.
    markArtifact(session, 'toko-reply', L(session.lang, `Balasan pesanan #${orderId}`, `Reply for order #${orderId}`), reply);
    pushAssistant(session, L(session.lang,
      `Toko online · #${orderId}\n${String(status.item ?? '')} untuk ${String(status.customer ?? '')}. Status: ${String(status.rawStatus ?? status.status ?? '')}${status.delayed ? ' (terlambat)' : ''}.\n\nDraf balasan (belum dikirim):\n${reply}`,
      `Order #${orderId}: ${String(status.item ?? '')} for ${String(status.customer ?? '')} (${String(status.kota ?? '-')}). Latest status “${String(status.rawStatus ?? status.status ?? '')}” via ${String(status.kurir ?? '-')}${status.delayed ? ' — past its promised date, so it is effectively late.' : '.'}\n\nReply draft (not sent):\n${reply}`), trace);
  } catch {
    // Pindah ke nomor tak dikenal tidak boleh menyisakan strip tiket/balasan pesanan sebelumnya.
    if (session.lastArtifact && (session.lastArtifact.kind === 'toko' || session.lastArtifact.kind === 'toko-reply')) session.lastArtifact = null;
    pushAssistant(session, L(session.lang,
      `Saya tidak menemukan #${orderId} di ${orderCount} pesanan contoh. Saya tidak mengarang statusnya — coba nomor lain dari panel Daftar terlambat.`,
      `Order #${orderId} was not found among the ${orderCount} sample orders. I will not invent its status — try another number from the late-orders panel.`), [
      { tool: 'cek_status_order', summary: L(session.lang, `Pesanan #${orderId} tidak ada di dataset aktif (${orderCount} order).`, `Order #${orderId} is not in the active dataset (${orderCount} orders).`) },
    ]);
  }
  session.suggestionsManual = false;
}

/** Siapkan kartu tiket kurir untuk satu pesanan terlambat yang sudah tervalidasi ke data contoh. */
function prepareTokoTicket(session: ChatSession, orderId: string): void {
  const kel = keluhanDataset();
  const order = kel?.kind === 'keluhan' ? kel.orders.find((o) => o.orderId === orderId) : undefined;
  focusCase(session, 'keluhan-toko-online');
  session.lastIntentKind = 'toko';
  // Ganti pesanan di kasus yang sama: kartu tiket/artifak pesanan lama tidak boleh tetap berlaku.
  if (session.pendingApproval?.kind === 'toko-tiket' && session.pendingApproval.orderId !== orderId) {
    session.pendingApproval = null;
    if (session.lastArtifact && (session.lastArtifact.kind === 'toko' || session.lastArtifact.kind === 'toko-reply')) session.lastArtifact = null;
  }
  if (!order || !kel || kel.kind !== 'keluhan') {
    session.tokoLastOrderId = null;
    session.tokoLastDelayed = false;
    if (session.lastArtifact && (session.lastArtifact.kind === 'toko' || session.lastArtifact.kind === 'toko-reply')) session.lastArtifact = null;
    pushAssistant(session, L(session.lang, `Saya tidak menemukan pesanan #${orderId} di data contoh, jadi tiket tidak dibuat.`, `Order #${orderId} was not found in the sample data, so no ticket was created.`));
    return;
  }
  if (!isLateOrder(order, datasetAsOf(kel.orders))) {
    session.tokoLastOrderId = orderId;
    session.tokoLastDelayed = false;
    pushAssistant(session, L(session.lang, `Pesanan #${orderId} tidak terlambat, jadi tiket kurir tidak dibuat. Cek statusnya untuk draf balasannya.`, `Order #${orderId} is not late, so no courier ticket was created. Check its status for a reply draft.`));
    return;
  }
  if (session.tokoTickets.some((t) => t.orderId === orderId)) {
    pushAssistant(session, L(session.lang, `Tiket untuk #${orderId} sudah pernah dibuat di sesi ini — tidak dibuat ganda.`, `A ticket for #${orderId} was already created in this session — no duplicate was made.`));
    return;
  }
  if (session.pendingApproval?.kind === 'toko-tiket' && session.pendingApproval.orderId === orderId) {
    pushAssistant(session, L(session.lang, `Kartu tiket untuk #${orderId} sudah siap di bawah. Setujui kartunya untuk mencatat tiket simulasinya.`, `The ticket card for #${orderId} is already ready below. Approve its card to record the simulated ticket.`));
    return;
  }
  newPending(session, {
    kind: 'toko-tiket', scenarioId: 'keluhan-toko-online',
    title: { id: 'Tiket kurir (simulasi)', en: 'Courier ticket (simulated)' },
    text: L(session.lang,
      `Tiket ke kurir ${order.kurir}: mohon cek paket #${orderId} untuk ${order.pelanggan} (${order.barang}, kota ${order.kota}). Status terakhir “${order.statusTerakhir}”, janji kirim ${order.tglJanjiKirim}. Beri kami estimasi tiba terbaru hari ini.`,
      `Ticket to courier ${order.kurir}: please check parcel #${orderId} for ${order.pelanggan} (${order.barang}, city ${order.kota}). Last status “${order.statusTerakhir}”, promised ${order.tglJanjiKirim}. Please send a fresh delivery estimate today.`),
    approveLabel: { id: 'Setujui & buat tiket simulasi', en: 'Approve & create simulated ticket' },
    orderId,
  });
  pushAssistant(session, L(session.lang, `Tiket untuk #${orderId} siap sebagai draf. Setujui kartunya untuk mencatat tiket simulasinya.`, `The ticket for #${orderId} is ready as a draft. Approve its card to record the simulated ticket.`));
}

/** Siapkan kartu draf balasan ulasan untuk cabang yang sudah tervalidasi ke data contoh. */
function prepareUlasanResponse(session: ChatSession, branch: string): void {
  const ula = ulasanDataset();
  focusCase(session, 'ulasan-kedai-kopi');
  session.lastIntentKind = 'ulasan';
  const canonical = ula ? branchStats(ula).find((b) => b.name.toLowerCase() === branch.toLowerCase())?.name : undefined;
  if (!ula || !canonical) {
    // Cabang tak dikenal: pending balasan cabang lain tidak boleh tertinggal.
    if (session.pendingApproval?.kind === 'ulasan-response') session.pendingApproval = null;
    session.ulasanBranch = null;
    if (session.lastArtifact?.kind === 'ulasan') session.lastArtifact = null;
    const names = ula ? branchStats(ula).map((b) => b.name).join(', ') : '-';
    pushAssistant(session, L(session.lang, `Cabang “${branch}” tidak ada di data contoh, jadi draf balasan tidak dibuat. Cabang yang ada: ${names}.`, `Branch “${branch}” is not in the sample data, so no reply draft was created. Available branches: ${names}.`));
    return;
  }
  session.ulasanBranch = canonical;
  // Ganti cabang di kasus yang sama: kartu balasan cabang lama tidak boleh tetap berlaku.
  if (session.pendingApproval?.kind === 'ulasan-response' && session.pendingApproval.branch?.toLowerCase() !== canonical.toLowerCase()) {
    session.pendingApproval = null;
    if (session.lastArtifact?.kind === 'ulasan') session.lastArtifact = null;
  }
  if (session.ulasanRespondedBranches.some((b) => b.toLowerCase() === canonical.toLowerCase())) {
    pushAssistant(session, L(session.lang, `Draf balasan ${canonical} sudah disetujui sebelumnya di sesi ini.`, `The ${canonical} reply draft was already approved earlier in this session.`));
    return;
  }
  if (session.pendingApproval?.kind === 'ulasan-response' && session.pendingApproval.branch?.toLowerCase() === canonical.toLowerCase()) {
    pushAssistant(session, L(session.lang, `Kartu draf balasan ${canonical} sudah siap di bawah.`, `The ${canonical} reply draft card is already ready below.`));
    return;
  }
  const pick = ula.reviews.filter((r) => r.cabang.toLowerCase() === canonical.toLowerCase() && Number.isFinite(r.rating) && r.rating <= 2)
    .sort((a, b) => a.rating - b.rating)[0];
  if (!pick) {
    pushAssistant(session, L(session.lang, `Belum ada ulasan bintang 1–2 di ${canonical} untuk dibalas.`, `There is no 1–2 star review in ${canonical} to reply to yet.`));
    return;
  }
  const text = L(session.lang,
    `Halo, terima kasih atas ulasannya di ${canonical}. Kami mohon maaf atas pengalaman “${trunc(pick.teks, 120)}” (bintang ${pick.rating}). Kami akan periksa hal ini dengan kepala cabang dan kabari tindak lanjutnya di sini.`,
    `Hi, thank you for your review of ${canonical}. We are sorry about “${trunc(pick.teks, 120)}” (rating ${pick.rating}). We will check this with the branch manager and follow up here.`);
  newPending(session, {
    kind: 'ulasan-response', scenarioId: 'ulasan-kedai-kopi',
    title: { id: `Draf balasan ${canonical}`, en: `Reply draft for ${canonical}` },
    text,
    approveLabel: { id: 'Setujui & siapkan berkas', en: 'Approve & prepare file' },
    branch: canonical,
  });
  pushAssistant(session, L(session.lang, `Draf balasan untuk ulasan bintang ${pick.rating} di ${canonical} siap di kartu bawah.`, `A reply draft for the ${pick.rating}-star review in ${canonical} is ready on the card below.`));
}

function doUlasanBranch(session: ChatSession, store: Store, branch: string): void {
  const ula = ulasanDataset();
  session.lastIntentKind = 'ulasan';
  focusCase(session, 'ulasan-kedai-kopi');
  session.pendingApproval = null;
  if (!ula) {
    pushAssistant(session, L(session.lang, 'Data ulasan contoh belum terbaca di server demo.', 'Review sample data is not loaded on the demo server.'));
    return;
  }
  const canonical = branchStats(ula).find((b) => b.name.toLowerCase() === branch.toLowerCase())?.name ?? branch;
  const scoped = ula.reviews.filter((r) => r.cabang.toLowerCase() === canonical.toLowerCase());
  if (scoped.length === 0) {
    // Cabang tak dikenal membersihkan cabang terpilih sebelumnya agar draf balasan tidak memakai cabang basi.
    session.ulasanBranch = null;
    if (session.lastArtifact?.kind === 'ulasan') session.lastArtifact = null;
    const names = branchStats(ula).map((b) => b.name).join(', ');
    pushAssistant(session, L(session.lang,
      `Cabang “${branch}” tidak ada di data contoh. Cabang yang ada: ${names}.`,
      `Branch “${branch}” is not in the sample data. Available branches: ${names}.`));
    chips(session, branchStats(ula).slice(0, 3).map((b) => b.name));
    return;
  }
  session.ulasanBranch = canonical;
  const check = ulasanCheck({ kind: 'ulasan', reviews: scoped }, session.lang);
  void store;
  const lowSamples = scoped.filter((r) => Number.isFinite(r.rating) && r.rating <= 2).slice(0, 3)
    .map((r) => `• bintang ${r.rating} — “${trunc(r.teks, 90)}”`).join('\n');
  pushAssistant(session, L(session.lang,
    `Ulasan ${canonical}: ${scoped.length} ulasan, rata-rata ${check.avgRating.toFixed(1)}, ${check.lowCount} bintang 1–2${check.topTheme ? ` · tema terbanyak ${check.topTheme.label.id}` : ''}.\nContoh bintang rendah:\n${lowSamples || '(tidak ada)'}\n\nPanel samping menampilkan rinciannya. Mau saya buatkan draf balasan untuk cabang ini?`,
    `${canonical} reviews: ${scoped.length} reviews, average ${check.avgRating.toFixed(1)}, ${check.lowCount} rated 1–2${check.topTheme ? ` · top theme ${check.topTheme.label.en}` : ''}.\nLow-rating examples:\n${lowSamples || '(none)'}\n\nThe right panel lists the full breakdown. Want a reply draft for this branch?`), [
    { tool: 'ringkas_ulasan', summary: L(session.lang, `Menghitung ${scoped.length} ulasan ${canonical} dari data contoh: ${check.lowCount} bintang 1–2, rata-rata ${check.avgRating.toFixed(1)}.`, `Counting ${scoped.length} ${canonical} reviews from the sample data: ${check.lowCount} rated 1–2, average ${check.avgRating.toFixed(1)}.`) },
  ]);
  session.suggestionsManual = false;
}

function doUlasanSummary(session: ChatSession): void {
  const ula = ulasanDataset();
  session.lastIntentKind = 'ulasan';
  focusCase(session, 'ulasan-kedai-kopi');
  session.pendingApproval = null;
  if (!ula) {
    pushAssistant(session, L(session.lang, 'Data ulasan contoh belum terbaca di server demo.', 'Review sample data is not loaded on the demo server.'));
    return;
  }
  session.ulasanBranch = null;
  const check = ulasanCheck(ula, session.lang);
  const branches = branchStats(ula);
  const weak = branches[0];
  pushAssistant(session, L(session.lang,
    `Ringkasan ${ula.reviews.length} ulasan (rata-rata ${check.avgRating.toFixed(1)}): ${check.lowCount} bintang 1–2. Cabang paling perlu perhatian: ${weak ? `${weak.name} (${weak.low} bintang rendah dari ${weak.count} ulasan, rata-rata ${weak.avg.toFixed(1)})` : '-'}${check.topTheme ? ` · tema terbanyak ${check.topTheme.label.id} (${check.topTheme.count})` : ''}.\nSebutkan cabang — misalnya “Tebet” — atau ketuk “Lihat ulasan ${weak?.name ?? ''}” di bawah ini untuk hitung ulang khusus cabang itu.`,
    `Summary of ${ula.reviews.length} reviews (average ${check.avgRating.toFixed(1)}): ${check.lowCount} rated 1–2. Branch needing most attention: ${weak ? `${weak.name} (${weak.low} low ratings out of ${weak.count} reviews, average ${weak.avg.toFixed(1)})` : '-'}${check.topTheme ? ` · top theme ${check.topTheme.label.en} (${check.topTheme.count})` : ''}.\nName a branch — for example “Tebet” — or tap “View ${weak?.name ?? ''} reviews” below to recompute for that branch alone.`), [
    { tool: 'ringkas_ulasan', summary: L(session.lang, `Menghitung ${ula.reviews.length} ulasan dari data contoh: ${check.lowCount} bintang 1–2.`, `Counting ${ula.reviews.length} sample reviews: ${check.lowCount} rated 1–2.`) },
  ]);
  session.suggestionsManual = false;
}

function doSalonCheck(session: ChatSession, store: Store, req: { staf: string; hari: string; jamMin: number; durasiMenit: number; nama: string; layanan: string }): void {
  const sal = salonDataset();
  session.lastIntentKind = 'salon';
  focusCase(session, 'reservasi-salon');
  session.pendingApproval = null;
  session.waitingForStaffDay = null;
  session.salonAwaitDay = null;
  if (!sal) {
    pushAssistant(session, L(session.lang, 'Data jadwal salon contoh belum terbaca di server demo.', 'Salon schedule sample data is not loaded on the demo server.'));
    return;
  }
  const taken = salonTaken(session);
  const ev = evaluateSalonRequest(sal, { nama: req.nama, staf: req.staf, hari: req.hari, tanggal: '', jamMin: req.jamMin, durasiMenit: req.durasiMenit, layanan: req.layanan }, taken);
  const trace: ChatTraceStep[] = [{
    tool: 'cek_kalender',
    summary: ev.available
      ? L(session.lang, `Kalender ${req.staf}: ${req.hari} ${formatTimeMin(req.jamMin)} masih kosong.`, `${req.staf}'s calendar: ${req.hari} ${formatTimeMin(req.jamMin)} is still free.`)
      : L(session.lang, `Kalender ${req.staf}: ${req.hari} ${formatTimeMin(req.jamMin)} sudah terisi${ev.holderLabel ? ` (${ev.holderLabel})` : ''}.`, `${req.staf}'s calendar: ${req.hari} ${formatTimeMin(req.jamMin)} is booked${ev.holderLabel ? ` (${ev.holderLabel})` : ''}.`),
  }];
  if (ev.available && ev.options[0]) {
    const slot = sal.schedule.find((s) => s.id === ev.options[0].id);
    void store;
    session.salonPending = { staff: req.staf, hari: req.hari, jamMin: req.jamMin, durasiMenit: req.durasiMenit, nama: req.nama || 'Pelanggan salon', layanan: req.layanan || 'Layanan salon', options: ev.options };
    newPending(session, {
      kind: 'salon-booking', scenarioId: 'reservasi-salon',
      title: { id: 'Konfirmasi janji salon', en: 'Confirm salon appointment' },
      text: L(session.lang,
        `Baik — ${req.layanan || 'layanan'} dengan ${req.staf} hari ${req.hari} pukul ${formatTimeMin(req.jamMin)} masih kosong. Setujui untuk mencatat janji ini di jadwal demo sesi ini (belum ada pesan yang dikirim).`,
        `Good news — ${req.layanan || 'the service'} with ${req.staf} on ${req.hari} at ${formatTimeMin(req.jamMin)} is still free. Approve to record this appointment in this session's demo schedule (nothing is sent yet).`),
      approveLabel: { id: 'Setujui & catat janji', en: 'Approve & record appointment' },
      slotId: ev.options[0].id, slotLabel: slot ? slotLabel(slot) : ev.options[0].label,
      staff: req.staf, customer: req.nama || 'Pelanggan salon', service: req.layanan || 'Layanan salon',
    });
    pushAssistant(session, L(session.lang,
      `Slot yang diminta ${req.nama ? `${req.nama} ` : ''}(${req.staf}, ${req.hari} ${formatTimeMin(req.jamMin)}) masih kosong. Kartu persetujuan di bawah ini yang akan mencatatnya — belum ada yang terbooking sebelum Anda setujui.`,
      `The requested slot (${req.staf}, ${req.hari} ${formatTimeMin(req.jamMin)}) is still free. The approval card below records it — nothing is booked until you approve.`), trace);
    return;
  }
  const options = ev.options;
  session.salonPending = { staff: req.staf, hari: req.hari, jamMin: req.jamMin, durasiMenit: req.durasiMenit, nama: req.nama || 'Pelanggan salon', layanan: req.layanan || 'Layanan salon', options };
  const key = `${req.staf}|${req.hari}|${req.jamMin}`;
  if (!session.salonCheckedKeys.includes(key)) session.salonCheckedKeys.push(key);
  if (options.length) {
    const freeRes = freeSlotsFor(sal, req.staf, req.durasiMenit, { hari: req.hari || undefined, taken, limit: 3 });
    trace.push({ tool: 'cari_slot_kosong', summary: L(session.lang, `Slot kosong untuk ${req.staf}: ${freeRes.map((s) => slotLabel(s)).join(', ')}.`, `Free slots for ${req.staf}: ${freeRes.map((s) => slotLabel(s)).join(', ')}.`), detail: { slots: freeRes.map((s) => ({ id: s.id, label: slotLabel(s) })) } });
  }
  const exampleTime = options.length ? formatTimeMin(parseTimeMinRaw(options[0].label)) : null;
  pushAssistant(session, L(session.lang,
    `${req.hari} pukul ${formatTimeMin(req.jamMin)} sudah penuh untuk ${req.staf}${ev.holderLabel ? ` (${ev.holderLabel})` : ''}.${options.length ? `\nPilihan kosong: ${options.map((o) => o.label).join(', ')}.\nKetuk salah satu rekomendasi di bawah atau balas dengan jamnya${exampleTime ? ` (mis. “${exampleTime}”)` : ''} — saya periksa ulang sebelum mencatat janji.` : '\nBelum ada slot kosong pada hari itu di jadwal contoh. Tim salon perlu menghubungi pelanggan untuk hari lain.'}`,
    `${req.hari} at ${formatTimeMin(req.jamMin)} is already full for ${req.staf}${ev.holderLabel ? ` (${ev.holderLabel})` : ''}.${options.length ? `\nFree options: ${options.map((o) => o.label).join(', ')}.\nTap one recommendation below or reply with the time${exampleTime ? ` (e.g. “${exampleTime}”)` : ''} — I will recheck before recording the appointment.` : '\nNo free slot that day in the sample schedule. The salon team needs to contact the customer for another day.'}`), trace);
  if (options.length) {
    chips(session, options.map((o) => o.label));
    // Opsi slot juga diekspos sebagai aksi rekomendasi terstruktur lewat offeredActions manual:
    session.recommendations = options.map((o) => rec(`salon-pilih-${o.id}`, 'reservasi-salon', `salon:choose:${o.id}`, L(session.lang, `Pilih ${o.label}`, `Choose ${o.label}`), L(session.lang, 'Periksa ulang lalu catat setelah persetujuan', 'Rechecked, then recorded after approval')));
    session.offeredActions = new Map(session.recommendations.map((r) => [r.actionId, r.scenarioId]));
  }
  session.suggestionsManual = options.length > 0;
}

function doPengadaan(session: ChatSession, store: Store): void {
  const pen = pengadaanDataset();
  session.lastIntentKind = 'pengadaan';
  focusCase(session, 'pengadaan-restoran');
  if (!pen) {
    pushAssistant(session, L(session.lang, 'Data pengadaan contoh belum terbaca di server demo.', 'Procurement sample data is not loaded on the demo server.'));
    return;
  }
  session.pengadaanViewed = true;
  const check = pengadaanCheck(pen, session.lang);
  const c = check.calc;
  const cocok = callReadTool(store, pen, 'cocokkan_dokumen', { docSetId: 'pack' });
  const text = c.hasGap
    ? L(session.lang,
      `Halo ${pen.po.supplier}, kami cocokkan PO ${pen.po.id}, surat jalan ${pen.sj.id}, dan tagihan ${pen.invoice.id} untuk ${pen.po.item}:\n• Diterima ${pen.sj.qtyDiterima} dari ${pen.po.qty} (kurang ${c.missingQty})\n• Harga PO ${formatRupiah(pen.po.hargaSatuan)} vs tagihan ${formatRupiah(pen.invoice.hargaSatuan)} (${c.priceVariancePct}%, toleransi 2%)\n• Nilai yang benar ${formatRupiah(c.correctAmount)} vs tertagih ${formatRupiah(c.billedAmount)} — selisih ${formatRupiah(c.gap)}\nMohon revisi tagihan ${pen.invoice.id} ke ${formatRupiah(c.correctAmount)} sebelum pembayaran. Terima kasih.`,
      `Hi ${pen.po.supplier}, we matched PO ${pen.po.id}, delivery note ${pen.sj.id}, and invoice ${pen.invoice.id} for ${pen.po.item}:\n• Received ${pen.sj.qtyDiterima} of ${pen.po.qty} (short ${c.missingQty})\n• PO price ${formatRupiah(pen.po.hargaSatuan)} vs billed ${formatRupiah(pen.invoice.hargaSatuan)} (${c.priceVariancePct}%, 2% tolerance)\n• Correct amount ${formatRupiah(c.correctAmount)} vs billed ${formatRupiah(c.billedAmount)} — gap ${formatRupiah(c.gap)}\nPlease revise invoice ${pen.invoice.id} to ${formatRupiah(c.correctAmount)} before payment. Thank you.`)
    : L(session.lang,
      `Dokumen ${pen.po.id}, ${pen.sj.id}, dan ${pen.invoice.id} cocok: ${pen.sj.qtyDiterima} × harga PO = ${formatRupiah(c.correctAmount)}. Tidak ada selisih untuk diklarifikasi.`,
      `Documents ${pen.po.id}, ${pen.sj.id}, and ${pen.invoice.id} match: ${pen.sj.qtyDiterima} × PO price = ${formatRupiah(c.correctAmount)}. No gap to clarify.`);
  if (c.hasGap) {
    newPending(session, {
      kind: 'pengadaan-klarifikasi', scenarioId: 'pengadaan-restoran',
      title: { id: 'Draf klarifikasi ke pemasok', en: 'Supplier clarification draft' },
      text,
      approveLabel: { id: 'Setujui & siapkan berkas', en: 'Approve & prepare file' },
    });
  }
  pushAssistant(session, L(session.lang,
    `Pengadaan · ${pen.po.id} / ${pen.sj.id} / ${pen.invoice.id}\n${pen.po.item} dari ${pen.po.supplier}: diterima ${pen.sj.qtyDiterima} dari ${pen.po.qty}, harga PO ${formatRupiah(pen.po.hargaSatuan)}, tertagih ${formatRupiah(c.billedAmount)}. Selisih ${formatRupiah(c.gap)}${c.hasGap ? ' — draf klarifikasi siap di kartu bawah (salin/unduh setelah disetujui; tidak ada pembayaran yang dilakukan).' : ' — tidak ada selisih.'}`,
    `Procurement · ${pen.po.id} / ${pen.sj.id} / ${pen.invoice.id}\n${pen.po.item} from ${pen.po.supplier}: received ${pen.sj.qtyDiterima} of ${pen.po.qty}, PO price ${formatRupiah(pen.po.hargaSatuan)}, billed ${formatRupiah(c.billedAmount)}. Gap ${formatRupiah(c.gap)}${c.hasGap ? ' — a clarification draft is ready on the card below (copy/download after approval; no payment is made).' : ' — no gap.'}`), [
    { tool: 'cocokkan_dokumen', summary: L(session.lang, `PO ${pen.po.id}, surat jalan ${pen.sj.id} (${pen.sj.qtyDiterima} diterima), tagihan ${pen.invoice.id} ${formatRupiah(c.billedAmount)}. Selisih ${formatRupiah(c.gap)}; variansi ${c.priceVariancePct}% (batas 2%).`, `PO ${pen.po.id}, delivery note ${pen.sj.id} (${pen.sj.qtyDiterima} received), invoice ${pen.invoice.id} ${formatRupiah(c.billedAmount)}. Gap ${formatRupiah(c.gap)}; variance ${c.priceVariancePct}% (2% limit).`), detail: cocok },
  ]);
  session.suggestionsManual = false;
}

function doSdmQuestion(session: ChatSession, store: Store, question: string, index?: number): void {
  const sdm = sdmDataset();
  session.lastIntentKind = 'sdm';
  focusCase(session, 'tanya-sdm');
  if (!sdm) {
    pushAssistant(session, L(session.lang, 'Panduan SDM contoh belum terbaca di server demo.', 'HR guide sample data is not loaded on the demo server.'));
    return;
  }
  const matchIndex = index ?? sdm.questions.findIndex(q => q.toLowerCase() === question.toLowerCase());
  session.sdmLastIndex = matchIndex >= 0 ? matchIndex : null;
  const section = guideMatch(sdm.sections, question);
  const panduan = callReadTool(store, sdm, 'cari_panduan', { query: question });
  if (section) {
    const text = L(session.lang,
      `Untuk “${trunc(question, 90)}”: menurut ${section.title} — ${section.body} Atasan/HRD tetap menyetujui pengajuan terkait bila ada.`,
      `For “${trunc(question, 90)}”: per ${section.title} — ${section.body} Your manager/HR still approves any related request.`);
    newPending(session, {
      kind: 'sdm-answer', scenarioId: 'tanya-sdm',
      title: { id: 'Jawaban panduan', en: 'Guide answer' },
      text,
      approveLabel: { id: 'Setujui & siapkan berkas', en: 'Approve & prepare file' },
      question,
    });
    pushAssistant(session, L(session.lang,
      `Menurut ${section.title} (panduan contoh): ${section.body}\nKartu di bawah menyimpan teksnya untuk disalin/diunduh.`,
      `Per ${section.title} (sample guide): ${section.body}\nThe card below keeps the text for copying/downloading.`), [
      { tool: 'cari_panduan', summary: L(session.lang, `Bab cocok: ${section.title}.`, `Matching chapter: ${section.title}.`), detail: panduan },
    ]);
  } else {
    const text = L(session.lang,
      `Halo HRD, saya ingin menanyakan: “${trunc(question, 120)}” Topik ini belum diatur di panduan karyawan yang terbaca, jadi saya belum berani menyimpulkan aturannya. Mohon arahan resminya. Terima kasih.`,
      `Hi HR team, I would like to ask: “${trunc(question, 120)}” This topic is not covered in the readable employee guide, so I am not drawing a conclusion about the rule. Could you please advise officially? Thank you.`);
    newPending(session, {
      kind: 'sdm-hr', scenarioId: 'tanya-sdm',
      title: { id: 'Draf tanya HR', en: 'Ask-HR draft' },
      text,
      approveLabel: { id: 'Setujui & siapkan berkas', en: 'Approve & prepare file' },
      question,
    });
    pushAssistant(session, L(session.lang,
      `Topik ini belum diatur di panduan contoh, jadi saya tidak mengarang aturannya. Kartu di bawah adalah draf pertanyaan ke HRD — salin atau unduh setelah disetujui.`,
      `This topic is not covered in the sample guide, so I am not inventing a rule. The card below is a draft question to HR — copy or download it after approval.`), [
      { tool: 'cari_panduan', summary: L(session.lang, 'Tidak ada bab panduan yang cocok dengan aman — tidak ada aturan yang dikarang.', 'No guide chapter matched safely — no rule was invented.'), detail: panduan },
    ]);
  }
  session.suggestionsManual = false;
}

function chooseSalonSlot(session: ChatSession, store: Store, slotId: string): void {
  const sal = salonDataset();
  const pending = session.salonPending;
  if (!sal || !pending) {
    pushAssistant(session, L(session.lang, 'Pilihan slot itu sudah tidak berlaku. Cek jadwalnya lagi lewat chat.', 'That slot choice is no longer valid. Please check the schedule again in chat.'));
    return;
  }
  const opt = pending.options.find((o) => o.id === slotId);
  const slot = sal.schedule.find((s) => s.id === slotId);
  if (!opt || !slot || slot.status !== 'free' || salonTaken(session)(slotId)) {
    session.salonPending = null;
    pushAssistant(session, L(session.lang,
      `Slot ${opt?.label ?? slotId} sudah tidak kosong di sesi ini. Saya bersihkan pilihan lama — sebutkan jadwal yang diinginkan lagi.`,
      `Slot ${opt?.label ?? slotId} is no longer free in this session. I cleared the stale choice — please name the schedule you want again.`));
    session.suggestionsManual = false;
    return;
  }
  newPending(session, {
    kind: 'salon-booking', scenarioId: 'reservasi-salon',
    title: { id: 'Konfirmasi janji salon', en: 'Confirm salon appointment' },
    text: L(session.lang,
      `Jadwal untuk ${pending.nama}: ${pending.layanan} dengan ${pending.staff}, ${slotLabel(slot)} (${pending.durasiMenit} menit).`,
      `Appointment for ${pending.nama}: ${pending.layanan} with ${pending.staff} ${slotLabel(slot)} (${pending.durasiMenit} minutes).`),
    approveLabel: { id: 'Setujui & catat janji', en: 'Approve & record appointment' },
    slotId, slotLabel: slotLabel(slot), staff: pending.staff, customer: pending.nama, service: pending.layanan,
  });
  pushAssistant(session, L(session.lang,
    `Pilihan ${slotLabel(slot)} diperiksa ulang: masih kosong. Kartu persetujuan di bawah ini yang mencatat janji — belum terbooking sebelum Anda setujui.`,
    `Choice ${slotLabel(slot)} rechecked: still free. The approval card below records the appointment — nothing is booked until you approve.`), [
    { tool: 'cek_kalender', summary: L(session.lang, `${slotLabel(slot)} masih kosong untuk ${pending.staff}.`, `${slotLabel(slot)} is still free for ${pending.staff}.`), detail: { slotId, label: slotLabel(slot), busy: false } },
  ]);
  void store;
}

export function executeChatAction(session: ChatSession, store: Store, actionId: string): { ok: boolean; message: string; status: number } {
  if (!session.offeredActions.has(actionId)) {
    return { ok: false, status: 409, message: L(session.lang, 'Rekomendasi ini sudah tidak berlaku (mungkin sudah dikerjakan atau datanya berubah). Periksa rekomendasi terbaru di bawah.', 'This recommendation is no longer valid (it may already be done or the data changed). Please use the latest recommendations below.') };
  }
  const recommendation = session.recommendations.find(r => r.actionId === actionId);
  if (recommendation && session.messages.at(-1)?.role !== 'user') {
    session.messages.push({ id: randomUUID(), role: 'user', text: recommendation.label, ts: nowIso() });
  }
  if (recommendation) focusCase(session, recommendation.scenarioId);
  session.offeredActions.delete(actionId);
  session.suggestionsManual = false;
  const [ns, verb, restRaw] = [actionId.split(':')[0], actionId.split(':')[1], actionId.split(':').slice(2).join(':')];
  const rest = decodeURIComponent(restRaw ?? '');
  try {
    if (ns === 'toko' && verb === 'check') doCheckOrder(session, store, rest);
    else if (ns === 'toko' && verb === 'late-list') {
      const kel = keluhanDataset();
      focusCase(session, 'keluhan-toko-online');
      session.lateListViewed = true;
      session.tokoLastOrderId = null;
      session.lastIntentKind = 'toko';
      if (kel?.kind === 'keluhan') {
        const check = keluhanCheck(kel, session.lang);
        const asOf = datasetAsOf(kel.orders);
        const lines = kel.orders.filter((o) => isLateOrder(o, asOf))
          .sort((a, b) => a.orderId.localeCompare(b.orderId, 'en', { numeric: true })).slice(0, 6)
          .map((o) => `• #${o.orderId} ${o.pelanggan} — ${o.barang} (${o.kurir}, ${o.kota}), terlambat ${daysLateOf(o.tglJanjiKirim, asOf)} hari`).join('\n');
        pushAssistant(session, L(session.lang,
          `${check.lateCount} dari ${kel.orders.length} order contoh melewati janji kirim per ${asOf}:\n${lines}\nSebutkan nomornya (mis. “Cek pesanan #842”) untuk detail dan draf balasannya.`,
          `${check.lateCount} of ${kel.orders.length} sample orders are past their promised date as of ${asOf}:\n${lines}\nName a number (e.g. “Check order #842”) for details and a reply draft.`), [
          { tool: 'cek_status_order', summary: L(session.lang, `${check.lateCount} order terlambat dihitung dari orders.csv contoh.`, `${check.lateCount} late orders computed from the sample orders.csv.`) },
        ]);
      }
    } else if (ns === 'toko' && verb === 'ticket') {
      prepareTokoTicket(session, rest);
    } else if (ns === 'salon' && verb === 'check') {
      const sal = salonDataset();
      const req = sal?.requests.find((r) => `${r.staf}|${r.hari}|${r.jamMin}` === rest);
      if (!req || !sal) pushAssistant(session, L(session.lang, 'Permintaan itu tidak ditemukan di data contoh.', 'That request was not found in the sample data.'));
      else doSalonCheck(session, store, { staf: req.staf, hari: req.hari, jamMin: req.jamMin, durasiMenit: req.durasiMenit, nama: req.nama, layanan: req.layanan });
    } else if (ns === 'salon' && verb === 'choose') {
      chooseSalonSlot(session, store, rest);
    } else if (ns === 'pengadaan' && verb === 'match') {
      doPengadaan(session, store);
    } else if (ns === 'ulasan' && verb === 'branch') {
      doUlasanBranch(session, store, rest);
    } else if (ns === 'ulasan' && verb === 'respond') {
      prepareUlasanResponse(session, rest);
    } else if (ns === 'sdm' && verb === 'ask') {
      const sdm = sdmDataset();
      const idx = Number(rest);
      const q = sdm?.questions[idx];
      if (!q) pushAssistant(session, L(session.lang, 'Pertanyaan itu tidak ditemukan di panduan contoh.', 'That question was not found in the sample guide.'));
      else doSdmQuestion(session, store, q, idx);
    } else if (ns === 'katering' && verb === 'create') {
      session.lastIntentKind = 'katering';
      session.waitingForMenu = true;
      pushAssistant(session, L(session.lang,
        'Apa nama menunya? Anda juga bisa langsung menulis harga, misalnya “Ayam Sambal Matah Rp35.000”.',
        'What is the menu item called? You can include the price, e.g. “Ayam Sambal Matah Rp35.000”.'));
    } else if (ns === 'katering' && verb === 'quote-chat') {
      const catalog = session.catalog.map((c) => ({ id: c.id, nama: c.nama, harga: c.harga, minOrder: c.minOrder, satuan: c.satuan }));
      const p = parseChatRequest(rest, catalog);
      if (!p.item || p.qty === null || !p.day) {
        pushAssistant(session, L(session.lang, 'Chat itu belum bisa dihitung dari katalog sesi. Sebutkan menu, jumlah, dan harinya di chat.', 'That chat cannot be priced from the session catalog yet. Name the item, quantity, and day in chat.'));
      } else {
        const { quote, trace } = buildQuote(session, store, session.catalog.find((c) => c.id === p.item!.id)!, p.qty, p.day);
        session.quote = quote;
        session.pendingQuote = null;
        pushAssistant(session, quoteAssistantText(session, quote, session.catalog.find((c) => c.id === p.item!.id)!), trace);
        quote.messageId = session.messages.at(-1)?.id;
      }
    } else if (ns === 'katering' && verb === 'quote-new') {
      const item = session.catalog.find((c) => c.id === rest);
      if (!item) {
        pushAssistant(session, L(session.lang, 'Menu barunya tidak ditemukan di katalog sesi.', 'The new item was not found in the session catalog.'));
      } else {
        const fitDay = WEEK_ORDER.map((d) => ({ day: d, remaining: session.production[d] ? session.production[d].capacity - session.production[d].booked : 0 }))
          .filter((x) => x.remaining >= item.minOrder).sort((a, b) => b.remaining - a.remaining)[0];
        if (!fitDay) {
          pushAssistant(session, L(session.lang, `Belum ada hari dengan sisa produksi sebesar minimum ${item.minOrder} ${item.satuan} untuk ${item.nama}.`, `No day has ${item.minOrder} ${item.satuan} of production left for ${item.nama} yet.`));
        } else {
          const { quote, trace } = buildQuote(session, store, item, item.minOrder, fitDay.day);
          session.quote = quote;
          session.pendingQuote = null;
          pushAssistant(session, quoteAssistantText(session, quote, item), trace);
          quote.messageId = session.messages.at(-1)?.id;
        }
      }
    } else {
      return { ok: false, status: 400, message: `Aksi “${actionId}” tidak dikenal.` };
    }
    finalizeRecommendations(session);
    return { ok: true, status: 200, message: 'ok' };
  } catch (err) {
    session.suggestionsManual = false;
    finalizeRecommendations(session);
    return { ok: false, status: 400, message: err instanceof Error ? err.message : String(err) };
  }
}

export function decidePendingApproval(session: ChatSession, approvalId: string, decision: 'approve' | 'reject'): { ok: boolean; message: string; status: number } {
  const p = session.pendingApproval;
  if (!p || p.id !== approvalId) {
    return { ok: false, status: 409, message: L(session.lang, 'Kartu persetujuan ini sudah berubah atau selesai. Periksa kartu terbaru.', 'This approval card has changed or finished. Please check the latest card.') };
  }
  if (decision === 'reject') {
    session.pendingApproval = null;
    if (p.kind === 'salon-booking') session.salonPending = null;
    pushAssistant(session, L(session.lang, 'Draf itu ditolak — tidak ada yang dicatat atau dikirim.', 'That draft was rejected — nothing was recorded or sent.'));
    session.suggestionsManual = false;
    finalizeRecommendations(session);
    return { ok: true, status: 200, message: 'Ditolak.' };
  }
  session.pendingApproval = null;
  session.suggestionsManual = false;
  if (p.kind === 'toko-tiket') {
    const n = session.tokoTickets.length + 1;
    const ticketId = `TIKET-SIM-${String(n).padStart(3, '0')}`;
    session.tokoTickets.push({ ticketId, orderId: p.orderId ?? '' });
    markArtifact(session, 'toko', L(session.lang, `Tiket ${ticketId} untuk #${p.orderId ?? ''} (simulasi)`, `Ticket ${ticketId} for #${p.orderId ?? ''} (simulated)`), p.text);
    pushAssistant(session, L(session.lang, `${ticketId} tercatat untuk pesanan #${p.orderId ?? ''} (simulasi sesi ini). Berkas tiketnya bisa diunduh dari panel.`, `${ticketId} recorded for order #${p.orderId ?? ''} (this session's simulation). Its file can be downloaded from the panel.`), [
      { tool: 'buat_tiket', summary: L(session.lang, `Tiket simulasi ${ticketId} dibuat untuk #${p.orderId ?? ''}.`, `Simulated ticket ${ticketId} created for #${p.orderId ?? ''}.`), detail: { ticketId, status: 'simulated', orderId: p.orderId ?? '' } },
    ]);
  } else if (p.kind === 'salon-booking') {
    const sal = salonDataset();
    const takenNow = salonTaken(session)(p.slotId ?? '');
    const slot = sal?.schedule.find((s) => s.id === p.slotId);
    if (!slot || slot.status !== 'free' || takenNow) {
      session.salonPending = null;
      pushAssistant(session, L(session.lang, `Slot ${p.slotLabel ?? ''} sudah tidak kosong — janji tidak dicatat. Sebutkan jadwal yang diinginkan lagi.`, `Slot ${p.slotLabel ?? ''} is no longer free — no appointment was recorded. Please name another schedule.`));
    } else {
      session.salonSeq += 1;
      const bookingId = `BOOK-SIM-${String(session.salonSeq).padStart(3, '0')}`;
      session.salonBookings.push({ bookingId, slotId: slot.id, slotLabel: slotLabel(slot), staff: p.staff ?? slot.staff, customer: p.customer ?? 'Pelanggan salon', service: p.service ?? 'Layanan salon' });
      session.salonPending = null;
      markArtifact(session, 'salon', L(session.lang, `Konfirmasi janji ${bookingId} — ${slotLabel(slot)}`, `Appointment confirmation ${bookingId} — ${slotLabel(slot)}`), p.text);
      pushAssistant(session, L(session.lang, `Janji tercatat: ${bookingId} untuk ${slotLabel(slot)} dengan ${p.staff ?? slot.staff} (jadwal demo sesi ini). Slot ini tidak akan ditawarkan lagi.`, `Appointment recorded: ${bookingId} for ${slotLabel(slot)} with ${p.staff ?? slot.staff} (this session's demo schedule). This slot will not be offered again.`), [
        { tool: 'buat_booking_simulasi', summary: L(session.lang, `Booking simulasi ${bookingId} tercatat untuk ${slotLabel(slot)}.`, `Simulated booking ${bookingId} recorded for ${slotLabel(slot)}.`), detail: { bookingId, status: 'simulated', slotId: slot.id, slotLabel: slotLabel(slot) } },
      ]);
    }
  } else if (p.kind === 'pengadaan-klarifikasi') {
    session.pengadaanApproved = true;
    markArtifact(session, 'pengadaan', L(session.lang, 'Draf klarifikasi pemasok', 'Supplier clarification draft'), p.text);
    pushAssistant(session, L(session.lang, 'Draf klarifikasi siap diunduh. Belum ada pesan yang dikirim ke pemasok.', 'The clarification draft is ready to download. Nothing was sent to the supplier.'));
  } else if (p.kind === 'ulasan-response') {
    if (p.branch && !session.ulasanRespondedBranches.includes(p.branch)) session.ulasanRespondedBranches.push(p.branch);
    markArtifact(session, 'ulasan', L(session.lang, `Draf balasan ${p.branch ?? ''}`, `Reply draft for ${p.branch ?? ''}`), p.text);
    pushAssistant(session, L(session.lang, `Draf balasan ${p.branch ?? ''} siap disalin/unduh. Belum ada ulasan yang terbalas sungguhan — ini draf demo.`, `The reply draft for ${p.branch ?? ''} is ready to copy/download. No real reply was posted — this is a demo draft.`));
  } else if (p.kind === 'sdm-answer' || p.kind === 'sdm-hr') {
    if (session.sdmLastIndex !== null && !session.sdmHandledIndexes.includes(session.sdmLastIndex)) {
      session.sdmHandledIndexes.push(session.sdmLastIndex);
    }
    markArtifact(session, 'sdm', L(session.lang, p.kind === 'sdm-answer' ? 'Jawaban panduan' : 'Draf tanya HR', p.kind === 'sdm-answer' ? 'Guide answer' : 'Ask-HR draft'), p.text);
    pushAssistant(session, L(session.lang, 'Teksnya siap disalin/unduh dari panel. Belum ada pesan yang dikirim ke mana pun.', 'The text is ready to copy/download from the panel. Nothing was sent anywhere.'));
  }
  finalizeRecommendations(session);
  return { ok: true, status: 200, message: 'Disetujui.' };
}

export function buildChatArtifact(session: ChatSession, kind: string): string {
  // Berkas unduhan berisi teks siap pakai saja; label simulasi tetap tampil di UI.
  const body = session.artifactTexts[kind] ?? '';
  const extra = kind === 'salon'
    ? `\n${session.salonBookings.map((b) => `- ${b.bookingId} · ${b.slotLabel} · ${b.staff} · ${b.customer} · ${b.service}`).join('\n')}`
    : kind === 'toko'
      ? `\n${session.tokoTickets.map((t) => `- ${t.ticketId} · #${t.orderId}`).join('\n')}`
      : '';
  return `${body}${extra ? `\n${extra}` : ''}\n`;
}

// A pending decision or a clarification belongs to the job that requested it.
function focusCase(session: ChatSession, context: ChatContext): void {
  if (context === session.activeContext) return;
  const { pendingApproval, suggestionsManual, suggestions, recommendations, lastArtifact } = session;
  session.paused.set(session.activeContext, { pendingApproval, suggestionsManual, suggestions, recommendations, lastArtifact });
  const saved = session.paused.get(context);
  session.paused.delete(context);
  session.activeContext = context;
  session.pendingApproval = saved?.pendingApproval ?? null;
  session.lastArtifact = saved?.lastArtifact ?? null;
  session.suggestionsManual = saved?.suggestionsManual ?? false;
  session.suggestions = saved?.suggestions ?? [];
  session.recommendations = saved?.recommendations ?? [];
  session.offeredActions.clear();
}

export function setChatContext(session: ChatSession, context: string): boolean {
  if (context !== 'all' && !CASE_IDS.includes(context as CaseId)) return false;
  focusCase(session, context as ChatContext);
  finalizeRecommendations(session);
  return true;
}

/** Hitung ulang status draf dari katalog sesi aktual; mengembalikan jejak tool cari_katalog. */
function refreshDraft(session: ChatSession, store: Store): ChatTraceStep[] {
  const draft = session.draftProduct;
  if (!draft) return [];
  const trace: ChatTraceStep[] = [];
  let searchCount = session.catalog.length;
  try {
    const res = callReadTool(store, sessionDataset(session), 'cari_katalog', { query: draft.nama });
    const items = (res.items as unknown[]) ?? [];
    searchCount = items.length;
    trace.push({
      tool: 'cari_katalog',
      summary: L(session.lang, `Mencari “${trunc(draft.nama, 40)}” di katalog sesi: ${items.length} hasil dari ${session.catalog.length} menu.`, `Searching “${trunc(draft.nama, 40)}” in the session catalog: ${items.length} result(s) out of ${session.catalog.length} items.`),
      detail: res,
    });
  } catch {
    trace.push({ tool: 'cari_katalog', summary: L(session.lang, 'Pencarian katalog gagal dibaca.', 'Catalog search could not be read.') });
  }
  const dup = findDuplicate(session.catalog, draft.nama);
  draft.duplicateOf = dup ? { id: dup.id, nama: dup.nama, harga: dup.harga, minOrder: dup.minOrder, satuan: dup.satuan } : null;
  draft.missing = [];
  if (draft.harga === null) draft.missing.push('harga');
  if (draft.minOrder === null) draft.missing.push('minOrder');
  draft.checks = [
    L(session.lang, `${session.catalog.length} menu di katalog sesi diperiksa; pencarian nama menemukan ${searchCount} hasil.`, `${session.catalog.length} items in the session catalog checked; name search found ${searchCount} result(s).`),
    dup
      ? L(session.lang, `Nama sudah dipakai: “${dup.nama}” (${formatRupiah(dup.harga)}, minimal ${dup.minOrder} ${dup.satuan}). Menu ini belum dibuat.`, `Name already in use: “${dup.nama}” (${formatRupiah(dup.harga)}, minimum ${dup.minOrder} ${dup.satuan}). This item was not created.`)
      : L(session.lang, 'Tidak ada nama yang sama di katalog sesi ini.', 'No identical name exists in this session catalog.'),
    draft.harga !== null
      ? L(session.lang, `Harga tercatat ${formatRupiah(draft.harga)} per ${draft.satuan}.`, `Price recorded at ${formatRupiah(draft.harga)} per ${draft.satuan}.`)
      : L(session.lang, 'Harga belum tercatat.', 'Price is not recorded yet.'),
    draft.minOrder !== null
      ? L(session.lang, `Minimum pesanan ${draft.minOrder} ${draft.satuan}.`, `Minimum order ${draft.minOrder} ${draft.satuan}.`)
      : L(session.lang, 'Minimum pesanan belum tercatat.', 'Minimum order is not recorded yet.'),
    L(session.lang, `Kategori “${draft.kategori}” dan satuan “${draft.satuan}” adalah saran — periksa atau ubah sebelum simpan.`, `Category “${draft.kategori}” and unit “${draft.satuan}” are suggestions — review or change them before saving.`),
  ];
  draft.status = draft.missing.length === 0 && !dup ? 'ready' : 'collecting';
  return trace;
}

function newDraft(nama: string): ProductDraft {
  return {
    id: `draf-${randomUUID()}`,
    version: 1,
    nama,
    harga: null,
    minOrder: null,
    satuan: 'kotak',
    kategori: suggestKategori(nama),
    deskripsi: '',
    status: 'collecting',
    missing: ['harga', 'minOrder'],
    duplicateOf: null,
    checks: [],
  };
}

function bumpDraft(draft: ProductDraft): void {
  draft.version += 1;
}

export interface SaveMenuArgs {
  sessionId: string;
  draftId: string;
  version: number;
  approvalToken: string;
  nama: string;
  harga: number;
  minOrder: number;
  satuan: string;
  kategori: string;
  deskripsi: string;
}

/**
 * Tool tulis katalog sesi. Satu-satunya jalan menulis menu baru.
 * Menolak tanpa approval token server yang sah dan terikat
 * (sessionId + draftId + version), menolak draf basi/ganda/duplikat,
 * lalu memverifikasi dengan membaca ulang katalog lewat cari_katalog.
 */
export function simpanMenuTool(reg: ChatSessions, store: Store, args: SaveMenuArgs): Record<string, unknown> {
  const session = reg.get(args.sessionId);
  if (!session) throw new Error('Sesi katalog tidak ditemukan atau sudah kedaluwarsa.');
  const draft = session.draftProduct;
  if (!draft || draft.id !== args.draftId || draft.version !== args.version) {
    throw new Error('Draf basi atau sudah diputuskan: draftId/version tidak cocok dengan draf aktif sesi ini. Tidak ada yang ditulis.');
  }
  if (!reg.consumeGrant(args.approvalToken, args.sessionId, args.draftId, args.version)) {
    throw new Error('approval_required: simpan_menu_katalog wajib approval tombol Simpan dari pemilik sesi yang terikat pada draf ini. Panggilan tanpa token yang sah ditolak dan tidak menulis apa pun.');
  }
  const dup = findDuplicate(session.catalog, args.nama);
  if (dup) throw new Error(`Nama “${args.nama}” sudah ada di katalog sesi (“${dup.nama}”). Tidak ada duplikat yang ditulis.`);
  if (session.catalog.length >= 15 + MAX_NEW_PRODUCTS) throw new Error('Katalog sesi demo sudah penuh untuk sesi ini.');
  const baseId = slugify(args.nama);
  let id = baseId;
  let suffix = 2;
  while (session.catalog.some((c) => c.id === id)) {
    id = `${baseId}-${suffix}`;
    suffix += 1;
  }
  const item: SessionCatalogItem = {
    id,
    nama: args.nama,
    harga: args.harga,
    minOrder: args.minOrder,
    satuan: args.satuan,
    kategori: args.kategori || suggestKategori(args.nama),
    deskripsi: args.deskripsi,
    isNew: true,
  };
  session.catalog.push(item);
  // Verifikasi baca-ulang dari katalog sesi (bukan dari args).
  const verify = callReadTool(store, sessionDataset(session), 'cari_katalog', { query: item.nama });
  const found = ((verify.items as Array<Record<string, unknown>>) ?? []).find((i) => i.id === item.id);
  if (!found) {
    session.catalog = session.catalog.filter((c) => c.id !== item.id);
    throw new Error('Verifikasi gagal: produk baru tidak ditemukan saat katalog dibaca ulang. Produk dibatalkan dari katalog sesi.');
  }
  session.draftProduct = null;
  session.lastCreatedId = item.id;
  return {
    saved: true,
    item: { ...item },
    catalogCount: session.catalog.length,
    verified: { id: found.id, name: found.name, priceIdr: found.priceIdr, minQty: found.minQty, unit: found.unit },
  };
}

function buildWaText(q: QuoteDraft, lang: Lang, satuan: string): string {
  return lang === 'id'
    ? `Halo, berikut penawaran Dapur Nusantara untuk ${q.day}:\n${q.qty} ${satuan} × ${q.nama} @ ${formatRupiah(q.harga)}\nTotal ${formatRupiah(q.total)}\nApakah jumlah dan harinya sudah sesuai?`
    : `Hello, here is a quote from Dapur Nusantara for ${q.day}:\n${q.qty} ${unitWord('en', satuan)} × ${q.nama} @ ${formatRupiah(q.harga)}\nTotal ${formatRupiah(q.total)}\nDoes the quantity and day work for you?`;
}

export function quoteWaLink(q: QuoteDraft): string {
  return `https://wa.me/?text=${encodeURIComponent(q.waText)}`;
}

export function buildQuoteDownload(session: ChatSession, kind: 'md' | 'csv'): string {
  const q = session.quote;
  if (!q) throw new Error('Belum ada penawaran.');
  const lang = session.lang;
  if (kind === 'csv') {
    const cell = (v: string) => (/[\",\n]/.test(v) ? `\"${v.replaceAll('\"', '\"\"')}\"` : v);
    const rows = [
      ['produk', 'harga_satuan', 'qty', 'hari', 'total', 'sisa_kapasitas_hari', 'minimum', 'status'],
      [q.nama, String(q.harga), String(q.qty), q.day, String(q.total), `${q.remaining}`, `${q.minOrder}`, q.status],
    ];
    return `\uFEFF${rows.map((r) => r.map(cell).join(',')).join('\n')}\n`;
  }
  const lines = [
    `# ${lang === 'id' ? 'Penawaran Dapur Nusantara' : 'Dapur Nusantara quote'}`,
    '',
    `- ${lang === 'id' ? 'Produk' : 'Product'}: ${q.nama}`,
    `- ${lang === 'id' ? 'Harga satuan' : 'Unit price'}: ${formatRupiah(q.harga)}`,
    `- ${lang === 'id' ? 'Jumlah' : 'Quantity'}: ${q.qty} ${session.catalog.find(item => item.id === q.itemId)?.satuan ?? ''}`,
    `- ${lang === 'id' ? 'Hari' : 'Day'}: ${q.day} (${lang === 'id' ? 'sisa kapasitas' : 'remaining capacity'} ${q.remaining} ${lang === 'id' ? 'kotak' : 'boxes'} dari ${q.capacity})`,
    `- Minimum: ${q.minOrder}`,
    `- Total: ${formatRupiah(q.total)} (${formatRupiah(q.harga)} × ${q.qty})`,
    '',
    lang === 'id' ? 'Draf WhatsApp:' : 'WhatsApp draft:',
    q.waText,
    quoteWaLink(q),
  ];
  return `${lines.join('\n')}\n`;
}

function pushAssistant(session: ChatSession, text: string, trace?: ChatTraceStep[]): ChatMessage {
  const previous = session.messages.at(-1);
  if (previous?.role === 'user') previous.context = session.activeContext;
  const msg: ChatMessage = {
    id: randomUUID(),
    context: session.activeContext,
    role: 'assistant',
    text,
    ts: nowIso(),
    ...(trace && trace.length ? { trace } : {}),
  };
  session.messages.push(msg);
  if (session.messages.length > MAX_MESSAGES) {
    session.messages = session.messages.slice(-MAX_MESSAGES);
  }
  return msg;
}

function unitWord(lang: Lang, satuan: string): string {
  if (lang === 'id') return satuan;
  const map: Record<string, string> = { kotak: 'boxes', box: 'boxes', porsi: 'portions', paket: 'packages', pax: 'pax', cup: 'cups', orang: 'people' };
  return map[satuan] ?? satuan;
}

function helpText(lang: Lang): string {
  return lang === 'id'
    ? 'Saya belum menangkap maksudnya. Coba salah satu dari ini:\n• Pesanan: “Cek pesanan #842” atau “Lihat yang terlambat”\n• Ulasan: “Lihat ulasan kedai kopi”, lalu sebutkan cabang (mis. “Tebet”)\n• Salon: “Cek jadwal Rani untuk Sabtu”\n• Pengadaan: “Cocokkan tagihan pemasok”\n• SDM: “Bagaimana aturan cuti?”\n• Katering: “Buat menu Ayam Sambal Matah Rp35.000” atau “Buat penawaran 20 kotak Paket hemat rendang mini untuk Selasa”\nAtau ketuk rekomendasi di bawah — isinya mengikuti data contoh sesi ini.'
    : 'I could not catch that. Try one of these:\n• Orders: “Check order #842” or “View late orders”\n• Reviews: “Lihat ulasan kedai kopi”, then name a branch (e.g. “Tebet”)\n• Salon: “Cek jadwal Rani untuk Sabtu”\n• Procurement: “Cocokkan tagihan pemasok”\n• HR: “Bagaimana aturan cuti?”\n• Catering: “Buat menu Ayam Sambal Matah Rp35.000” or “Buat penawaran 20 kotak Paket hemat rendang mini untuk Selasa”\nOr tap a recommendation below — it follows this session\'s sample data.';
}

function quoteSuggestions(_lang: Lang, _q: QuoteDraft): string[] {
  // Perbaikan penawaran sekarang lewat tombol pada kartu (cek server ulang),
  // bukan chip perintah yang tampil sebagai pesan pengguna di riwayat.
  return [];
}

/** Satu penjelasan singkat per hasil hitung penawaran; dipakai jalur chat dan tombol revisi. */
function quoteAssistantText(session: ChatSession, quote: QuoteDraft, item: SessionCatalogItem): string {
  const unit = unitWord(session.lang, item.satuan);
  if (quote.status === 'ready') {
    return L(session.lang,
      `Dapur masih bisa menyiapkan ${quote.remaining} kotak pada ${quote.day}. Pesanan ${quote.qty} ${item.satuan} memenuhi batas minimum. Silakan cek penawarannya.`,
      `${quote.day} still has room for ${quote.remaining} boxes. ${quote.qty} ${unit} meets the minimum. Please check the quote on the card.`);
  }
  if (!quote.fits && !quote.meetsMinimum) {
    return L(session.lang,
      `${quote.qty} ${item.satuan} untuk ${quote.day} belum bisa: sisanya tinggal ${quote.remaining} kotak dan jumlahnya masih di bawah minimum ${quote.minOrder} ${item.satuan}.`,
      `${quote.qty} ${unit} for ${quote.day} is not possible yet: only ${quote.remaining} boxes remain and the quantity is still below the ${quote.minOrder} ${unit} minimum.`);
  }
  if (!quote.fits) {
    return L(session.lang,
      `${quote.day} tersisa ${quote.remaining} kotak, jadi ${quote.qty} ${item.satuan} tidak muat hari itu.${quote.alternatives.length ? ` Hari yang muat: ${quote.alternatives.map((a) => a.day).join(', ')}.` : ' Belum ada hari lain yang cukup.'}`,
      `${quote.day} has only ${quote.remaining} boxes left, so ${quote.qty} ${unit} does not fit that day.${quote.alternatives.length ? ` Days that fit: ${quote.alternatives.map((a) => a.day).join(', ')}.` : ' No other day fits yet.'}`);
  }
  return L(session.lang,
    `${quote.qty} ${item.satuan} belum cukup untuk ${quote.nama}. Minimalnya ${quote.minOrder} ${item.satuan}.`,
    `${quote.qty} ${unit} is not enough for ${quote.nama}. The minimum is ${quote.minOrder} ${unit}.`);
}

function buildQuote(session: ChatSession, store: Store, item: SessionCatalogItem, qty: number, day: string): { quote: QuoteDraft; trace: ChatTraceStep[] } {
  const trace: ChatTraceStep[] = [];
  const hitung = callReadTool(store, sessionDataset(session), 'hitung_penawaran', { itemId: item.id, qty });
  trace.push({
    tool: 'hitung_penawaran',
    summary: L(session.lang, `Menghitung ${qty} × ${item.nama} dari harga katalog sesi ${formatRupiah(item.harga)}${hitung.meetsMinimum ? '' : ` — belum memenuhi minimum ${item.minOrder}`}.`, `Computing ${qty} × ${item.nama} from the session catalog price ${formatRupiah(item.harga)}${hitung.meetsMinimum ? '' : ` — below the minimum of ${item.minOrder}`}.`),
    detail: hitung,
  });
  const ds = sessionDataset(session);
  const prod = ds.kind === 'katering' ? productionForDay(ds, day) : null;
  if (!prod) throw new Error(`Hari “${day}” tidak ada di data produksi.`);
  const slot = callReadTool(store, ds, 'cek_slot_produksi', { day });
  trace.push({
    tool: 'cek_slot_produksi',
    summary: L(session.lang, `Kapasitas ${prod.day}: sisa ${prod.remaining} kotak dari ${prod.capacity} (terisi ${prod.booked}).`, `${prod.day} capacity: ${prod.remaining} boxes left out of ${prod.capacity} (${prod.booked} booked).`),
    detail: slot,
  });
  const fits = prod.remaining >= qty;
  const meetsMinimum = qty >= item.minOrder;
  const alternatives = fits ? [] : WEEK_ORDER
    .filter((d) => d !== prod.day)
    .map((d) => ({ day: d, remaining: session.production[d] ? session.production[d].capacity - session.production[d].booked : 0 }))
    .filter((a) => a.remaining >= qty)
    .sort((a, b) => b.remaining - a.remaining || WEEK_ORDER.indexOf(a.day) - WEEK_ORDER.indexOf(b.day))
    .slice(0, 3);
  const quote: QuoteDraft = {
    id: `penawaran-${randomUUID()}`,
    itemId: item.id,
    nama: item.nama,
    satuan: item.satuan,
    harga: item.harga,
    qty,
    day: prod.day,
    total: item.harga * qty,
    minOrder: item.minOrder,
    meetsMinimum,
    capacity: prod.capacity,
    booked: prod.booked,
    remaining: prod.remaining,
    fits,
    status: fits && meetsMinimum ? 'ready' : 'needs_attention',
    alternatives,
    waText: '',
  };
  quote.waText = buildWaText(quote, session.lang, item.satuan);
  return { quote, trace };
}

function quoteCandidates(session: ChatSession, text: string): SessionCatalogItem[] {
  const name = text.match(/“([^”]+)”/)?.[1];
  if (name) return session.catalog.filter(item => item.nama === name);
  const words = [...tokenSet(text)].filter(w => !QUOTE_WORDS.has(w) && !/^\d+$/.test(w));
  if (!words.length) {
    // Only a day/quantity changed. Keep the item the customer was discussing.
    const id = session.pendingQuote ? session.pendingQuote.itemId : session.quote?.itemId ?? session.lastCreatedId;
    return session.catalog.filter(item => item.id === id);
  }
  const matches = session.catalog.filter(item => {
    const tokens = tokenSet(item.nama);
    return words.every(w => tokens.has(w));
  });
  const exact = matches.find(item => normalizeMenuName(item.nama) === words.join(' '));
  return exact ? [exact] : matches;
}

/** Opsi jumlah sah: ≥ minimum katalog, dan bila hari sudah diketahui muat di sisa produksi. */
function validQtyOptions(session: ChatSession, item: SessionCatalogItem): number[] {
  const day = session.pendingQuote?.day ?? null;
  const remaining = day && session.production[day] ? session.production[day].capacity - session.production[day].booked : null;
  const cands = [item.minOrder, item.minOrder + 10, item.minOrder + 20];
  const valid = cands.filter((n) => remaining === null || n <= remaining);
  return valid.slice(0, 3);
}

/** Opsi hari sah: sisa produksi ≥ jumlah yang diminta. */
function validDayOptions(session: ChatSession, qty: number): Array<{ day: string; remaining: number }> {
  return WEEK_ORDER
    .filter((d) => session.production[d])
    .map((d) => ({ day: d, remaining: session.production[d].capacity - session.production[d].booked }))
    .filter((x) => x.remaining >= qty)
    .sort((a, b) => WEEK_ORDER.indexOf(a.day) - WEEK_ORDER.indexOf(b.day))
    .slice(0, 3);
}

/** Harga/minimum sah dari katalog sesi untuk chip klarifikasi draf produk. */
function draftChips(session: ChatSession, draft: ProductDraft): string[] {
  if (draft.missing.includes('harga')) {
    const same = session.catalog.filter((c) => c.kategori === draft.kategori);
    const pool = (same.length >= 2 ? same : session.catalog).map((c) => c.harga).sort((a, b) => a - b);
    const mid = pool[Math.floor(pool.length / 2)] ?? 35000;
    const prices = [...new Set([mid, ...pool.slice(0, 2)])].slice(0, 3);
    return prices.map((p) => formatRupiah(p));
  }
  if (draft.missing.includes('minOrder')) {
    const same = session.catalog.filter((c) => c.kategori === draft.kategori);
    const pool = (same.length >= 2 ? same : session.catalog).map((c) => c.minOrder).sort((a, b) => a - b);
    const mid = pool[Math.floor(pool.length / 2)] ?? 20;
    const opts = [...new Set([mid, mid + 10, Math.max(10, mid - 10)])].filter((n) => n >= 1).slice(0, 3);
    return opts.map((n) => L(session.lang, `${n} ${draft.satuan}`, `Minimum ${n} ${unitWord(session.lang, draft.satuan)}`));
  }
  return [];
}

function handleQuoteTurn(session: ChatSession, store: Store, text: string): boolean {
  const isNewQuote = isQuoteIntent(text);
  // Koreksi draf produk (ganti nama/harga/minimum) tidak boleh tertelan cabang penawaran.
  const isProductEdit = /(?:ganti\s+nama(?:nya)?|ubah\s+nama(?:nya)?|rename)/i.test(text)
    || /(?:ubah|ganti|change|set).*?(?:harga|price)|harganya|harga\s*jadi|price\s*(?:to|jadi)/i.test(text)
    || (session.draftProduct !== null && parseMinOrder(text) !== null);
  if (isProductEdit && !isNewQuote) return false;
  const correction = session.activeContext === 'chat-katering' && !isNewQuote && ((!session.draftProduct && session.quote !== null && session.quote.status !== 'approved') || session.pendingQuote !== null)
    && (parseDay(text) !== null || /^\s*(?:(?:ubah|ganti|change)\s+(?:jadi|to)\s+)?\d{1,6}\s*(kotak|box|boxes|porsi|portions|paket|packages|pax|cup|cups|orang|people)?\s*$/i.test(text));
  if (isCreateIntent(text) && !isNewQuote) return false;
  const pickingItem = session.activeContext === 'chat-katering' && session.pendingQuote?.itemId === null;
  if (!isNewQuote && !correction && !pickingItem) return false;
  focusCase(session, 'chat-katering');
  session.waitingForMenu = false;
  const matches = quoteCandidates(session, text);
  const resolvedItem = matches.length === 1 ? matches[0] : null;
  const details = text.replace(/“[^”]+”/g, '');
  const qtyFromText = parseQty(details);
  const dayFromText = parseDay(details);
  const pending = session.pendingQuote ?? { itemId: null, qty: null, day: null };
  const qty = qtyFromText ?? pending.qty ?? session.quote?.qty ?? null;
  const day = dayFromText ?? pending.day ?? session.quote?.day ?? null;
  if (!resolvedItem) {
    session.quote = null;
    session.pendingQuote = { itemId: null, qty, day };
    pushAssistant(session, L(session.lang,
      matches.length ? 'Ada beberapa menu yang cocok. Pilih satu untuk penawaran ini.' : 'Menu mana yang dimaksud? Pilih dari katalog atau ketik nama menunya.',
      matches.length ? 'Several items match. Which one should I quote?' : 'Which item should I quote? Pick one from the catalog or type its name.'));
    chips(session, (matches.length ? matches : session.catalog).slice(0, 3).map(item => `“${item.nama}”`));
    return true;
  }
  if (qty === null) {
    session.pendingQuote = { itemId: resolvedItem.id, qty: null, day };
    chips(session, validQtyOptions(session, resolvedItem).map((n) => L(session.lang, `${n} ${unitWord(session.lang, resolvedItem.satuan)}`, `${n} ${unitWord(session.lang, resolvedItem.satuan)}`)));
    pushAssistant(session, L(session.lang,
      `Siap, menunya ${resolvedItem.nama} (${formatRupiah(resolvedItem.harga)}, minimum ${resolvedItem.minOrder} ${resolvedItem.satuan}). Untuk berapa ${resolvedItem.satuan} penawarannya?`,
      `Got it, the item is ${resolvedItem.nama} (${formatRupiah(resolvedItem.harga)}, minimum ${resolvedItem.minOrder} ${resolvedItem.satuan}). For how many ${resolvedItem.satuan} should the quote be?`));
    return true;
  }
  if (day === null) {
    session.pendingQuote = { itemId: resolvedItem.id, qty, day: null };
    chips(session, validDayOptions(session, Math.max(qty, resolvedItem.minOrder)).map(x => x.day));
    pushAssistant(session, L(session.lang,
      `Untuk hari apa ${qty} ${resolvedItem.satuan} ${resolvedItem.nama} ini? Sisa kapasitas: ${productionText(session)}.`,
      `Quantity ${qty} recorded. For which day? Remaining capacity: ${productionText(session)}.`));
    return true;
  }
  const { quote, trace } = buildQuote(session, store, resolvedItem, qty, day);
  session.quote = quote;
  session.pendingQuote = null;
  pushAssistant(session, quoteAssistantText(session, quote, resolvedItem), trace);
  session.suggestionsManual = false;
  session.suggestions = [];
  quote.messageId = session.messages.at(-1)?.id;
  return true;
}

function productionText(session: ChatSession): string {
  return WEEK_ORDER
    .filter((d) => session.production[d])
    .map((d) => `${d} sisa ${session.production[d].capacity - session.production[d].booked}`)
    .join(', ');
}

function handleOrderTurn(session: ChatSession, store: Store, text: string): boolean {
  const lower = text.toLowerCase();
  const hasKeyword = /\b(cek|check|status|lacak|track|resi|tracking)\b/.test(lower) && /\b(pesanan|order|paket|package)\b/.test(lower);
  const hashNum = text.match(/#\s*(\d{3,6})/);
  if (!hasKeyword && !hashNum) return false;
  const numMatch = text.match(/#?\s*(\d{3,6})/);
  if (!numMatch) return false;
  doCheckOrder(session, store, numMatch[1]);
  return true;
}

function cleanRenameTarget(raw: string): string {
  return raw
    .replace(/,?\s*(?:seharga|dengan harga|harga|price|sebesar)\s+.*$/i, '')
    .replace(/,?\s*(?:minimal|minimum|min\.?)\s+\d+.*$/i, '')
    .replace(/[\s,;:.]+$/u, '')
    .trim()
    .slice(0, 80);
}

function handleProductTurn(session: ChatSession, store: Store, text: string): boolean {
  const lang = session.lang;
  const createIntent = isCreateIntent(text);
  const draft = session.draftProduct;
  const renameMatch = text.match(/(?:ganti\s+nama(?:nya)?|ubah\s+nama(?:nya)?|rename)\s*(?:jadi|menjadi|to|:)?\s*:?\s*(.+)/i);
  const priceEditHint = /(?:ubah|ganti|change|set).*?(?:harga|price)|harganya|harga\s*jadi|price\s*(?:to|jadi)/i.test(text);
  const minParsed = parseMinOrder(text);
  const priceParsed = parsePriceId(text);
  const bareNumber = text.trim().match(/^(\d{1,6})\s*(kotak|box|porsi|paket|pax|cup|orang)?$/i);
  const barePrice = text.trim().match(/^(?:rp\s*)?\d{1,8}(?:[.,]\d+)?\s*(?:rb|ribu|k)?$/i) && priceParsed !== null;

  let changed = false;
  if (createIntent) {
    focusCase(session, 'chat-katering');
    const name = extractMenuName(text);
    if (!name) {
      pushAssistant(session, L(lang,
        'Nama menunya belum terbaca. Tulis misalnya “Buat menu Ayam Sambal Matah Rp35.000”.',
        'I could not read the menu name. Write for example “Create menu Ayam Sambal Matah Rp35.000”.'));
      session.waitingForMenu = true;
      chips(session, []);
      return true;
    }
    session.waitingForMenu = false;
    if (draft && normalizeMenuName(draft.nama) !== normalizeMenuName(name)) {
      session.draftProduct = newDraft(name);
    } else if (!draft) {
      session.draftProduct = newDraft(name);
    }
    const d = session.draftProduct!;
    if (priceParsed !== null) d.harga = priceParsed;
    if (minParsed) {
      d.minOrder = minParsed.qty;
      if (minParsed.unit) d.satuan = minParsed.unit;
    }
    changed = true;
  } else if (draft && renameMatch) {
    const newName = cleanRenameTarget(renameMatch[1]);
    if (newName.length >= 3) {
      draft.nama = newName;
      draft.kategori = suggestKategori(newName);
      changed = true;
    }
  } else if (draft && priceEditHint && priceParsed !== null) {
    draft.harga = priceParsed;
    changed = true;
  } else if (draft && minParsed && /(minimal|minimum|min|ubah|ganti|change)/i.test(text)) {
    draft.minOrder = minParsed.qty;
    if (minParsed.unit) draft.satuan = minParsed.unit;
    if (priceParsed !== null && /(ribu|rb|rp|\.\d{3}|harga|price)/i.test(text)) draft.harga = priceParsed;
    changed = true;
  } else if (draft && barePrice && draft.missing.includes('harga')) {
    draft.harga = priceParsed;
    changed = true;
  } else if (draft && bareNumber && draft.missing.includes('minOrder')) {
    const n = Number(bareNumber[1]);
    if (n >= 1 && n <= 100_000) {
      draft.minOrder = n;
      if (bareNumber[2]) draft.satuan = bareNumber[2].toLowerCase();
      changed = true;
    }
  } else if (draft && priceParsed !== null && minParsed === null && draft.missing.includes('harga') && /(ribu|rb|rp|\.\d{3}|harga|price)/i.test(text)) {
    draft.harga = priceParsed;
    changed = true;
  }

  if (!changed) {
    // Gabungan cepat tanpa kata kunci edit, mis. “35 ribu, minimal 10 kotak” saat draf menunggu.
    if (draft && priceParsed !== null && minParsed) {
      draft.harga = priceParsed;
      draft.minOrder = minParsed.qty;
      if (minParsed.unit) draft.satuan = minParsed.unit;
      changed = true;
    }
  }
  if (!changed) return false;

  const d = session.draftProduct!;
  bumpDraft(d);
  const trace = refreshDraft(session, store);
  if (d.duplicateOf) {
    const dup = d.duplicateOf;
    const suggestedName = `${d.nama} Spesial`;
    chips(session, [
      L(lang, `Ganti nama jadi ${suggestedName}`, `Rename to ${suggestedName}`),
      L(lang, `Ganti nama jadi ${d.nama} — Menu Baru`, `Rename to ${d.nama} — New Menu`),
    ]);
    pushAssistant(session, L(lang,
      `“${d.nama}” tidak saya buat karena nama itu sudah ada di katalog sesi: “${dup.nama}” — ${formatRupiah(dup.harga)}, minimal ${dup.minOrder} ${dup.satuan}. Belum ada yang disimpan. Ganti namanya dulu, misalnya tekan saran di bawah atau tulis “ganti nama jadi …”.`,
      `I did not create “${d.nama}” because that name already exists in the session catalog: “${dup.nama}” — ${formatRupiah(dup.harga)}, minimum ${dup.minOrder} ${dup.satuan}. Nothing was saved. Rename it first — tap a suggestion below or type “rename to …”.`), trace);
    return true;
  }
  if (d.missing.includes('harga')) {
    chips(session, draftChips(session, d));
    pushAssistant(session, L(lang,
      `Nama “${d.nama}” belum ada di katalog. Berapa harga per ${d.satuan}?`,
      `Noted “${d.nama}”. What is the price per ${d.satuan}? Reply for example “35k” — or edit it directly on the draft card.`), trace);
    return true;
  }
  if (d.missing.includes('minOrder')) {
    chips(session, draftChips(session, d));
    pushAssistant(session, L(lang,
      `Saya cek ${session.catalog.length} menu. Nama “${d.nama}” masih tersedia. Harganya ${formatRupiah(d.harga!)}. Minimal pesan berapa ${d.satuan}?`,
      `Price ${formatRupiah(d.harga!)} recorded for “${d.nama}”. What is the minimum order in ${d.satuan}?`), trace);
    return true;
  }
  session.suggestionsManual = false;
  session.suggestions = [];
  pushAssistant(session, L(lang,
    `Draf “${d.nama}” siap. Periksa detailnya sebelum menyimpan ke katalog.`,
    `Draft “${d.nama}” is ready to review: ${formatRupiah(d.harga!)} per ${d.satuan}, minimum ${d.minOrder} ${d.satuan}, suggested category “${d.kategori}”. Review the draft card, change anything needed, then press “Save to catalog” — or “Cancel”. Nothing has been saved yet.`), trace);
  return true;
}

function handleCatalogQuery(session: ChatSession, store: Store, text: string): boolean {
  const lower = text.toLowerCase();
  // "lihat/cari" generik di kasus lain tidak boleh pindah ke katering; hanya kata katering eksplisit yang boleh.
  const explicitCatalog = /\b(menu|katalog|catalog|produk|penawaran|quote)\b/i.test(text);
  if (!explicitCatalog && session.activeContext !== 'all' && session.activeContext !== 'chat-katering') return false;
  const isQuery = /\b(katalog|catalog|items do you have)\b/.test(lower)
    || /^menu\b/.test(lower)
    || /\b(apa saja|ada apa|lihat|cari|search|list)\b/.test(lower)
    || (/\bada\b/.test(lower) && /\bmenu\b/.test(lower));
  if (!isQuery) return false;
  focusCase(session, 'chat-katering');
  session.waitingForMenu = false;
  const res = callReadTool(store, sessionDataset(session), 'cari_katalog', { query: text });
  const items = (res.items as Array<Record<string, unknown>>) ?? [];
  const trace: ChatTraceStep[] = [{
    tool: 'cari_katalog',
    summary: L(session.lang, `Mencari di katalog sesi (${session.catalog.length} menu): ${items.length} hasil.`, `Searching the session catalog (${session.catalog.length} items): ${items.length} result(s).`),
    detail: res,
  }];
  if (items.length === 0) {
    pushAssistant(session, L(session.lang,
      `Tidak ada menu yang cocok di katalog sesi ini (${session.catalog.length} menu). Coba kata lain, misalnya “rendang” atau “ayam”.`,
      `No item matches in this session catalog (${session.catalog.length} items). Try another word, such as “rendang” or “ayam”.`), trace);
  } else {
    const shown = items.slice(0, 6).map((i) => `• ${String(i.name)} — ${formatRupiah(Number(i.priceIdr))} (minimal ${String(i.minQty)} ${String(i.unit)})`).join('\n');
    pushAssistant(session, L(session.lang,
      `Saya menemukan ${items.length} menu:\n${shown}\nMau saya buatkan penawaran?`,
      `This session catalog has ${items.length} match(es):\n${shown}\nThe full catalog is in the “Catalog” panel. Want a quote for one of them?`), trace);
  }
  chips(session, items.slice(0, 3).map(item => L(session.lang, `Buat penawaran “${item.name}”`, `Quote “${item.name}”`)));
  return true;
}

export function validateChatMessageText(raw: unknown): string {
  if (typeof raw !== 'string' || raw.trim() === '') throw new Error('Pesan kosong. Tulis permintaanmu dulu, misalnya “Buat menu Ayam Sambal Matah Rp35.000”.');
  const text = raw.trim();
  if (text.length > MAX_MESSAGE_CHARS) throw new Error(`Pesan terlalu panjang (${text.length} karakter). Batas demo ${MAX_MESSAGE_CHARS} karakter — persingkat lalu kirim lagi.`);
  return text;
}

/** Satu giliran chat: pesan user masuk, cabang dipilih dari isi pesan + observasi tool, balasan disimpan server. */
export function processChatTurn(reg: ChatSessions, store: Store, session: ChatSession, rawText: unknown, lang?: Lang): ChatSession {
  void reg;
  const text = validateChatMessageText(rawText);
  if (lang === 'id' || lang === 'en') {
    if (session.lang !== lang) { session.lang = lang; session.suggestionsManual = false; }
  }
  session.expiresAt = Date.now() + SESSION_TTL_MS;
  session.messages.push({ id: randomUUID(), role: 'user', text, ts: nowIso() });
  const lower = text.toLowerCase();
  const catering = session.activeContext === 'chat-katering';
  const salon = session.activeContext === 'reservasi-salon';

  // Batalkan hanya membatalkan draf/kartu aktif; tidak menulis apa pun.
  if (/\b(batalkan|batal|batalin|cancel)\b/.test(lower)) {
    if (session.pendingApproval) {
      session.pendingApproval = null;
      if (salon) session.salonPending = null;
      pushAssistant(session, L(session.lang, 'Kartu persetujuan itu dibatalkan. Tidak ada yang dicatat atau dikirim.', 'That approval card was cancelled. Nothing was recorded or sent.'));
      session.suggestionsManual = false;
      return session;
    }
    if (salon || (catering && session.waitingForMenu)) {
      if (salon) {
        session.salonPending = null;
        session.waitingForStaffDay = null;
        session.salonAwaitDay = null;
      } else session.waitingForMenu = false;
      session.suggestionsManual = false;
      pushAssistant(session, L(session.lang, 'Dibatalkan. Tidak ada perubahan.', 'Cancelled. Nothing was changed.'));
      return session;
    }
    if (catering && session.draftProduct) {
      const name = session.draftProduct.nama;
      session.draftProduct = null;
      pushAssistant(session, L(session.lang,
        `Draf “${name}” dibatalkan. Tidak ada yang ditulis ke katalog — jumlah menu tetap ${session.catalog.length}.`,
        `Draft “${name}” cancelled. Nothing was written to the catalog — the item count stays at ${session.catalog.length}.`));
      session.suggestionsManual = false;
      session.suggestions = [];
      return session;
    }
    if (catering && (session.pendingQuote || (session.quote && session.quote.status !== 'approved'))) {
      session.quote = null;
      session.pendingQuote = null;
      pushAssistant(session, L(session.lang,
        'Penawaran dibatalkan. Tidak ada berkas yang dibuat dan tidak ada pesan yang terkirim.',
        'Quote cancelled. No file was created and no message was sent.'));
      session.suggestionsManual = false;
      session.suggestions = [];
      return session;
    }
    pushAssistant(session, L(session.lang,
      'Tidak ada draf aktif yang perlu dibatalkan. Ketuk rekomendasi di bawah atau tulis permintaan baru.',
      'There is no active draft to cancel. Tap a recommendation below or type a new request.'));
    session.suggestionsManual = false;
    session.suggestions = [];
    return session;
  }

  const affirmative = /^(ya|iya|boleh|oke|yes|ok|lanjut|buatkan)[!.]?$/i.test(text);
  const suggested = session.recommendations.find(r => r.label.toLowerCase() === lower)
    ?? (affirmative ? session.recommendations.find(r => r.actionId.startsWith('ulasan:respond:') || r.actionId.startsWith('katering:quote-new:')) : undefined);
  if (suggested) {
    executeChatAction(session, store, suggested.actionId);
    return session;
  }
  // Salon menunggu hari/jam: hanya balasan hari/jam murni yang dikonsumsi sebagai kelanjutan staf yang sama.
  // Staf lain yang disebut eksplisit menang; dua staf sekaligus ambigu dan ditanyakan dulu.
  const salonActive = salon || (session.activeContext === 'all' && session.lastIntentKind === 'salon');
  if (salonActive && session.waitingForStaffDay && !session.pendingApproval) {
    const staffW = session.waitingForStaffDay;
    const salW = salonDataset();
    const mentionedW = salW ? [...new Set(salW.schedule.map((s) => s.staff))].filter((s) => new RegExp(`\\b${s.toLowerCase()}\\b`).test(lower)) : [];
    if (mentionedW.length > 1) {
      pushAssistant(session, L(session.lang, `Staf mana yang dimaksud? Sebutkan satu nama: ${mentionedW.join(', ')}.`, `Which staff member do you mean? Name one: ${mentionedW.join(', ')}.`));
      chips(session, mentionedW);
      return session;
    }
    const otherStaff = mentionedW.find((s) => s.toLowerCase() !== staffW.toLowerCase());
    if (otherStaff) {
      const clockO = parseClock(text);
      if (clockO && !clockO.valid) { salonInvalidTimeReply(session, otherStaff, parseDay(text), clockO.raw); return session; }
      handleSalonIntent(session, store, text, otherStaff, clockO ? clockO.minutes : null);
      return session;
    }
    const dayW = parseDay(text);
    const clockW = parseClock(text);
    const restW = text.toLowerCase()
      .replace(/\d{1,2}[.:]\d{2}/g, ' ')
      .replace(new RegExp(`\\b${staffW.toLowerCase()}\\b`), ' ')
      .split(/[^a-z]+/).filter(Boolean)
      .filter((w) => !Object.prototype.hasOwnProperty.call(DAY_ALIASES, w) && !['untuk', 'hari', 'jam', 'pukul', 'at', 'on', 'pilih', 'choose', 'dan'].includes(w));
    if (restW.length === 0) {
      if (dayW) {
        if (clockW && !clockW.valid) { salonInvalidTimeReply(session, staffW, dayW, clockW.raw); return session; }
        handleSalonIntent(session, store, `${dayW}${clockW ? ` ${formatTimeMin(clockW.minutes)}` : ''}`, staffW, clockW ? clockW.minutes : null);
        return session;
      }
      if (clockW && session.salonAwaitDay) {
        if (!clockW.valid) { salonInvalidTimeReply(session, staffW, session.salonAwaitDay, clockW.raw); return session; }
        handleSalonIntent(session, store, `${session.salonAwaitDay} ${formatTimeMin(clockW.minutes)}`, staffW, clockW.minutes);
        return session;
      }
    }
  }
  if (salon && !session.pendingApproval && session.salonPending?.options.length) {
    // Kata apa pun sebelum jam tidak boleh diam-diam memilih slot staf lama: staf lain menang, ambigu ditanyakan.
    const salP = salonDataset();
    const mentionedP = salP ? [...new Set(salP.schedule.map((s) => s.staff))].filter((s) => new RegExp(`\\b${s.toLowerCase()}\\b`).test(lower)) : [];
    if (mentionedP.length > 1) {
      pushAssistant(session, L(session.lang, `Staf mana yang dimaksud? Sebutkan satu nama: ${mentionedP.join(', ')}.`, `Which staff member do you mean? Name one: ${mentionedP.join(', ')}.`));
      chips(session, mentionedP);
      return session;
    }
    const otherP = mentionedP.find((s) => s.toLowerCase() !== session.salonPending!.staff.toLowerCase());
    if (otherP) {
      const clockP2 = parseClock(text);
      if (clockP2 && !clockP2.valid) { salonInvalidTimeReply(session, otherP, parseDay(text), clockP2.raw); return session; }
      handleSalonIntent(session, store, text, otherP, clockP2 ? clockP2.minutes : null);
      return session;
    }
    if (/^(?:(?:pilih|choose|jam|pukul|at)\s+)?(?:(?:senin|selasa|rabu|kamis|jumat|sabtu|minggu|monday|tuesday|wednesday|thursday|friday|saturday|sunday)\s+)?\d{1,2}[.:]\d{2}$/i.test(text)) {
    const clockP = parseClock(text);
    if (clockP && !clockP.valid) {
      const opts = session.salonPending.options;
      pushAssistant(session, L(session.lang,
        `“${clockP.raw}” bukan jam yang valid — menitnya harus 00–59. Pilih salah satu slot kosong: ${opts.map((o) => o.label).join(', ')}.`,
        `“${clockP.raw}” is not a valid time — minutes must be 00–59. Choose one of the free slots: ${opts.map((o) => o.label).join(', ')}.`));
      chips(session, opts.map((o) => formatTimeMin(parseTimeMinRaw(o.label))));
      return session;
    }
    const time = clockP?.minutes ?? -1;
    const day = parseDay(text);
    const opt = session.salonPending.options.find(o => (!day || day === session.salonPending?.hari) && parseTimeMinRaw(o.label) === time);
    if (opt) { chooseSalonSlot(session, store, opt.id); return session; }
    pushAssistant(session, L(session.lang, 'Jam itu tidak ada di pilihan. Pilih salah satu jadwal kosong di bawah.', 'That time is unavailable. Choose one of the free slots below.'));
    return session;
    }
  }

  // Tiket kurir dari teks: nomor eksplisit menang atas pesanan terakhir; tanpa nomor hanya bila pesanan terakhir terlambat.
  if (/\btiket\b/i.test(text) && /\b(buat|buatkan|create|siapkan|buka|open)\b/i.test(text)) {
    const explicitId = text.match(/#?\s*(\d{3,6})/)?.[1];
    if (session.activeContext === 'keluhan-toko-online' || session.activeContext === 'all' || explicitId) {
      if (explicitId) prepareTokoTicket(session, explicitId);
      else if (session.tokoLastOrderId && session.tokoLastDelayed) prepareTokoTicket(session, session.tokoLastOrderId);
      else if (session.tokoLastOrderId && session.tokoTickets.some((t) => t.orderId === session.tokoLastOrderId)) {
        focusCase(session, 'keluhan-toko-online');
        session.lastIntentKind = 'toko';
        pushAssistant(session, L(session.lang, `Tiket untuk #${session.tokoLastOrderId} sudah pernah dibuat di sesi ini — tidak dibuat ganda.`, `A ticket for #${session.tokoLastOrderId} was already created in this session — no duplicate was made.`));
      } else if (session.tokoLastOrderId) {
        focusCase(session, 'keluhan-toko-online');
        session.lastIntentKind = 'toko';
        pushAssistant(session, L(session.lang, `Pesanan terakhir #${session.tokoLastOrderId} tidak terlambat, jadi tiket kurir tidak dibuat.`, `The last order #${session.tokoLastOrderId} is not late, so no courier ticket was created.`));
      } else {
        focusCase(session, 'keluhan-toko-online');
        session.lastIntentKind = 'toko';
        session.tokoAwaitingNumber = true;
        pushAssistant(session, L(session.lang, 'Tiket untuk pesanan mana? Sebutkan nomornya, misalnya “buat tiket kurir #842”.', 'Which order should the ticket be for? Name its number, for example “buat tiket kurir #842”.'));
      }
      session.suggestionsManual = false;
      return session;
    }
  }

  // Nomor pesanan telanjang: hanya konteks toko aktif, atau netral 'all' dengan permintaan toko terakhir.
  // Draf/penawaran katering yang tertunda tidak menghalangi toko; konteks kasus lain tidak boleh tertukar toko.
  const bareOrder = text.trim().match(/^#?(\d{3,6})$/);
  const tokoActiveCtx = session.activeContext === 'keluhan-toko-online';
  const tokoNeutralAwait = session.activeContext === 'all' && session.lastIntentKind === 'toko' && (session.tokoAwaitingNumber || session.lateListViewed);
  if (bareOrder && (tokoActiveCtx || tokoNeutralAwait)) {
    doCheckOrder(session, store, bareOrder[1]);
    return session;
  }

  if (handleOrderTurn(session, store, text)) return session;
  if (/\b(terlambat|late)\b/.test(lower) && /cek|lihat|check|view|tampilkan/.test(lower) && !/ulasan|review/.test(lower)) {
    session.offeredActions.set('toko:late-list', 'keluhan-toko-online');
    executeChatAction(session, store, 'toko:late-list');
    return session;
  }

  // Balasan ulasan dari teks: cabang eksplisit menang; tanpa cabang hanya cabang yang sedang dilihat.
  if (/\b(balasan|reply|tanggapan)\b/i.test(text) && /\b(buat|buatkan|draft|draf|siapkan|tulis|create)\b/i.test(text)) {
    const inUlasan = session.activeContext === 'ulasan-kedai-kopi'
      || (session.activeContext === 'all' && (session.lastIntentKind === 'ulasan' || session.ulasanBranch !== null));
    if (inUlasan) {
      const ulaR = ulasanDataset();
      const mentionR = ulaR ? branchStats(ulaR).find((b) => lower.includes(b.name.toLowerCase())) : undefined;
      if (mentionR) {
        prepareUlasanResponse(session, mentionR.name);
      } else {
        const captured = (text.match(/\b(?:untuk|cabang|branch|di)\s+([A-Za-z][A-Za-z -]{0,23})\.?$/i)?.[1]
          ?? text.match(/\b(?:balasan|reply|tanggapan)\s+([A-Za-z][A-Za-z -]{0,23})\.?$/i)?.[1])?.trim().replace(/\s+(?:dong|ya|please)$/i, '').trim();
        const stopword = captured ? /^(ulasan|review|ini|itu|dia|tersebut|cabang ini|balasan|reply|tanggapan|draf|draft|buat|buatkan)$/i.test(captured) : true;
        const explicitBranch = captured && !stopword ? captured : undefined;
        if (explicitBranch) prepareUlasanResponse(session, explicitBranch);
        else if (session.ulasanBranch) prepareUlasanResponse(session, session.ulasanBranch);
        else {
          focusCase(session, 'ulasan-kedai-kopi');
          session.lastIntentKind = 'ulasan';
          const top = ulaR ? branchStats(ulaR)[0] : undefined;
          pushAssistant(session, L(session.lang,
            `Balasan untuk cabang mana? Sebutkan cabangnya${top ? `, misalnya “${top.name}”` : ''}, lalu saya buatkan drafnya.`,
            `A reply for which branch? Name the branch${top ? `, for example “${top.name}”` : ''}, and I will draft it.`));
          if (ulaR) chips(session, branchStats(ulaR).slice(0, 3).map((b) => b.name));
        }
      }
      return session;
    }
  }

  // Ulasan mendahului pencarian katalog generik (“Lihat ulasan …” bukan menu).
  const ula = ulasanDataset();
  const branchMention = ula ? branchStats(ula).find((b) => lower.includes(b.name.toLowerCase())) : undefined;
  const branchReply = ula && session.activeContext === 'ulasan-kedai-kopi' && text.trim().length <= 24
    ? branchStats(ula).find((b) => b.name.toLowerCase() === text.trim().toLowerCase())
    : undefined;
  // Cabang tak dikenal (bareBranchAttempt) sengaja TIDAK di blok eksplisit ini: ditangani paling akhir
  // setelah intent kasus lain dan pengingat persetujuan, agar frasa pendek bukan cabang tidak tertelan.
  const bareBranchAttempt = session.activeContext === 'ulasan-kedai-kopi' && !branchMention
    && /^[\p{L}][\p{L} -]{1,23}$/u.test(text.trim()) && !/\b(ya|tidak|oke|lanjut|semua)\b/i.test(lower);
  if (/ulasan|review|bintang|rating/.test(lower) || branchReply) {
    const specified = text.match(/\b(?:cabang|branch)\s+([\p{L} -]+)$/iu);
    if (specified && !branchMention) doUlasanBranch(session, store, specified[1].trim());
    else if (branchMention) doUlasanBranch(session, store, branchMention.name);
    else if (branchReply) doUlasanBranch(session, store, branchReply.name);
    else doUlasanSummary(session);
    return session;
  }

  // Salon: wajib menyebut staf dari jadwal contoh.
  const sal = salonDataset();
  if (sal) {
    const staffMention = [...new Set(sal.schedule.map((s) => s.staff))].find((s) => new RegExp(`\\b${s.toLowerCase()}\\b`).test(lower));
    const clockS = parseClock(text);
    const salonWords = /jadwal|slot|reservasi|booking|janji|appointment|schedule/.test(lower);
    if (staffMention && (salonWords || clockS || salon)) {
      if (clockS && !clockS.valid) { salonInvalidTimeReply(session, staffMention, parseDay(text), clockS.raw); return session; }
      const handled = handleSalonIntent(session, store, text, staffMention, clockS ? clockS.minutes : null);
      if (handled) return session;
    }
    if (salonWords && !/produksi|katering|menu|penawaran|dapur|pengiriman/.test(lower)) {
      focusCase(session, 'reservasi-salon');
      // Reset jadwal generik di kasus yang sama: approval booking lama tidak boleh tetap berlaku.
      if (session.pendingApproval?.kind === 'salon-booking') {
        session.pendingApproval = null;
        if (session.lastArtifact?.kind === 'salon') session.lastArtifact = null;
      }
      session.salonPending = null;
      session.waitingForStaffDay = null;
      session.salonAwaitDay = null;
      const staff = [...new Set(sal.schedule.map(s => s.staff))];
      pushAssistant(session, L(session.lang, `Jadwal siapa yang ingin Anda cek? Pilih ${staff.join(', ')}.`, `Whose schedule should I check? Choose ${staff.join(', ')}.`));
      chips(session, staff.slice(0, 3));
      return session;
    }
  }

  if (/tagihan|pemasok|supplier|invoice|faktur|cocokkan|surat jalan/.test(lower) || /\bpo\b/.test(lower)) {
    doPengadaan(session, store);
    return session;
  }

  if (/cuti|reimburse|lembur|kasbon|tunjangan|parkir|panduan|penggantian|kwitansi|overtime|parking|annual leave|salary advance/.test(lower) || /\b(sop|hrd|hr)\b/.test(lower)) {
    doSdmQuestion(session, store, text);
    return session;
  }

  if (handleQuoteTurn(session, store, text)) return session;
  if (catering && session.waitingForMenu && !isCreateIntent(text) && !/^(cari|lihat|search)\b/i.test(text)) {
    handleProductTurn(session, store, `Buat menu ${text}`);
    return session;
  }
  if ((catering || isCreateIntent(text)) && handleProductTurn(session, store, text)) return session;

  // Persetujuan lewat teks TIDAK pernah menulis. Arahkan ke tombol resmi.
  // Intent kasus lain yang eksplisit (pesanan, katalog) tetap menang atas pengingat ini;
  // focusCase mempause pending kasus asal sehingga tidak hilang saat pindah kasus.
  const approvalWords = /\b(setuju|approve|confirm|simpan|save|ya simpan|setujui)\b/i.test(text);
  if (/\b(?:pesanan|order|resi|parcel|shipment)\b/i.test(text) && !/menu|katalog|catalog/i.test(text)) {
    focusCase(session, 'keluhan-toko-online');
    session.tokoLastOrderId = null;
    session.tokoLastDelayed = false;
    session.tokoAwaitingNumber = true;
    session.suggestionsManual = false;
    pushAssistant(session, L(session.lang, 'Berapa nomor pesanannya? Anda juga bisa memilih pesanan dari daftar.', 'Which order number? You can also select an order from the list.'));
    return session;
  }
  if (handleCatalogQuery(session, store, text)) return session;
  if (session.pendingApproval) {
    pushAssistant(session, L(session.lang, 'Periksa draf di bawah. Gunakan tombol pada kartu untuk menyetujui atau menolak.', 'Use the buttons on the draft below to approve or reject it.'));
    return session;
  }
  if (catering && approvalWords && session.draftProduct?.status === 'ready') {
    pushAssistant(session, L(session.lang,
      'Catatan: persetujuan lewat teks chat tidak saya hitung sebagai izin simpan. Tekan tombol “Simpan ke katalog” pada kartu draf bila sudah benar — tombol itulah persetujuannya.',
      'Note: approval by chat text does not count as save permission. Press the “Save to catalog” button on the draft card when it is correct — that button is the approval.'));
    session.suggestionsManual = false;
    session.suggestions = [];
    return session;
  }
  if (catering && approvalWords && session.quote?.status === 'ready') {
    pushAssistant(session, L(session.lang,
      'Catatan: persetujuan lewat teks chat tidak saya hitung. Tekan “Setujui penawaran” pada kartu penawaran untuk membuka unduhan drafnya.',
      'Note: approval by chat text does not count. Press “Approve quote” on the quote card to unlock the draft download.'));
    session.suggestionsManual = false;
    session.suggestions = [];
    return session;
  }

  // Fallback cabang ulasan tak dikenal: terakhir, setelah semua intent eksplisit dan pengingat persetujuan.
  if (bareBranchAttempt) { doUlasanBranch(session, store, text.trim()); return session; }

  pushAssistant(session, helpText(session.lang));
  session.suggestionsManual = false;
  session.suggestions = [];
  return session;
}

/** Jam dinding pertama di teks. Jam seperti 10.60 atau 25.00 tidak valid dan tidak dinormalisasi. */
function parseClock(text: string): { minutes: number; raw: string; valid: boolean } | null {
  const m = text.match(/(\d{1,2})[.:](\d{2})/);
  if (!m) return null;
  const h = Number(m[1]);
  const min = Number(m[2]);
  const valid = h >= 0 && h <= 23 && min >= 0 && min <= 59;
  return { minutes: valid ? h * 60 + min : -1, raw: m[0], valid };
}

function parseTimeMinRaw(text: string): number {
  const c = parseClock(text);
  return c && c.valid ? c.minutes : -1;
}

/** Jam tidak valid: staf (dan hari bila disebut) tetap menunggu balasan jam yang benar. */
function salonInvalidTimeReply(session: ChatSession, staff: string, day: string | null, raw: string): void {
  const sal = salonDataset();
  focusCase(session, 'reservasi-salon');
  session.lastIntentKind = 'salon';
  session.waitingForStaffDay = staff;
  session.salonAwaitDay = day;
  const free = sal ? freeSlotsFor(sal, staff, 45, { hari: day ?? undefined, taken: salonTaken(session), limit: 1 })[0] : undefined;
  const example = free ? formatTimeMin(free.startMin) : null;
  pushAssistant(session, L(session.lang,
    `“${raw}” bukan jam yang valid untuk ${staff}${day ? ` hari ${day}` : ''} — menitnya harus 00–59. Balas dengan jam yang benar${example ? `, misalnya “${example}”` : ''}.`,
    `“${raw}” is not a valid time for ${staff}${day ? ` on ${day}` : ''} — minutes must be 00–59. Reply with a valid time${example ? `, for example “${example}”` : ''}.`));
  if (example) chips(session, [example]);
}

function handleSalonIntent(session: ChatSession, store: Store, text: string, staff: string, jamMin: number | null): boolean {
  const sal = salonDataset();
  if (!sal) return false;
  focusCase(session, 'reservasi-salon');
  session.pendingApproval = null;
  session.waitingForStaffDay = null;
  session.salonAwaitDay = null;
  session.suggestionsManual = false;
  const day = parseDay(text);
  if (!day) {
    session.salonPending = null;
    session.waitingForStaffDay = staff;
    const days = [...new Set(sal.schedule.filter((s) => s.staff === staff).map((s) => s.hari))];
    pushAssistant(session, L(session.lang,
      `Jadwal ${staff} hari apa? Sebutkan harinya — misalnya “Cek jadwal ${staff} untuk Sabtu”. Hari yang ada di jadwal contoh: ${days.join(', ')}.`,
      `Which day for ${staff}? Name the day — for example “Cek jadwal ${staff} untuk Sabtu”. Days in the sample schedule: ${days.join(', ')}.`));
    chips(session, days.slice(0, 3).map((d) => d));
    session.lastIntentKind = 'salon';
    return true;
  }
  if (jamMin === null) {
    const req = sal.requests.find((r) => r.staf.toLowerCase() === staff.toLowerCase() && r.hari.toLowerCase() === day.toLowerCase());
    if (req) {
      doSalonCheck(session, store, { staf: req.staf, hari: req.hari, jamMin: req.jamMin, durasiMenit: req.durasiMenit, nama: req.nama, layanan: req.layanan });
      return true;
    }
    const free = freeSlotsFor(sal, staff, 45, { hari: day, taken: salonTaken(session), limit: 3 });
    session.salonPending = { staff, hari: day, jamMin: 0, durasiMenit: 45, nama: 'Pelanggan salon', layanan: 'Layanan salon', options: free.map((s) => ({ id: s.id, label: slotLabel(s) })) };
    session.salonAwaitDay = day;
    session.waitingForStaffDay = staff;
    session.lastIntentKind = 'salon';
    const example = free[0] ? formatTimeMin(free[0].startMin) : null;
    pushAssistant(session, L(session.lang,
      `Pukul berapa untuk ${staff} hari ${day}? Slot kosong terdekat: ${free.map((s) => slotLabel(s)).join(', ') || '(tidak ada)'}.${free.length ? ` Balas dengan jamnya${example ? `, misalnya “${example}”` : ''}.` : ''}`,
      `What time for ${staff} on ${day}? Nearest free slots: ${free.map((s) => slotLabel(s)).join(', ') || '(none)'}.${free.length ? ` Reply with the time${example ? `, for example “${example}”` : ''}.` : ''}`));
    if (free.length) chips(session, free.map((s) => formatTimeMin(s.startMin)));
    return true;
  }
  const req = sal.requests.find((r) => r.staf.toLowerCase() === staff.toLowerCase() && r.hari.toLowerCase() === day.toLowerCase() && r.jamMin === jamMin);
  doSalonCheck(session, store, {
    staf: staff, hari: day, jamMin,
    durasiMenit: req?.durasiMenit ?? 45,
    nama: req?.nama ?? 'Pelanggan salon',
    layanan: req?.layanan ?? 'Layanan salon',
  });
  return true;
}



export interface DraftFieldsInput {
  nama?: unknown;
  harga?: unknown;
  minOrder?: unknown;
  satuan?: unknown;
  kategori?: unknown;
  deskripsi?: unknown;
}

function applyDraftFields(draft: ProductDraft, fields: DraftFieldsInput): { ok: boolean; errors: string[] } {
  const errors: string[] = [];
  if (fields.nama !== undefined) {
    const nama = typeof fields.nama === 'string' ? fields.nama.trim() : '';
    if (nama.length < 3 || nama.length > 80) errors.push('Nama menu wajib 3–80 karakter.');
    else draft.nama = nama;
  }
  if (fields.harga !== undefined) {
    const harga = parseFieldPrice(fields.harga);
    if (harga === null) errors.push('Harga tidak terbaca. Tulis misalnya 37.500 atau 35rb.');
    else draft.harga = harga;
  }
  if (fields.minOrder !== undefined) {
    const n = typeof fields.minOrder === 'number' ? fields.minOrder : parseNumberId(fields.minOrder);
    if (!Number.isInteger(n) || n < 1 || n > 100_000) errors.push('Minimum pesanan wajib bilangan bulat 1–100.000.');
    else draft.minOrder = n;
  }
  if (fields.satuan !== undefined) {
    const s = typeof fields.satuan === 'string' ? fields.satuan.trim().toLowerCase() : '';
    if (UNITS.includes(s)) draft.satuan = s;
    else if (s !== '') errors.push(`Satuan harus salah satu: ${UNITS.join(', ')}.`);
  }
  if (fields.kategori !== undefined) {
    const k = typeof fields.kategori === 'string' ? fields.kategori.trim().slice(0, 40) : '';
    draft.kategori = k || suggestKategori(draft.nama);
  }
  if (fields.deskripsi !== undefined) {
    draft.deskripsi = typeof fields.deskripsi === 'string' ? fields.deskripsi.trim().slice(0, 240) : '';
  }
  return { ok: errors.length === 0, errors };
}

/** Perbarui draf dari kartu form (tanpa menyimpan). Menolak version basi. */
export function reviseDraft(reg: ChatSessions, store: Store, session: ChatSession, draftId: string, version: number, fields: DraftFieldsInput): { ok: boolean; message: string } {
  void reg;
  const draft = session.draftProduct;
  if (!draft || draft.id !== draftId) {
    return { ok: false, message: 'Draf sudah tidak aktif (sudah disimpan atau dibatalkan). Tidak ada yang diubah.' };
  }
  if (draft.version !== version) {
    return { ok: false, message: `Draf sudah berubah di server (versi ${draft.version}). Muat ulang draf terbaru lalu coba lagi.` };
  }
  const applied = applyDraftFields(draft, fields);
  bumpDraft(draft);
  const trace = refreshDraft(session, store);
  if (!applied.ok) {
    const msg = applied.errors.join(' ');
    pushAssistant(session, L(session.lang, `Perubahan draf belum bisa dipakai: ${msg}`, `Draft changes cannot be used yet: ${msg}`), trace);
    return { ok: false, message: msg };
  }
  if (draft.duplicateOf) {
    pushAssistant(session, L(session.lang,
      `Nama “${draft.nama}” tetap bentrok dengan “${draft.duplicateOf.nama}” di katalog sesi. Ganti namanya sebelum simpan.`,
      `Name “${draft.nama}” still conflicts with “${draft.duplicateOf.nama}” in the session catalog. Rename it before saving.`), trace);
    return { ok: false, message: 'Nama bentrok dengan menu yang sudah ada.' };
  }
  if (draft.status === 'ready') {
    pushAssistant(session, L(session.lang,
      `Draf diperbarui dan siap: “${draft.nama}” ${formatRupiah(draft.harga!)} per ${draft.satuan}, minimal ${draft.minOrder} ${draft.satuan}. Tekan “Simpan ke katalog” bila sudah benar.`,
      `Draft updated and ready: “${draft.nama}” ${formatRupiah(draft.harga!)} per ${draft.satuan}, minimum ${draft.minOrder} ${draft.satuan}. Press “Save to catalog” when correct.`), trace);
  } else {
    const missingLabels = draft.missing.map((m) => (m === 'harga' ? (session.lang === 'id' ? 'harga' : 'price') : (session.lang === 'id' ? 'minimum pesanan' : 'minimum order'))).join(', ');
    pushAssistant(session, L(session.lang,
      `Draf “${draft.nama}” diperbarui. Yang masih kurang: ${missingLabels}. Lengkapi lewat kartu ini atau balasan chat.`,
      `Draft “${draft.nama}” updated. Still missing: ${missingLabels}. Complete it on this card or by chat reply.`), trace);
  }
  if (draft.status === 'ready') { session.suggestionsManual = false; session.suggestions = []; }
  else { const dc = draftChips(session, draft); if (dc.length) chips(session, dc); }
  return { ok: true, message: 'Draf diperbarui.' };
}

/** Simpan dari tombol: validasi ulang penuh, terbitkan grant sekali pakai, tulis lewat tool, verifikasi baca-ulang. */
export function saveDraftFromButton(reg: ChatSessions, store: Store, session: ChatSession, draftId: string, version: number, fields: DraftFieldsInput): { ok: boolean; message: string; status: number } {
  const draft = session.draftProduct;
  if (!draft || draft.id !== draftId) {
    pushAssistant(session, L(session.lang,
      'Simpan ditolak: draf ini sudah disimpan atau dibatalkan, jadi tidak ada penulisan kedua.',
      'Save rejected: this draft was already saved or cancelled, so there is no second write.'));
    return { ok: false, message: 'Draf sudah diputuskan.', status: 409 };
  }
  if (draft.version !== version) {
    pushAssistant(session, L(session.lang,
      `Simpan ditolak: kartu ini menampilkan draf versi lama (versi server ${draft.version}). Periksa draf terbaru pada kartu, lalu tekan simpan lagi. Menu belum ditulis.`,
      `Save rejected: this card shows an older draft version (server version ${draft.version}). Review the latest draft on the card, then press save again. The item was not written.`));
    return { ok: false, message: 'Draf basi.', status: 409 };
  }
  const applied = applyDraftFields(draft, fields);
  bumpDraft(draft);
  const trace = refreshDraft(session, store);
  if (!applied.ok || draft.missing.length > 0) {
    const parts = [...applied.errors];
    if (draft.missing.includes('harga')) parts.push(L(session.lang, 'Harga belum terisi.', 'Price is still empty.'));
    if (draft.missing.includes('minOrder')) parts.push(L(session.lang, 'Minimum pesanan belum terisi.', 'Minimum order is still empty.'));
    const msg = parts.join(' ');
    pushAssistant(session, L(session.lang, `Belum bisa disimpan: ${msg} Lengkapi drafnya dulu — tidak ada yang ditulis.`, `Cannot save yet: ${msg} Complete the draft first — nothing was written.`), trace);
    return { ok: false, message: msg, status: 400 };
  }
  if (draft.duplicateOf) {
    const msg = L(session.lang, `Nama “${draft.nama}” sudah ada sebagai “${draft.duplicateOf.nama}”. Menu belum ditulis.`, `Name “${draft.nama}” already exists as “${draft.duplicateOf.nama}”. The item was not written.`);
    pushAssistant(session, msg, trace);
    return { ok: false, message: msg, status: 409 };
  }
  draft.status = 'ready';
  const token = reg.issueGrant(session.id, draft.id, draft.version);
  try {
    const result = simpanMenuTool(reg, store, {
      sessionId: session.id,
      draftId: draft.id,
      version: draft.version,
      approvalToken: token,
      nama: draft.nama,
      harga: draft.harga!,
      minOrder: draft.minOrder!,
      satuan: draft.satuan,
      kategori: draft.kategori,
      deskripsi: draft.deskripsi,
    });
    const item = result.item as SessionCatalogItem;
    const verified = result.verified as Record<string, unknown>;
    const verifyTrace: ChatTraceStep[] = [
      ...trace,
      {
        tool: 'simpan_menu_katalog',
        summary: L(session.lang, `Menyimpan “${item.nama}” ke katalog.`, `Saved “${item.nama}” to the catalog.`),
        detail: result,
      },
      {
        tool: 'cari_katalog',
        summary: L(session.lang, `Verifikasi baca-ulang: “${String(verified.name)}” ditemukan di katalog sesi (${formatRupiah(Number(verified.priceIdr))}, minimal ${String(verified.minQty)} ${String(verified.unit)}). Jumlah menu sekarang ${session.catalog.length}.`, `Read-back verification: “${String(verified.name)}” found in the session catalog (${formatRupiah(Number(verified.priceIdr))}, minimum ${String(verified.minQty)} ${String(verified.unit)}). Item count is now ${session.catalog.length}.`),
        detail: result,
      },
    ];
    pushAssistant(session, L(session.lang,
      `“${item.nama}” sudah masuk katalog. Saya cek lagi: ${formatRupiah(item.harga)} per ${item.satuan}, minimal ${item.minOrder} ${item.satuan}. Sekarang ada ${session.catalog.length} menu. Mau saya buatkan penawaran?`,
      `Saved to this session catalog: “${item.nama}” — ${formatRupiah(item.harga)} per ${item.satuan}, minimum ${item.minOrder} ${item.satuan}${item.kategori ? `, category ${item.kategori}` : ''}. The catalog now has ${session.catalog.length} items. This product exists only in this browser session; other visitors still see the original catalog. Want a quote for this new item?`), verifyTrace);
    session.suggestionsManual = false;
    session.suggestions = [];
    session.quote = null;
    session.pendingQuote = null;
    return { ok: true, message: 'Tersimpan.', status: 200 };
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    pushAssistant(session, L(session.lang, `Simpan gagal dan tidak ada yang ditulis: ${msg}`, `Save failed and nothing was written: ${msg}`), trace);
    return { ok: false, message: msg, status: 409 };
  }
}

export function cancelDraft(session: ChatSession): void {
  if (!session.draftProduct) return;
  const name = session.draftProduct.nama;
  session.draftProduct = null;
  pushAssistant(session, L(session.lang,
    `Draf “${name}” dibatalkan dari kartu draf. Tidak ada yang ditulis — jumlah menu tetap ${session.catalog.length}.`,
    `Draft “${name}” cancelled from the draft card. Nothing was written — the item count stays at ${session.catalog.length}.`));
  session.suggestionsManual = false;
  session.suggestions = [];
}

export function approveQuote(session: ChatSession, quoteId: string): { ok: boolean; message: string; status: number } {
  const q = session.quote;
  if (!q || q.id !== quoteId) {
    return { ok: false, message: 'Penawaran sudah berubah atau dibatalkan. Periksa kartu penawaran terbaru.', status: 409 };
  }
  if (q.status === 'approved') {
    return { ok: false, message: 'Penawaran ini sudah disetujui sebelumnya.', status: 409 };
  }
  if (q.status !== 'ready') {
    pushAssistant(session, L(session.lang,
      'Penawaran ini belum bisa disetujui karena kapasitas atau minimum belum terpenuhi. Perbaiki lewat chat dulu.',
      'This quote cannot be approved yet because capacity or the minimum is not met. Fix it via chat first.'));
    return { ok: false, message: 'Penawaran belum memenuhi syarat.', status: 409 };
  }
  q.status = 'approved';
  pushAssistant(session, L(session.lang,
    `Penawaran ${q.nama} untuk ${q.day} siap dibagikan. Totalnya ${formatRupiah(q.total)}.`,
    `The ${q.nama} quote for ${q.day} is ready to share. Total ${formatRupiah(q.total)}.`));
  q.messageId = session.messages.at(-1)?.id;
  session.suggestionsManual = false;
  session.suggestions = [];
  return { ok: true, message: 'Penawaran disetujui.', status: 200 };
}

/**
 * Revisi jumlah/hari penawaran dari tombol kartu: hitung ulang penuh lewat
 * buildQuote (harga, minimum, slot produksi) tanpa pesan pengguna buatan dan
 * tanpa menyetujui. quoteId basi atau penawaran yang sudah disetujui ditolak.
 */
export function reviseQuote(session: ChatSession, store: Store, quoteId: string, qtyRaw: unknown, dayRaw: unknown): { ok: boolean; message: string; status: number } {
  const q = session.quote;
  if (!q || q.id !== quoteId) {
    return { ok: false, message: 'Penawaran sudah berubah atau dibatalkan. Periksa kartu penawaran terbaru.', status: 409 };
  }
  if (q.status === 'approved') {
    return { ok: false, message: 'Penawaran yang sudah disetujui tidak bisa diubah.', status: 409 };
  }
  const qty = typeof qtyRaw === 'number' ? qtyRaw : Number(qtyRaw);
  if (!Number.isInteger(qty) || qty < 1 || qty > 999_999) {
    return { ok: false, message: 'Jumlah penawaran wajib bilangan bulat positif.', status: 400 };
  }
  const day = typeof dayRaw === 'string' ? dayRaw : '';
  if (!session.production[day]) {
    return { ok: false, message: `Hari “${day}” tidak ada di data produksi.`, status: 400 };
  }
  const item = session.catalog.find((c) => c.id === q.itemId);
  if (!item) {
    return { ok: false, message: 'Menu penawaran ini sudah tidak ada di katalog sesi.', status: 409 };
  }
  const { quote, trace } = buildQuote(session, store, item, qty, day);
  session.quote = quote;
  session.pendingQuote = null;
  pushAssistant(session, quoteAssistantText(session, quote, item), trace);
  quote.messageId = session.messages.at(-1)?.id;
  session.suggestionsManual = false;
  session.suggestions = [];
  return { ok: true, message: 'Penawaran diperbarui.', status: 200 };
}

export function cancelQuote(session: ChatSession): void {
  if (!session.quote || session.quote.status === 'approved') return;
  session.quote = null;
  session.pendingQuote = null;
  pushAssistant(session, L(session.lang,
    'Penawaran dibatalkan dari kartu penawaran. Tidak ada berkas yang dibuat dan tidak ada pesan yang terkirim.',
    'Quote cancelled from the quote card. No file was created and no message was sent.'));
  session.suggestionsManual = false;
  session.suggestions = [];
}

/** Tool MCP tambahan untuk katalog sesi. Write selalu menolak tanpa grant server yang sah. */
export interface ChatMcpToolDef {
  name: string;
  description: string;
  inputShape: Record<string, z.ZodTypeAny>;
  handler: (args: Record<string, unknown>) => unknown;
}

export function buildChatMcpTools(reg: ChatSessions, store: Store): ChatMcpToolDef[] {
  void store;
  return [
    {
      name: 'daftar_katalog_sesi',
      description: 'Membaca katalog katering sesi demo (15 menu pack + produk baru sesi itu bila sessionId diberikan). Read-only.',
      inputShape: { sessionId: z.string().optional().describe('ID sesi chat demo; kosongkan untuk katalog pack awal (15 menu)') },
      handler: (args) => {
        const sessionId = typeof args.sessionId === 'string' && args.sessionId ? args.sessionId : null;
        if (sessionId) {
          const session = reg.get(sessionId);
          if (!session) throw new Error('Sesi tidak ditemukan atau sudah kedaluwarsa.');
          return { sessionId, catalogCount: session.catalog.length, items: session.catalog.map((c) => ({ id: c.id, nama: c.nama, harga: c.harga, minOrder: c.minOrder, satuan: c.satuan, kategori: c.kategori, deskripsi: c.deskripsi, isNew: Boolean(c.isNew) })) };
        }
        const base = baseCatalogFromPack();
        return { sessionId: null, catalogCount: base.length, items: base.map((c) => ({ id: c.id, nama: c.nama, harga: c.harga, minOrder: c.minOrder, satuan: c.satuan, kategori: c.kategori, deskripsi: c.deskripsi, isNew: false })) };
      },
    },
    {
      name: 'periksa_nama_menu',
      description: 'Memeriksa apakah nama menu sudah ada (normalisasi) di katalog sesi/pack. Read-only.',
      inputShape: {
        nama: z.string().describe('Nama menu yang diperiksa'),
        sessionId: z.string().optional().describe('ID sesi chat demo; kosongkan untuk katalog pack awal'),
      },
      handler: (args) => {
        const nama = typeof args.nama === 'string' ? args.nama : '';
        const sessionId = typeof args.sessionId === 'string' && args.sessionId ? args.sessionId : null;
        const catalog = sessionId ? reg.get(sessionId)?.catalog : baseCatalogFromPack();
        if (!catalog) throw new Error('Sesi tidak ditemukan atau sudah kedaluwarsa.');
        const dup = findDuplicate(catalog, nama);
        return { nama, duplicate: dup ? { id: dup.id, nama: dup.nama, harga: dup.harga, minOrder: dup.minOrder, satuan: dup.satuan } : null, catalogCount: catalog.length };
      },
    },
    {
      name: 'simpan_menu_katalog',
      description: 'Menulis menu baru ke katalog sesi demo. Write-tool: wajib approvalToken server yang terikat pada draf+sesi (diterbitkan hanya saat tombol Simpan ditekan). Panggilan langsung tanpa token sah selalu ditolak.',
      inputShape: {
        sessionId: z.string(),
        draftId: z.string(),
        approvalToken: z.string().describe('Token approval satu kali dari server; tanpa ini panggilan ditolak'),
        nama: z.string(),
        harga: z.number(),
        minOrder: z.number(),
        satuan: z.string(),
        kategori: z.string().optional(),
        deskripsi: z.string().optional(),
      },
      handler: (args) => {
        const harga = parseFieldPrice(args.harga);
        const minOrder = typeof args.minOrder === 'number' ? args.minOrder : parseNumberId(args.minOrder);
        if (harga === null) throw new Error('Harga tidak terbaca.');
        if (!Number.isInteger(minOrder) || minOrder < 1) throw new Error('minOrder wajib bilangan bulat positif.');
        const sessionId = String(args.sessionId ?? '');
        const draftId = String(args.draftId ?? '');
        const session = reg.get(sessionId);
        const version = session?.draftProduct && session.draftProduct.id === draftId ? session.draftProduct.version : -1;
        return simpanMenuTool(reg, store, {
          sessionId,
          draftId,
          version,
          approvalToken: String(args.approvalToken ?? ''),
          nama: String(args.nama ?? ''),
          harga,
          minOrder,
          satuan: String(args.satuan ?? 'kotak'),
          kategori: String(args.kategori ?? ''),
          deskripsi: String(args.deskripsi ?? ''),
        });
      },
    },
  ];
}
