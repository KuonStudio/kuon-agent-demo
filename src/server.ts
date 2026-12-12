import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import { randomUUID } from 'node:crypto';
import { pathToFileURL } from 'node:url';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import { buildMcpServer, defaultDatasetsByTool } from './mcp.js';
import { applyDecision, callToolStandalone, createRun, SCENARIO_META, toolNames } from './agent.js';
import { createStore, type Store } from './store.js';
import { ApprovalRequiredError, InvalidStateError, SlotTakenError, type Run } from './types.js';
import {
  assertFileLimits,
  DatasetError,
  looksCsv,
  previewFiles,
  SCENARIO_IDS,
  type ScenarioDataset,
  type UploadFileInput,
} from './datasets.js';
import { buildCsvArtifact, buildReportArtifact, artifactFileName } from './artifacts.js';
import { buildDatasetWithPackFallback, listPackFiles, listPacks, tryLoadPackDataset } from './packs.js';
import {
  approveQuote,
  buildChatArtifact,
  buildQuoteDownload,
  cancelDraft,
  cancelQuote,
  ChatSessions,
  decidePendingApproval,
  executeChatAction,
  processChatTurn,
  reviseDraft,
  reviseQuote,
  saveDraftFromButton,
  setChatContext,
  type DraftFieldsInput,
} from './chat.js';

/**
 * Satu proses server untuk dua wajah:
 * - MCP sungguhan di /mcp (Streamable HTTP transport) — tools/list bisa
 *   dibuktikan dengan MCP client/inspector resmi.
 * - HTTP bridge REST di /api/demo/* untuk frontend landing /demo-agentic.
 *
 * Data: pack contoh lengkap (data/packs/) atau upload pengunjung. Upload
 * hanya di memori per sesi dan hilang saat restart. Efek internal tetap
 * simulasi; berkas hasil unduhan adalah keluaran nyata setelah approval.
 */

export interface DemoServer {
  server: Server;
  store: Store;
  runs: Map<string, Run>;
  chatSessions: ChatSessions;
}

const MAX_JSON_BYTES = 4_000_000;
const MAX_RAW_BYTES = 8_000_000;

function sendJson(res: ServerResponse, status: number, payload: unknown): void {
  const body = JSON.stringify(payload, (key, value) => (key === 'dataset' ? undefined : value));
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
  });
  res.end(body);
}

function sendError(res: ServerResponse, status: number, code: string, message: string): void {
  sendJson(res, status, { error: { code, message } });
}

async function readRawBody(req: IncomingMessage, maxBytes: number): Promise<Buffer> {
  const chunks: Buffer[] = [];
  let total = 0;
  for await (const chunk of req) {
    const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    total += buf.length;
    if (total > maxBytes) throw new Error('Body terlalu besar. Kecilkan ukuran file lalu coba lagi (batas 2 MB per file).');
    chunks.push(buf);
  }
  return Buffer.concat(chunks);
}

async function readJsonBody(req: IncomingMessage): Promise<Record<string, unknown>> {
  const buf = await readRawBody(req, MAX_JSON_BYTES);
  const text = buf.toString('utf8').trim();
  if (!text) return {};
  const parsed: unknown = JSON.parse(text);
  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
    throw new Error('Body JSON harus berupa objek.');
  }
  return parsed as Record<string, unknown>;
}

interface MultipartPart {
  name: string;
  filename?: string;
  contentType?: string;
  data: Buffer;
}

