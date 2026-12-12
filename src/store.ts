/**
 * Data contoh in-memory untuk sandbox demo.
 * Satu store dipakai bersama semua run dalam satu proses server (sesi demo),
 * supaya efek lintas-run seperti "slot diambil sesi lain" bisa didemokan.
 * Tidak ada kredensial eksternal dan tidak ada data sungguhan.
 */

export interface Order {
  orderId: string;
  customer: string;
  item: string;
  status: 'in_transit' | 'delivered' | 'processing';
  delayed: boolean;
  lastScan: { place: string; when: string } | null;
  eta: string | null;
  signedBy?: string;
}

export interface CatalogItem {
  id: string;
  name: string;
  priceIdr: number;
  minQty: number;
  unit: string;
  includes: string[];
}

export interface CalendarSlot {
  id: string;
  staff: string;
  label: string;
  startMin: number;
  durationMin: number;
  /** 'free' | 'booked' | 'blocked' pada seed awal. Booking simulasi mengubahnya via slotHolders. */
  seedStatus: 'free' | 'booked' | 'blocked';
  seedHolder?: string;
}

export interface DocumentSet {
  id: string;
  item: string;
  orderedQty: number;
  receivedQty: number;
  billedQty: number;
  agreedUnitPrice: number;
  billedUnitPrice: number;
  poId: string;
  sjId: string;
  invoiceId: string;
  supplier: string;
}

export interface Ticket {
  ticketId: string;
  title: string;
  detail: string;
  to: string;
  runId: string | null;
}

export interface SentMessage {
  messageId: string;
  channel: string;
  to: string;
  text: string;
  runId: string | null;
}

export interface Booking {
  bookingId: string;
  slotId: string;
  slotLabel: string;
  customer: string;
  service: string;
  runId: string | null;
}

export interface Receipt {
  receiptId: string;
  poId: string;
  receivedQty: number;
  correctAmount: number;
  note: string;
  runId: string | null;
}

export interface Store {
  orders: Record<string, Order>;
  catalog: CatalogItem[];
  /** Kapasitas produksi katering per label hari. */
  production: Record<string, { capacityBoxes: number; bookedBoxes: number }>;
  calendar: CalendarSlot[];
  /** slotId -> siapa yang memegang slot (booking simulasi atau "sesi lain"). */
  slotHolders: Record<string, string>;
  handbook: { id: string; title: string; keywords: string[]; summary: string; formRef: string }[];
  documents: Record<string, DocumentSet>;
  tickets: Ticket[];
  sentMessages: SentMessage[];
  bookings: Booking[];
  receipts: Receipt[];
  counters: { ticket: number; message: number; booking: number; receipt: number; draft: number };
}

export function createStore(): Store {
  return {
    orders: {
      '842': {
        orderId: '842',
        customer: 'Sari Wulandari',
        item: 'Mukena rayon ×1',
        status: 'in_transit',
        delayed: true,
        lastScan: { place: 'Bandung', when: 'dua hari lalu' },
        eta: null,
      },
      '843': {
        orderId: '843',
        customer: 'Budi Santoso',
        item: 'Kemeja linen ×2',
        status: 'delivered',
        delayed: false,
        lastScan: { place: 'Jakarta', when: 'kemarin 10.24' },
        eta: 'kemarin 10.24',
        signedBy: 'Budi Santoso',
      },
      '844': {
        orderId: '844',
        customer: 'Ratna Dewi',
        item: 'Tas selempang ×1',
        status: 'processing',
        delayed: false,
        lastScan: null,
        eta: null,
      },
    },
    catalog: [
      {
        id: 'paket-a',
        name: 'Paket A — Nasi kotak ayam goreng',
        priceIdr: 45000,
        minQty: 30,
        unit: 'kotak',
        includes: ['Nasi putih', 'Ayam goreng', 'Sambal', 'Kerupuk', 'Buah'],
      },
      {
        id: 'paket-b',
        name: 'Paket B — Nasi kotak rendang sapi',
        priceIdr: 65000,
        minQty: 20,
        unit: 'kotak',
        includes: ['Nasi putih', 'Rendang sapi', 'Sayur singkong', 'Sambal', 'Buah'],
      },
    ],
    production: {
      Jumat: { capacityBoxes: 120, bookedBoxes: 60 },
      Sabtu: { capacityBoxes: 120, bookedBoxes: 110 },
    },
    calendar: [
      { id: 'sabtu-0900', staff: 'Rani', label: 'Sabtu 09.00', startMin: 540, durationMin: 60, seedStatus: 'booked', seedHolder: 'Dewi (coloring)' },
      { id: 'sabtu-1000', staff: 'Rani', label: 'Sabtu 10.00', startMin: 600, durationMin: 45, seedStatus: 'booked', seedHolder: 'Pelanggan lain (potong rambut)' },
      { id: 'sabtu-1100', staff: 'Rani', label: 'Sabtu 11.00', startMin: 660, durationMin: 45, seedStatus: 'free' },
      { id: 'sabtu-1230', staff: 'Rani', label: 'Sabtu 12.30', startMin: 750, durationMin: 45, seedStatus: 'blocked', seedHolder: 'Istirahat' },
      { id: 'sabtu-1400', staff: 'Rani', label: 'Sabtu 14.00', startMin: 840, durationMin: 45, seedStatus: 'free' },
      { id: 'sabtu-1600', staff: 'Rani', label: 'Sabtu 16.00', startMin: 960, durationMin: 45, seedStatus: 'free' },
    ],
    slotHolders: {},
    handbook: [
      {
        id: 'bab-4',
        title: 'Bab 4 — Cuti tahunan',
        keywords: ['cuti', 'formulir', 'leave', 'hari kerja'],
        summary:
          'Isi formulir cuti tahunan paling lambat lima hari kerja sebelum tanggal cuti. Tautannya ada di bab ini; atasan tetap menyetujui pengajuan.',
        formRef: 'formulir-cuti-tahunan (tautan contoh di bab 4)',
      },
    ],
    documents: {
      mismatch: {
        id: 'mismatch',
        item: 'Beras premium 25 kg',
        orderedQty: 100,
        receivedQty: 95,
        billedQty: 100,
        agreedUnitPrice: 385000,
        billedUnitPrice: 395000,
        poId: 'PO-2026-0148',
        sjId: 'SJ-7781',
        invoiceId: 'INV/2026/0891',
        supplier: 'PT Sumber Pangan',
      },
      matched: {
        id: 'matched',
        item: 'Beras premium 25 kg',
        orderedQty: 100,
        receivedQty: 100,
        billedQty: 100,
        agreedUnitPrice: 385000,
        billedUnitPrice: 385000,
        poId: 'PO-2026-0152',
        sjId: 'SJ-7790',
        invoiceId: 'INV/2026/0902',
        supplier: 'PT Sumber Pangan',
      },
    },
    tickets: [],
    sentMessages: [],
    bookings: [],
    receipts: [],
    counters: { ticket: 0, message: 0, booking: 0, receipt: 0, draft: 0 },
  };
}

/** Status efektif sebuah slot: holder booking menang atas seed. */
export function slotStatus(store: Store, slot: CalendarSlot): 'free' | 'booked' | 'blocked' {
  if (store.slotHolders[slot.id]) return 'booked';
  return slot.seedStatus;
}

export function slotHolder(store: Store, slot: CalendarSlot): string | null {
  return store.slotHolders[slot.id] ?? slot.seedHolder ?? null;
}

export function formatRupiah(n: number): string {
  return `Rp${n.toLocaleString('id-ID')}`;
}
