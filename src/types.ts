import type { Findings } from './checks.js';
import type { PreviewFile, ScenarioDataset } from './datasets.js';

export type Lang = 'id' | 'en';

export type { Findings } from './checks.js';

/** State machine agen: intake → checking → drafting → awaiting_approval → executing → done | escalated (+ failed). */
export type RunState =
  | 'intake'
  | 'checking'
  | 'drafting'
  | 'awaiting_approval'
  | 'executing'
  | 'done'
  | 'escalated'
  | 'failed';

export type Actor = 'agen' | 'manusia' | 'sistem';

export interface TraceStep {
  seq: number;
  ts: string;
  phase: RunState;
  actor: Actor;
  tool?: string;
  args?: unknown;
  /** Ringkasan hasil yang dibaca manusia, dalam bahasa run. */
  summary: string;
  /** Hasil tool lengkap (JSON) untuk panel detail. */
  detail?: unknown;
  status: 'running' | 'done' | 'error';
}

export interface AuditEntry {
  ts: string;
  actor: Actor;
  action: string;
  summary: string;
}

export interface SlotOption {
  id: string;
  label: string;
}

export interface Draft {
  kind: string;
  text: string;
  slotOptions?: SlotOption[];
  chosenSlotId?: string;
  meta?: Record<string, unknown>;
}

export interface Run {
  id: string;
  scenarioId: string;
  lang: Lang;
  state: RunState;
  createdAt: string;
  trace: TraceStep[];
  audit: AuditEntry[];
  draft: Draft | null;
  /** Ringkasan efek simulasi yang benar-benar terjadi (setelah approval). */
  effects: string[];
  observations: Record<string, unknown>;
  decision?: 'approve' | 'reject';
  error?: string;
  /** Dataset aktif run (pack atau upload). Dihapus server dari JSON respons. */
  dataset?: ScenarioDataset;
  source?: 'pack' | 'upload' | 'store';
  /** Hasil cek terhitung dari dataset aktif (metrik + baris bermasalah). */
  findings?: Findings;
  /** Index in findings.rows for the task being reviewed; absent for aggregate reports. */
  rowIndex?: number;
  /** Pratinjau file dataset aktif (≤10 baris per file) untuk panel data. */
  datasetPreview?: PreviewFile[];
}

export interface ScenarioMeta {
  id: string;
  title: Record<Lang, string>;
  team: Record<Lang, string>;
  source: Record<Lang, string>;
  input: Record<Lang, string>;
}

export interface RunOptions {
  lang?: Lang;
  rowIndex?: number;
  /** Variant per skenario untuk membuktikan cabang berbeda (default = skenario utama). */
  orderId?: string;
  docsVariant?: 'mismatch' | 'matched';
  /** Dataset aktif eksplisit (upload pengunjung). Bila kosong, pack default skenario dipakai. */
  dataset?: ScenarioDataset;
  source?: 'pack' | 'upload';
}

export class ApprovalRequiredError extends Error {
  readonly code = 'approval_required';
  constructor(tool: string) {
    super(
      `Approval required: "${tool}" adalah write-tool simulasi dan hanya boleh jalan setelah manusia menyetujui draf (state executing). ` +
        `Kirim POST /api/demo/runs/:id/decision {"decision":"approve"} terlebih dahulu.`,
    );
    this.name = 'ApprovalRequiredError';
  }
}

export class SlotTakenError extends Error {
  readonly code = 'slot_taken';
  constructor(slotLabel: string, holder: string) {
    super(`Slot ${slotLabel} sudah diambil (${holder}). Booking dibatalkan dengan sopan — tidak ada janji tercatat.`);
    this.name = 'SlotTakenError';
  }
}

export class InvalidStateError extends Error {
  readonly code = 'invalid_state';
  constructor(message: string) {
    super(message);
    this.name = 'InvalidStateError';
  }
}
