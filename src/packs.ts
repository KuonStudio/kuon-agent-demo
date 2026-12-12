import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  assignFileRoles,
  buildDataset,
  DatasetError,
  previewFiles,
  SCENARIO_IDS,
  type PreviewFile,
  type ScenarioDataset,
  type UploadFileInput,
} from './datasets.js';

/** Pack contoh di data/packs/<scenario>/. Dimuat dari disk sekali per proses.
 * KUON_DEMO_PACKS_DIR mengizinkan fixture sementara (uji rekomendasi berubah
 * karena data) tanpa menyentuh pack asli. */
const PACKS_DIR = process.env.KUON_DEMO_PACKS_DIR
  ? process.env.KUON_DEMO_PACKS_DIR
  : join(dirname(fileURLToPath(import.meta.url)), '..', 'data', 'packs');

export interface PackInfo {
  scenarioId: string;
  origin: { id: string; en: string };
  files: PreviewFile[];
  totalRows: number;
}

const ORIGINS: Record<string, { id: string; en: string }> = {
  'keluhan-toko-online': { id: 'Data contoh lengkap · generated seeded (40 order + 10 komplain)', en: 'Complete sample data · seeded generated (40 orders + 10 complaints)' },
  'chat-katering': { id: 'Data contoh lengkap · generated seeded (15 menu + 4 chat)', en: 'Complete sample data · seeded generated (15 menu items + 4 chats)' },
  'reservasi-salon': { id: 'Data contoh lengkap · generated seeded (jadwal seminggu + 5 permintaan)', en: 'Complete sample data · seeded generated (week schedule + 5 requests)' },
  'pengadaan-restoran': { id: 'Data contoh lengkap · generated seeded (PO + surat jalan + invoice beras)', en: 'Complete sample data · seeded generated (rice PO + delivery note + invoice)' },
  'ulasan-kedai-kopi': { id: 'Data contoh lengkap · generated seeded (60 ulasan)', en: 'Complete sample data · seeded generated (60 reviews)' },
  'tanya-sdm': { id: 'Data contoh lengkap · generated seeded (panduan 4 bab + 6 pertanyaan)', en: 'Complete sample data · seeded generated (4-chapter guide + 6 questions)' },
};

export function listPackFiles(scenarioId: string): UploadFileInput[] {
  const dir = join(PACKS_DIR, scenarioId);
  if (!existsSync(dir) || !statSync(dir).isDirectory()) return [];
  return readdirSync(dir)
    .filter((n) => /\.(csv|txt|md|json|ics)$/i.test(n))
    .sort()
    .map((n) => ({ name: n, content: readFileSync(join(dir, n), 'utf8') }));
}

const datasetCache = new Map<string, ScenarioDataset>();

export function loadPackDataset(scenarioId: string): ScenarioDataset {
  const cached = datasetCache.get(scenarioId);
  if (cached) return cached;
  const files = listPackFiles(scenarioId);
  if (files.length === 0) throw new Error(`Pack untuk skenario "${scenarioId}" tidak ditemukan di ${PACKS_DIR}.`);
  const ds = buildDataset(scenarioId, files);
  datasetCache.set(scenarioId, ds);
  return ds;
}

export function tryLoadPackDataset(scenarioId: string): ScenarioDataset | undefined {
  try {
    return loadPackDataset(scenarioId);
  } catch {
    return undefined;
  }
}

/**
 * Dataset upload pengunjung: peran pendukung yang tidak diunggah dilengkapi
 * dari pack contoh (catalog → slot produksi, requests → jadwal, dan
 * sebaliknya). Peran input utama (komplain, chat, penerimaan) TIDAK
 * dilengkapi dari pack bila file utama pengguna sudah ada, supaya temuan
 * murni berasal dari data pengguna. Peran yang diunggah selalu menang.
 */
const NO_FILL_WHEN_PRIMARY_PRESENT: Record<string, { primary: string; skip: string[] }> = {
  'keluhan-toko-online': { primary: 'orders', skip: ['complaints'] },
  'chat-katering': { primary: 'catalog', skip: ['chats'] },
  'pengadaan-restoran': { primary: 'po', skip: ['receipts'] },
};

export function buildDatasetWithPackFallback(scenarioId: string, userFiles: UploadFileInput[]): ScenarioDataset {
  const userRoles = assignFileRoles(scenarioId, userFiles);
  if (!userRoles.size) {
    throw new DatasetError(scenarioId === 'reservasi-salon'
      ? 'Gunakan CSV dengan kolom nama, staf, hari, jam_mulai, atau unggah jadwal JSON/ICS.'
      : 'Format data tidak sesuai. Periksa contoh file untuk kasus ini.');
  }
  const noFill = NO_FILL_WHEN_PRIMARY_PRESENT[scenarioId];
  const skipRoles = noFill && userRoles.has(noFill.primary) ? new Set(noFill.skip) : new Set<string>();
  const packFiles = listPackFiles(scenarioId).filter((pf) => {
    const role = [...assignFileRoles(scenarioId, [pf]).keys()][0];
    return role !== undefined && !userRoles.has(role) && !skipRoles.has(role);
  });
  return buildDataset(scenarioId, [...userFiles, ...packFiles]);
}

export function listPacks(): PackInfo[] {
  return SCENARIO_IDS.map((scenarioId) => {
    const files = listPackFiles(scenarioId);
    const previews = previewFiles(files);
    return {
      scenarioId,
      origin: ORIGINS[scenarioId] ?? { id: 'Data contoh lengkap', en: 'Complete sample data' },
      files: previews,
      totalRows: previews.reduce((sum, f) => sum + f.totalRows, 0),
    };
  });
}