function parseMultipart(buffer: Buffer, boundary: string): MultipartPart[] {
  const marker = Buffer.from(`--${boundary}`);
  const parts: MultipartPart[] = [];
  let start = buffer.indexOf(marker);
  if (start === -1) throw new Error('Format multipart tidak terbaca. Coba unggah lagi file-nya.');
  start += marker.length;
  while (true) {
    // Lewati CRLF setelah boundary.
    if (buffer[start] === 13 && buffer[start + 1] === 10) start += 2;
    else if (buffer[start] === 10) start += 1;
    if (buffer[start] === 45 && buffer[start + 1] === 45) break; // penutup "--"
    const headerEnd = buffer.indexOf(Buffer.from('\r\n\r\n'), start);
    const headerEndLf = buffer.indexOf(Buffer.from('\n\n'), start);
    const sep = headerEnd !== -1 && (headerEndLf === -1 || headerEnd < headerEndLf) ? headerEnd : headerEndLf;
    if (sep === -1) break;
    const headerText = buffer.subarray(start, sep).toString('utf8');
    const bodyStart = sep + (headerEnd !== -1 && (headerEndLf === -1 || headerEnd < headerEndLf) ? 4 : 2);
    const nextMarker = buffer.indexOf(marker, bodyStart);
    if (nextMarker === -1) break;
    let bodyEnd = nextMarker;
    if (buffer[bodyEnd - 1] === 10) bodyEnd -= 1;
    if (buffer[bodyEnd - 1] === 13) bodyEnd -= 1;
    const nameMatch = headerText.match(/name="([^"]+)"/);
    const fileMatch = headerText.match(/filename="([^"]*)"/);
    const typeMatch = headerText.match(/content-type:\s*([^\r\n]+)/i);
    if (nameMatch) {
      parts.push({
        name: nameMatch[1],
        filename: fileMatch?.[1] || undefined,
        contentType: typeMatch?.[1]?.trim(),
        data: Buffer.from(buffer.subarray(bodyStart, bodyEnd)),
      });
    }
    start = nextMarker + marker.length;
  }
  return parts;
}

function sniffPasteName(content: string): string {
  const trimmed = content.replace(/^\uFEFF/, '').trimStart();
  if (/^BEGIN:VCALENDAR/i.test(trimmed)) return 'tempelan.ics';
  if (trimmed.startsWith('{') || trimmed.startsWith('[')) return 'tempelan.json';
  if (looksCsv(trimmed)) return 'tempelan.csv';
  return 'tempelan.txt';
}

function filesFromBody(body: Record<string, unknown>): UploadFileInput[] {
  const files: UploadFileInput[] = [];
  const rawFiles = body.files;
  if (Array.isArray(rawFiles)) {
    for (const entry of rawFiles) {
      if (typeof entry !== 'object' || entry === null) continue;
      const e = entry as Record<string, unknown>;
      files.push({
        name: typeof e.name === 'string' && e.name ? e.name : 'file.csv',
        content: typeof e.content === 'string' ? e.content : '',
      });
    }
  }
  const pasted = typeof body.pastedText === 'string' ? body.pastedText : '';
  if (pasted.trim() !== '') files.push({ name: sniffPasteName(pasted), content: pasted });
  return files;
}

function datasetForUpload(scenarioId: string, files: UploadFileInput[]): ScenarioDataset {
  assertFileLimits(files);
  return buildDatasetWithPackFallback(scenarioId, files);
}

function errStatus(err: unknown): { status: number; code: string; message: string } {
  if (err instanceof DatasetError) return { status: 400, code: err.code, message: err.message };
  if (err instanceof ApprovalRequiredError) return { status: 403, code: err.code, message: err.message };
  if (err instanceof SlotTakenError) return { status: 409, code: err.code, message: err.message };
  if (err instanceof InvalidStateError) return { status: 409, code: err.code, message: err.message };
  return { status: 400, code: 'bad_request', message: err instanceof Error ? err.message : String(err) };
}

