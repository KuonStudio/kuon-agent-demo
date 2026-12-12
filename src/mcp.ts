import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { TOOLS } from './tools.js';
import type { Store } from './store.js';
import type { ScenarioDataset } from './datasets.js';
import { buildChatMcpTools, type ChatSessions } from './chat.js';

/**
 * MCP server sungguhan (SDK resmi @modelcontextprotocol/sdk).
 * Semua tool registry ter-ekspos 1:1. Panggilan langsung lewat MCP berjalan
 * tanpa run context, sehingga write-tool simulasi selalu ditolak dengan
 * pesan approval-required — approval hanya bisa diberikan lewat keputusan
 * manusia pada run agent loop (POST /api/demo/runs/:id/decision).
 *
 * Read-tool membaca dataset berikut secara berurutan: dataset run bila ada
 * (jalur agent loop), lalu pack default skenario terkait (defaultDatasets
 * dari server), lalu seed store lama.
 */
export function buildMcpServer(store: Store, defaultDatasets?: Map<string, ScenarioDataset>, chatSessions?: ChatSessions): McpServer {
  const server = new McpServer({ name: 'kuon-agent-demo', version: '0.3.0' });

  for (const tool of TOOLS) {
    server.registerTool(
      tool.name,
      { description: tool.description, inputSchema: tool.inputShape },
      async (args) => {
        try {
          const result = tool.handler(
            { store, run: null, dataset: defaultDatasets?.get(tool.name) },
            args as Record<string, unknown>,
          );
          return {
            content: [{ type: 'text' as const, text: JSON.stringify(result, null, 2) }],
          };
        } catch (err) {
          const message = err instanceof Error ? err.message : String(err);
          return {
            isError: true,
            content: [{ type: 'text' as const, text: message }],
          };
        }
      },
    );
  }

  // Tool katalog sesi untuk ruang kerja chat utama. Handler tulisnya
  // menolak tanpa approval token server yang terikat draf+sesi.
  if (chatSessions) {
    for (const tool of buildChatMcpTools(chatSessions, store)) {
      server.registerTool(
        tool.name,
        { description: tool.description, inputSchema: tool.inputShape },
        async (args) => {
          try {
            const result = tool.handler(args as Record<string, unknown>);
            return {
              content: [{ type: 'text' as const, text: JSON.stringify(result, null, 2) }],
            };
          } catch (err) {
            const message = err instanceof Error ? err.message : String(err);
            return {
              isError: true,
              content: [{ type: 'text' as const, text: message }],
            };
          }
        },
      );
    }
  }

  return server;
}

/** Pemetaan tool read → pack default skenario terkait (untuk MCP tanpa run). */
export function defaultDatasetsByTool(
  load: (scenarioId: string) => ScenarioDataset | undefined,
): Map<string, ScenarioDataset> {
  const byScenario: Record<string, string[]> = {
    'keluhan-toko-online': ['cek_status_order', 'cek_resi'],
    'chat-katering': ['cari_katalog', 'hitung_penawaran', 'cek_slot_produksi'],
    'reservasi-salon': ['cek_kalender', 'cari_slot_kosong', 'buat_booking_simulasi'],
    'pengadaan-restoran': ['cocokkan_dokumen'],
    'tanya-sdm': ['cari_panduan'],
  };
  const map = new Map<string, ScenarioDataset>();
  for (const [scenarioId, tools] of Object.entries(byScenario)) {
    const ds = load(scenarioId);
    if (!ds) continue;
    for (const tool of tools) map.set(tool, ds);
  }
  return map;
}
