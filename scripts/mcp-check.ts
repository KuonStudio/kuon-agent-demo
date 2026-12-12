/**
 * Bukti MCP sungguhan: hubungkan MCP Client resmi ke server sandbox,
 * list tools, panggil satu read-tool, dan buktikan write-tool ditolak
 * tanpa approval.
 *
 * Pakai: server harus menyala dulu (npm run dev / npm start, default port 8790),
 * lalu `npm run mcp:check` (PORT boleh di-override).
 */
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';

const port = Number(process.env.PORT ?? 8790);
const url = new URL(`http://localhost:${port}/mcp`);

const client = new Client({ name: 'kuon-demo-check', version: '0.1.0' });
const transport = new StreamableHTTPClientTransport(url);
await client.connect(transport);

const listed = await client.listTools();
const names = listed.tools.map((t) => t.name);
console.log(`[mcp-check] terhubung ke ${url.href}`);
console.log(`[mcp-check] tools/list (${names.length}): ${names.join(', ')}`);

const read = await client.callTool({ name: 'cek_resi', arguments: { orderId: '842' } });
const readText = (read.content as Array<{ type: string; text?: string }>)[0]?.text ?? '';
console.log(`[mcp-check] cek_resi #842 -> ${readText.replace(/\s+/g, ' ')}`);

const write = await client.callTool({
  name: 'kirim_pesan_simulasi',
  arguments: { channel: 'email', to: 'x@contoh.id', text: 'tidak boleh terkirim' },
});
const writeText = (write.content as Array<{ type: string; text?: string }>)[0]?.text ?? '';
console.log(`[mcp-check] kirim_pesan_simulasi tanpa approval -> isError=${write.isError === true}`);
console.log(`[mcp-check] pesan penolakan: ${writeText.replace(/\s+/g, ' ')}`);

await client.close();

const expected = [
  'cek_resi',
  'cek_status_order',
  'cari_katalog',
  'hitung_penawaran',
  'cek_slot_produksi',
  'cek_kalender',
  'cari_slot_kosong',
  'cari_panduan',
  'cocokkan_dokumen',
  'buat_tiket',
  'simpan_draf',
  'kirim_pesan_simulasi',
  'buat_booking_simulasi',
  'catat_penerimaan_simulasi',
];
const missing = expected.filter((name) => !names.includes(name));
if (missing.length > 0) {
  console.error(`[mcp-check] GAGAL: tool hilang: ${missing.join(', ')}`);
  process.exit(1);
}
if (write.isError !== true) {
  console.error('[mcp-check] GAGAL: write-tool tanpa approval seharusnya ditolak.');
  process.exit(1);
}
console.log('[mcp-check] OK: semua tool terdaftar dan gating approval terbukti.');