export function createDemoServer(store: Store = createStore()): DemoServer {
  const runs = new Map<string, Run>();
  // A workbench booking belongs to its own calendar. The legacy /slots/take
  // call without runId still simulates a shared external conflict.
  const calendars = new WeakMap<Run, Store>();
  const newCalendar = () => ({ ...store, slotHolders: Object.create(store.slotHolders) as Store['slotHolders'] });
  const chatSessions = new ChatSessions();
  const transports: Record<string, StreamableHTTPServerTransport> = {};
  const mcpDefaults = defaultDatasetsByTool((id) => tryLoadPackDataset(id));

  async function handleMcp(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const sessionId = req.headers['mcp-session-id'];
    try {
      if (typeof sessionId === 'string' && transports[sessionId]) {
        await transports[sessionId].handleRequest(req, res);
        return;
      }
      if (sessionId) {
        sendError(res, 404, 'session_not_found', 'Sesi MCP tidak ditemukan. Inisialisasi sesi baru terlebih dahulu.');
        return;
      }
      const transport = new StreamableHTTPServerTransport({
        sessionIdGenerator: () => randomUUID(),
        onsessioninitialized: (id) => { transports[id] = transport; },
      });
      transport.onclose = () => {
        const id = transport.sessionId;
        if (id) delete transports[id];
      };
      const mcpServer = buildMcpServer(store, mcpDefaults, chatSessions);
      await mcpServer.connect(transport);
      await transport.handleRequest(req, res);
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      if (!res.headersSent) sendError(res, 500, 'mcp_error', message);
      else res.end();
    }
  }

  interface RunRequestInput {
    scenarioId: string;
    lang: 'id' | 'en';
    source: 'pack' | 'upload';
    orderId?: string;
    docsVariant?: 'matched';
    files: UploadFileInput[];
  }

  async function readRunRequest(req: IncomingMessage): Promise<RunRequestInput> {
    const contentType = req.headers['content-type'] ?? '';
    if (contentType.includes('multipart/form-data')) {
      const boundary = contentType.match(/boundary=(.+)$/)?.[1]?.replace(/^"|"$/g, '') ?? '';
      if (!boundary) throw new Error('Boundary multipart tidak ditemukan.');
      const buffer = await readRawBody(req, MAX_RAW_BYTES);
      const parts = parseMultipart(buffer, boundary);
      const fields = new Map<string, string>();
      const files: UploadFileInput[] = [];
      for (const part of parts) {
        if (part.filename) {
          files.push({ name: part.filename, content: part.data.toString('utf8') });
        } else {
          fields.set(part.name, part.data.toString('utf8'));
        }
      }
      const pasted = fields.get('pastedText') ?? '';
      if (pasted.trim() !== '') files.push({ name: sniffPasteName(pasted), content: pasted });
      return {
        scenarioId: fields.get('scenarioId') ?? '',
        lang: fields.get('lang') === 'en' ? 'en' : 'id',
        source: fields.get('source') === 'upload' ? 'upload' : 'pack',
        orderId: fields.get('orderId') || undefined,
        docsVariant: fields.get('docsVariant') === 'matched' ? 'matched' : undefined,
        files,
      };
    }
    const body = await readJsonBody(req);
    return {
      scenarioId: typeof body.scenarioId === 'string' ? body.scenarioId : '',
      lang: body.lang === 'en' ? 'en' : 'id',
      source: body.source === 'upload' || (Array.isArray(body.files) && body.files.length > 0) || typeof body.pastedText === 'string' && body.pastedText.trim() !== ''
        ? 'upload'
        : 'pack',
      orderId: typeof body.orderId === 'string' && body.orderId !== '' ? body.orderId : undefined,
      docsVariant: body.docsVariant === 'matched' ? 'matched' : undefined,
      files: filesFromBody(body),
    };
  }

  async function handleApi(req: IncomingMessage, res: ServerResponse, path: string): Promise<void> {
    const method = req.method ?? 'GET';

    if (method === 'GET' && path === '/api/demo/health') {
      sendJson(res, 200, { ok: true, service: 'kuon-agent-demo', tools: toolNames(), packs: [...SCENARIO_IDS] });
      return;
    }

    if (method === 'GET' && path === '/api/demo/scenarios') {
      sendJson(res, 200, { scenarios: SCENARIO_META });
      return;
    }

    if (method === 'GET' && path === '/api/demo/packs') {
      sendJson(res, 200, { packs: listPacks() });
      return;
    }

    if (method === 'POST' && path === '/api/demo/preview') {
      try {
        const input = await readRunRequest(req);
        if (!SCENARIO_IDS.includes(input.scenarioId as (typeof SCENARIO_IDS)[number])) {
          sendError(res, 400, 'bad_request', `Skenario "${input.scenarioId}" tidak dikenal. Pilihan: ${SCENARIO_IDS.join(', ')}.`);
          return;
        }
        if (input.files.length === 0) {
          sendError(res, 400, 'dataset_invalid', 'Belum ada file atau teks yang dipilih. Pilih file CSV/TXT/ICS/JSON atau tempel datanya dulu.');
          return;
        }
        assertFileLimits(input.files);
        // Validasi penuh (dengan pelengkap pack untuk peran yang tidak diunggah).
        datasetForUpload(input.scenarioId, input.files);
        sendJson(res, 200, {
          ok: true,
          source: 'upload',
          scenarioId: input.scenarioId,
          preview: previewFiles(input.files),
        });
      } catch (err) {
        const e = errStatus(err);
        sendError(res, e.status, e.code, e.message);
      }
      return;
    }

    if (method === 'POST' && path === '/api/demo/runs') {
      try {
        const input = await readRunRequest(req);
        let dataset: ScenarioDataset | undefined;
        let effectiveFiles: UploadFileInput[] = [];
        if (input.source === 'upload') {
          if (input.files.length === 0) {
            sendError(res, 400, 'dataset_invalid', 'Sumber "upload" dipilih tapi belum ada file atau teks. Pilih file datanya atau tempel isinya dulu.');
            return;
          }
          dataset = datasetForUpload(input.scenarioId, input.files);
          effectiveFiles = input.files;
        } else {
          effectiveFiles = listPackFiles(input.scenarioId);
        }
        const activeStore = input.scenarioId === 'reservasi-salon' ? newCalendar() : store;
        const run = createRun(activeStore, input.scenarioId, {
          lang: input.lang,
          orderId: input.orderId,
          docsVariant: input.docsVariant,
          dataset,
          source: input.source,
        });
        run.datasetPreview = previewFiles(effectiveFiles.length ? effectiveFiles : listPackFiles(input.scenarioId));
        if (activeStore !== store) calendars.set(run, activeStore);
        runs.set(run.id, run);
        sendJson(res, 201, run);
      } catch (err) {
        const e = errStatus(err);
        sendError(res, e.status, e.code, e.message);
      }
      return;
    }

    // --- Ruang kerja chat utama (/demo-agentic) ---
    // State percakapan + katalog sandbox per sesi, hanya di memori server.
    if (method === 'POST' && path === '/api/demo/chat/sessions') {
      try {
        const body = await readJsonBody(req).catch(() => ({} as Record<string, unknown>));
        const session = chatSessions.create(body.lang === 'en' ? 'en' : 'id');
        sendJson(res, 201, { ok: true, ...chatSessions.view(session) });
      } catch (err) {
        const e = errStatus(err);
        sendError(res, e.status, e.code, e.message);
      }
      return;
    }

    const chatMatch = path.match(/^\/api\/demo\/chat\/sessions\/([^/]+)(\/(messages|draft|quote|reset|quote\/download|action|approval|context|artifact))?$/);
    if (chatMatch) {
      const session = chatSessions.get(chatMatch[1]);
      if (!session) {
        sendError(res, 404, 'chat_session_not_found', 'Sesi demo ini tidak ditemukan atau sudah kedaluwarsa. Buat sesi baru lewat tombol mulai ulang.');
        return;
      }
      const action = chatMatch[2]?.slice(1);
      const view = () => chatSessions.view(session);

      if (method === 'GET' && !action) {
        sendJson(res, 200, { ok: true, ...view() });
        return;
      }

      if (method === 'GET' && action === 'quote/download') {
        if (!session.quote || session.quote.status !== 'approved') {
          sendError(res, 403, 'approval_required', 'Berkas penawaran baru bisa diunduh setelah pemilik menyetujui penawarannya lewat tombol Setujui.');
          return;
        }
        const url = new URL(req.url ?? '/', 'http://localhost');
        const kind = url.searchParams.get('kind') === 'csv' ? 'csv' : 'md';
        const content = buildQuoteDownload(session, kind);
        res.writeHead(200, {
          'Content-Type': kind === 'csv' ? 'text/csv; charset=utf-8' : 'text/markdown; charset=utf-8',
          'Content-Disposition': `attachment; filename="penawaran-dapur-nusantara.${kind}"`,
          'Cache-Control': 'no-store',
        });
        res.end(content);
        return;
      }

      if (method === 'POST' && action === 'messages') {
        try {
          const body = await readJsonBody(req);
          const lang = body.lang === 'en' ? 'en' : body.lang === 'id' ? 'id' : undefined;
          processChatTurn(chatSessions, store, session, body.text, lang);
          sendJson(res, 200, { ok: true, ...view() });
        } catch (err) {
          const e = errStatus(err);
          if (e.status === 400) {
            sendJson(res, 400, { ok: false, message: e.message, ...view() });
          } else {
            sendError(res, e.status, e.code, e.message);
          }
        }
        return;
      }

      if (method === 'POST' && action === 'draft') {
        // Draf menu hanya milik konteks katering; POST basi dari konteks lain ditolak tanpa menulis.
        if (session.activeContext !== 'chat-katering') {
          sendJson(res, 409, { ok: false, message: 'Draf menu hanya bisa diubah dari konteks Katering. Pindah ke Katering dulu.', ...view() });
          return;
        }
        try {
          const body = await readJsonBody(req);
          const draftAction = body.action;
          const draftId = typeof body.draftId === 'string' ? body.draftId : '';
          const version = typeof body.version === 'number' ? body.version : Number(body.version ?? -1);
          const fields = (typeof body.fields === 'object' && body.fields !== null ? body.fields : {}) as DraftFieldsInput;
          if (draftAction === 'cancel') {
            cancelDraft(session);
            sendJson(res, 200, { ok: true, message: 'Draf dibatalkan.', ...view() });
          } else if (draftAction === 'revise') {
            const result = reviseDraft(chatSessions, store, session, draftId, version, fields);
            sendJson(res, 200, { ok: result.ok, message: result.message, ...view() });
          } else if (draftAction === 'save') {
            const result = saveDraftFromButton(chatSessions, store, session, draftId, version, fields);
            sendJson(res, result.status, { ok: result.ok, message: result.message, ...view() });
          } else {
            sendError(res, 400, 'bad_request', 'Field "action" wajib "save", "revise", atau "cancel".');
          }
        } catch (err) {
          const e = errStatus(err);
          sendError(res, e.status, e.code, e.message);
        }
        return;
      }

      if (method === 'POST' && action === 'quote') {
        // Penawaran hanya milik konteks katering; POST basi dari konteks lain ditolak tanpa mengubah apa pun.
        if (session.activeContext !== 'chat-katering') {
          sendJson(res, 409, { ok: false, message: 'Penawaran hanya bisa diubah dari konteks Katering. Pindah ke Katering dulu.', ...view() });
          return;
        }
        try {
          const body = await readJsonBody(req);
          const quoteAction = body.action;
          const quoteId = typeof body.quoteId === 'string' ? body.quoteId : '';
          if (quoteAction === 'approve') {
            const result = approveQuote(session, quoteId);
            sendJson(res, result.status, { ok: result.ok, message: result.message, ...view() });
          } else if (quoteAction === 'revise') {
            const result = reviseQuote(session, store, quoteId, body.qty, body.day);
            sendJson(res, result.status, { ok: result.ok, message: result.message, ...view() });
          } else if (quoteAction === 'cancel') {
            cancelQuote(session);
            sendJson(res, 200, { ok: true, message: 'Penawaran dibatalkan.', ...view() });
          } else {
            sendError(res, 400, 'bad_request', 'Field "action" wajib "approve", "revise", atau "cancel".');
          }
        } catch (err) {
          const e = errStatus(err);
          sendError(res, e.status, e.code, e.message);
        }
        return;
      }

      if (method === 'GET' && action === 'artifact') {
        const url = new URL(req.url ?? '/', 'http://localhost');
        const kind = url.searchParams.get('kind') ?? '';
        if (!['toko', 'toko-reply', 'salon', 'pengadaan', 'ulasan', 'sdm'].includes(kind) || !session.artifacts.includes(kind)) {
          sendError(res, 403, 'approval_required', 'Berkas hasil baru tersedia setelah kartunya disetujui.');
          return;
        }
        res.writeHead(200, {
          'Content-Type': 'text/markdown; charset=utf-8',
          'Content-Disposition': `attachment; filename="kuon-${kind}.md"`,
          'Cache-Control': 'no-store',
        });
        res.end(buildChatArtifact(session, kind));
        return;
      }

      if (method === 'POST' && action === 'action') {
        try {
          const body = await readJsonBody(req);
          const lang = body.lang === 'en' ? 'en' : body.lang === 'id' ? 'id' : undefined;
          if (lang) session.lang = lang;
          const actionId = typeof body.actionId === 'string' ? body.actionId : '';
          const result = executeChatAction(session, store, actionId);
          sendJson(res, result.status, { ok: result.ok, message: result.message, ...view() });
        } catch (err) {
          const e = errStatus(err);
          sendError(res, e.status, e.code, e.message);
        }
        return;
      }

      if (method === 'POST' && action === 'approval') {
        try {
          const body = await readJsonBody(req);
          const decision = body.decision === 'reject' ? 'reject' : body.decision === 'approve' ? 'approve' : null;
          if (!decision) {
            sendJson(res, 400, { ok: false, message: 'Field "decision" wajib "approve" atau "reject".', ...view() });
            return;
          }
          const result = decidePendingApproval(session, typeof body.approvalId === 'string' ? body.approvalId : '', decision);
          sendJson(res, result.status, { ok: result.ok, message: result.message, ...view() });
        } catch (err) {
          const e = errStatus(err);
          sendError(res, e.status, e.code, e.message);
        }
        return;
      }

      if (method === 'POST' && action === 'context') {
        try {
          const body = await readJsonBody(req);
          const lang = body.lang === 'en' ? 'en' : body.lang === 'id' ? 'id' : undefined;
          if (lang) session.lang = lang;
          const ok = setChatContext(session, typeof body.context === 'string' ? body.context : '');
          if (!ok) {
            sendJson(res, 400, { ok: false, message: 'Konteks tidak dikenal.', ...view() });
            return;
          }
          sendJson(res, 200, { ok: true, ...view() });
        } catch (err) {
          const e = errStatus(err);
          sendError(res, e.status, e.code, e.message);
        }
        return;
      }

      if (method === 'POST' && action === 'reset') {
        const body: Record<string, unknown> = await readJsonBody(req).catch(() => ({} as Record<string, unknown>));
        if (body.lang === 'en' || body.lang === 'id') session.lang = body.lang;
        const fresh = chatSessions.reset(session.id);
        sendJson(res, 200, { ok: true, message: 'Sesi ini direset.', ...chatSessions.view(fresh ?? session) });
        return;
      }

      sendError(res, 404, 'not_found', `Rute ${method} ${path} tidak ditemukan.`);
      return;
    }

    const runMatch = path.match(/^\/api\/demo\/runs\/([^/]+)(\/(decision|reset|tools|download))?$/);
    if (runMatch) {
      const run = runs.get(runMatch[1]);
      if (!run) {
        sendError(res, 404, 'run_not_found', `Run "${runMatch[1]}" tidak ditemukan.`);
        return;
      }
      const action = runMatch[3];
      const activeStore = calendars.get(run) ?? store;

      if (method === 'GET' && !action) {
        sendJson(res, 200, run);
        return;
      }

      if (method === 'GET' && action === 'download') {
        const url = new URL(req.url ?? '/', 'http://localhost');
        const kind = url.searchParams.get('kind') === 'csv' ? 'csv' : 'md';
        if (run.state !== 'done') {
          sendError(res, 403, 'approval_required', 'Berkas hasil baru bisa diunduh setelah draf disetujui manusia (run berstatus done). Setujui drafnya dulu di halaman demo.');
          return;
        }
        const content = kind === 'csv' ? buildCsvArtifact(run) : buildReportArtifact(run);
        res.writeHead(200, {
          'Content-Type': kind === 'csv' ? 'text/csv; charset=utf-8' : 'text/markdown; charset=utf-8',
          'Content-Disposition': `attachment; filename="${artifactFileName(run, kind)}"`,
          'Cache-Control': 'no-store',
        });
        res.end(content);
        return;
      }

      if (method === 'POST' && action === 'decision') {
        const body = await readJsonBody(req);
        const decision = body.decision;
        if (decision !== 'approve' && decision !== 'reject') {
          sendError(res, 400, 'bad_request', 'Field "decision" wajib "approve" atau "reject".');
          return;
        }
        try {
          const updated = applyDecision(run, activeStore, {
            decision,
            editedDraft: typeof body.editedDraft === 'string' ? body.editedDraft : undefined,
            chosenSlotId: typeof body.chosenSlotId === 'string' ? body.chosenSlotId : undefined,
          });
          sendJson(res, 200, updated);
        } catch (err) {
          const e = errStatus(err);
          sendError(res, e.status, e.code, e.message);
        }
        return;
      }

      if (method === 'POST' && action === 'reset') {
        const body: Record<string, unknown> = await readJsonBody(req).catch(() => ({} as Record<string, unknown>));
        try {
          const picking = body.rowIndex !== undefined;
          const rowIndex = picking ? Number(body.rowIndex) : run.rowIndex;
          const row = rowIndex !== undefined ? run.findings?.rows[rowIndex] : undefined;
          if (picking && (!Number.isInteger(body.rowIndex) || !row || run.rowIndex === undefined)) {
            sendError(res, 400, 'invalid_row', 'Pilih baris yang tersedia di tabel.');
            return;
          }
          const nextStore = !picking && calendars.has(run) ? newCalendar() : activeStore;
          const fresh = createRun(nextStore, run.scenarioId, {
            lang: body.lang === 'en' || body.lang === 'id' ? body.lang : run.lang,
            rowIndex,
            orderId: row?.order_id ?? (run.draft?.meta?.orderId ? String(run.draft.meta.orderId) : undefined),
            docsVariant: run.draft?.meta?.docSetId === 'matched' ? 'matched' : undefined,
            dataset: run.dataset,
            source: run.source === 'upload' ? 'upload' : run.source === 'pack' ? 'pack' : undefined,
          });
          fresh.datasetPreview = run.datasetPreview;
          if (calendars.has(run)) calendars.set(fresh, nextStore);
          runs.set(fresh.id, fresh);
          sendJson(res, 201, fresh);
        } catch (err) {
          const e = errStatus(err);
          sendError(res, e.status, e.code, e.message);
        }
        return;
      }

      if (method === 'POST' && action === 'tools') {
        const body = await readJsonBody(req);
        const toolName = typeof body.tool === 'string' ? body.tool : '';
        const args = (typeof body.args === 'object' && body.args !== null ? body.args : {}) as Record<string, unknown>;
        try {
          const result = callToolStandalone(activeStore, run, toolName, args);
          sendJson(res, 200, { ok: true, tool: toolName, result });
        } catch (err) {
          const e = errStatus(err);
          sendError(res, e.status, e.code, e.message);
        }
        return;
      }

      sendError(res, 404, 'not_found', `Rute ${method} ${path} tidak ditemukan.`);
      return;
    }

    if (method === 'POST' && path === '/api/demo/slots/take') {
      const body = await readJsonBody(req);
      const slotId = typeof body.slotId === 'string' ? body.slotId : '';
      if (body.runId !== undefined) {
        const run = runs.get(String(body.runId));
        const calendar = run && calendars.get(run);
        const slot = run?.draft?.slotOptions?.find(o => o.id === slotId);
        if (!calendar || !slot || run?.state !== 'awaiting_approval' || calendar.slotHolders[slotId]) {
          sendError(res, 409, 'invalid_slot', 'Slot tidak tersedia. Pilih jadwal lain.');
          return;
        }
        calendar.slotHolders[slotId] = 'Sesi lain (simulasi eksternal)';
        sendJson(res, 200, { ok: true, slotId, label: slot.label, status: 'booked' });
        return;
      }
      const inStore = store.calendar.find((s) => s.id === slotId);
      let label = inStore?.label ?? '';
      if (!inStore) {
        let found: { staff: string; hari: string; startMin: number } | undefined;
        for (const r of runs.values()) {
          if (r.dataset?.kind === 'salon') {
            const s = r.dataset.schedule.find((x) => x.id === slotId);
            if (s) { found = s; break; }
          }
        }
        if (!found) {
          const pack = tryLoadPackDataset('reservasi-salon');
          if (pack?.kind === 'salon') found = pack.schedule.find((x) => x.id === slotId);
        }
        // Dataset pack dipakai bersama antar-run; jangan dimutasi. Status
        // "diambil sesi lain" cukup dicatat di store.slotHolders di bawah,
        // yang dibaca semua tool salon.
        if (!found) {
          sendError(res, 404, 'slot_not_found', `Slot "${slotId}" tidak ditemukan.`);
          return;
        }
        label = `${found.hari} ${String(Math.floor(found.startMin / 60)).padStart(2, '0')}.${String(found.startMin % 60).padStart(2, '0')}`;
      }
      store.slotHolders[slotId] = 'Sesi lain (simulasi eksternal)';
      sendJson(res, 200, { ok: true, slotId, label, holder: store.slotHolders[slotId], status: 'booked' });
      return;
    }

    sendError(res, 404, 'not_found', `Rute ${method} ${path} tidak ditemukan.`);
  }

  const server = createServer((req, res) => {
    res.setHeader('Access-Control-Allow-Origin', '*');
    res.setHeader('Access-Control-Allow-Methods', 'GET, POST, DELETE, OPTIONS');
    res.setHeader(
      'Access-Control-Allow-Headers',
      'Content-Type, MCP-Protocol-Version, mcp-session-id, Last-Event-ID, Accept',
    );

    if (req.method === 'OPTIONS') {
      res.writeHead(204);
      res.end();
      return;
    }

    const path = (req.url ?? '/').split('?')[0];

    void (async () => {
      try {
        if (path === '/mcp' || path.startsWith('/mcp/')) {
          await handleMcp(req, res);
          return;
        }
        if (path.startsWith('/api/demo')) {
          await handleApi(req, res, path);
          return;
        }
        sendError(res, 404, 'not_found', `Rute ${req.method} ${path} tidak ditemukan.`);
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        if (!res.headersSent) sendError(res, 400, 'bad_request', message);
        else res.end();
      }
    })();
  });

  return { server, store, runs, chatSessions };
}

const isMain = process.argv[1] ? import.meta.url === pathToFileURL(process.argv[1]).href : false;
if (isMain) {
  const port = Number(process.env.PORT ?? 8790);
  const { server } = createDemoServer();
  server.listen(port, () => {
    console.log(`[kuon-agent-demo] HTTP bridge  http://localhost:${port}/api/demo/health`);
    console.log(`[kuon-agent-demo] MCP server   http://localhost:${port}/mcp (${toolNames().length} tools)`);
    console.log(`[kuon-agent-demo] Packs        ${SCENARIO_IDS.length} skenario di data/packs/`);
  });
}


