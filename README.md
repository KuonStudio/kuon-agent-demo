# Kuon Agent Demo — MCP Sandbox

Demo agen AI yang benar-benar agentic untuk landing Kuon Studio (`/demo-agentic`):

- **MCP server sungguhan** (SDK resmi `@modelcontextprotocol/sdk`) di `POST/GET/DELETE /mcp`
  dengan 17 alat: 14 untuk enam contoh bisnis dan 3 untuk katalog per sesi.
- **Agent loop state machine** eksplisit per run:
  `intake → checking → drafting → awaiting_approval → executing → done | escalated`
  (ditambah `failed` untuk booking yang slotnya diambil sesi lain saat eksekusi).
  Tool berikutnya dipilih berdasarkan hasil observasi tool sebelumnya (branching nyata),
  bukan urutan skrip tetap.
- **HTTP bridge** REST di `/api/demo/*` untuk frontend landing.
- **Data nyata per run**: pack contoh lengkap di `data/packs/<scenario>/`
  (generated seeded, lihat `DATA_SOURCES.md`) atau file upload pengunjung.
  Langkah checking menghitung temuan dari baris data aktif; mengubah satu
  baris CSV mengubah hasil cek (dibuktikan test mutasi).
- Semua efek samping internal adalah **simulasi in-memory**: tidak ada pesan,
  booking, tiket, atau penerimaan sungguhan, dan tidak ada kredensial
  eksternal apa pun. Hasil hilir yang nyata adalah berkas unduhan setelah
  approval (CSV tindak lanjut + laporan .md) dan tautan `wa.me`/`mailto`
  yang ditekan kirim sendiri oleh manusia di aplikasinya.

## Menjalankan

```bash
cd /home/esb/project/kuon-agent-demo
npm install
npm run dev        # tsx watch, port 8790 (override: PORT=8791 npm run dev)
# atau tanpa watch:
npm start
```

Landing lokal mem-proxy `/api/demo` ke port ini lewat konfigurasi Vite
(`kuonstudio-landing/vite.config.ts`, `server.proxy`). Tanpa server ini,
halaman `/demo-agentic` menampilkan pesan "server demo belum menyala".

## Tool MCP (14)

Read-only: `cek_status_order`, `cek_resi`, `cari_katalog`, `hitung_penawaran`,
`cek_slot_produksi`, `cek_kalender`, `cari_slot_kosong`, `cari_panduan`,
`cocokkan_dokumen`, `simpan_draf`.

Write-tool simulasi (gated): `buat_tiket`, `kirim_pesan_simulasi`,
`buat_booking_simulasi`, `catat_penerimaan_simulasi`.

**Gating approval:** write-tool hanya boleh berjalan saat run berstatus
`executing` (manusia sudah menyetujui draf). Panggilan lewat MCP langsung
(tanpa run) dan panggilan HTTP diagnostik sebelum approval sama-sama ditolak
(`approval_required`). Booking juga memeriksa ulang slot sebelum dicatat dan
gagal dengan sopan bila slot sudah diambil sesi lain.

## Bukti MCP (tools/list via client resmi)

Server harus menyala, lalu:

```bash
npm run mcp:check
```

Skrip memakai `Client` + `StreamableHTTPClientTransport` resmi untuk
`tools/list`, memanggil `cek_resi`, dan membuktikan `kirim_pesan_simulasi`
tanpa approval ditolak. Inspector interaktif juga bisa:

```bash
npx @modelcontextprotocol/inspector   # transport: Streamable HTTP, URL: http://localhost:8790/mcp
```

## HTTP bridge

| Metode & rute | Fungsi |
|---|---|
| `GET /api/demo/health` | Status server + daftar nama tool + pack |
| `GET /api/demo/scenarios` | Metadata 6 skenario (ID/EN) |
| `GET /api/demo/packs` | Daftar pack: asal data, file, jumlah baris, kolom, pratinjau 10 baris |
| `POST /api/demo/preview` | Validasi + pratinjau upload (multipart atau JSON `{scenarioId, files?, pastedText?}`) |
| `POST /api/demo/runs` `{scenarioId, lang?, source:"pack"}` | Membuat run dari pack; loop berjalan sampai `awaiting_approval` |
| `POST /api/demo/runs` multipart/JSON `{scenarioId, lang, source:"upload", files?, pastedText?}` | Membuat run dari data pengunjung (CSV/TXT/ICS/JSON, maks 2 MB/file, 5000 baris; alias header ID/EN; XLSX ditolak dengan arahan simpan sebagai CSV) |
| `GET /api/demo/runs/:id` | Trace + state + draf + audit + findings run |
| `POST /api/demo/runs/:id/decision` `{decision, editedDraft?, chosenSlotId?}` | `approve` mengeksekusi write-tool simulasi; `reject` → `escalated` tanpa efek tulis |
| `GET /api/demo/runs/:id/download?kind=csv\|md` | Berkas hasil tindak lanjut; 403 bila draf belum disetujui |
| `POST /api/demo/runs/:id/reset` `{rowIndex?}` | Tanpa indeks, mulai sesi baru. Sertakan indeks baris dari nol untuk memeriksa pesanan, chat, reservasi, atau pertanyaan lain dari data yang sama. |
| `POST /api/demo/runs/:id/tools` `{tool, args}` | Diagnostik: panggil tool atas nama run (gating terlihat sebagai 403) |
| `POST /api/demo/slots/take` `{slotId, runId?}` | Dengan `runId`, simulasi perebutan jadwal hanya berlaku di kalender sesi itu. Tanpa `runId`, simulasi berlaku di kalender bersama. |

Upload hanya diproses di memori dan hilang saat server restart. Bagian
pendukung yang tidak diunggah (slot produksi, jadwal) dilengkapi dari pack;
input utama (komplain, chat, penerimaan) tidak dicampur dari pack bila file
utama pengguna sudah ada.

Contoh:

```bash
curl -s localhost:8790/api/demo/health
curl -s -X POST localhost:8790/api/demo/runs -H 'Content-Type: application/json' \
  -d '{"scenarioId":"pengadaan-restoran","lang":"id"}'
curl -s -X POST localhost:8790/api/demo/runs/<id>/decision -H 'Content-Type: application/json' \
  -d '{"decision":"approve"}'
```

## Enam skenario

Semua angka di bawah dihitung dari pack (atau upload) pada saat run dibuat.

1. **Keluhan toko online** — `cek_status_order` + `cek_resi` atas komplain yang
   dicocokkan ke `orders.csv` (40 order): cabang terlambat (draf + tiket kurir
   setelah ACC) vs terkirim (draf penjelasan tanpa tiket; uji `orderId: "843"`);
   komplain tanpa order ditandai tidak ditemukan.
2. **Chat penjualan katering** — `cari_katalog` + `hitung_penawaran` + `cek_slot_produksi`
   atas `chat.txt`: menu, qty, dan hari dibaca dari teks chat, total dari harga
   katalog, kapasitas dari `slot_produksi.json` → draf penawaran yang bisa diedit.
3. **Reservasi salon** — `cek_kalender` + interval atas `jadwal.json` seminggu →
   `cari_slot_kosong` → tawaran 2 slot → recheck lalu `buat_booking_simulasi`
   (gagal sopan bila slot diambil).
4. **Pengadaan restoran** — `cocokkan_dokumen` atas PO/surat jalan/invoice
   (selisih Rp2.925.000, variansi 2,6% > toleransi 2% pada pack) → draf koreksi →
   penerimaan simulasi + revisi tagihan bila selisih ada.
5. **Ulasan kedai kopi** — tema kata kunci (antre/tunggu, rasa, harga, layanan,
   kebersihan) + rata-rata per cabang dari 60 ulasan → draf laporan prioritas.
6. **Tanya SDM** — kata kunci pertanyaan dicocokkan ke bab `panduan.md`; draf
   wajib menyebut bab sumber, pertanyaan di luar panduan dinyatakan abstain.

## Test dan typecheck

```bash
npm run typecheck   # tsc --noEmit
npm test            # node:test — tools, agent branching, HTTP + pack/upload/download (39 test)
node scripts/generate-packs.mjs   # regenerasi pack seeded (deterministik)
```

## Struktur

- `src/tools.ts` — registry 14 tool (handler dipakai bersama MCP + agent loop)
- `src/agent.ts` — state machine, 6 skenario bercabang, keputusan manusia
- `src/store.ts` — efek simulasi in-memory (tiket, pesan, booking, penerimaan)
- `src/datasets.ts` — parser CSV/JSON/ICS + alias header ID/EN + batas ukuran/baris
- `src/packs.ts` — loader pack `data/packs/` + pelengkap upload
- `src/checks.ts` — fungsi cek deterministik per skenario atas dataset aktif
- `src/artifacts.ts` — berkas hasil CSV/laporan setelah approval
- `src/mcp.ts` — MCP server (SDK resmi); tanpa run membaca pack default skenario
- `src/server.ts` — HTTP bridge REST + transport MCP dalam satu proses

## Ruang kerja chat utama (jalur baru /demo-agentic)

Di atas workbench lama, halaman `/demo-agentic` sekarang membuka langsung ke
ruang kerja chat: kiri percakapan dengan Kuon, kanan katalog sesi
"Dapur Nusantara" (15 menu pack `chat-katering` + produk baru sesi itu).

- `POST /api/demo/chat/sessions` `{lang}` — buat sesi (ID acak, TTL 2 jam,
  hanya di memori server; reset/kedaluwarsa mengembalikan katalog awal).
- `GET /api/demo/chat/sessions/:id` — state sesi (untuk reload halaman).
- `POST /api/demo/chat/sessions/:id/messages` `{text, lang}` — satu giliran
  chat. Server mengurai maksud (buat/edit menu, cek pesanan, penawaran,
  cari katalog), memanggil tool baca yang relevan, dan membalas dari hasil
  aktual. Persetujuan lewat teks tidak pernah menulis apa pun.
- `POST /api/demo/chat/sessions/:id/draft` `{action:"save"|"revise"|"cancel", draftId, version, fields}`
  — `save` hanya dari tombol UI: server memvalidasi ulang, menerbitkan
  approval token satu kali terikat (sesi+draf+versi), menulis lewat tool
  `simpan_menu_katalog`, lalu memverifikasi dengan membaca ulang katalog.
  Draf basi/ganda/duplikat ditolak 409. File pack tidak pernah diubah;
  sesi lain tetap melihat 15 menu.
- `POST /api/demo/chat/sessions/:id/quote` `{action:"approve"|"cancel", quoteId}`
  dan `GET .../quote/download?kind=md|csv` — penawaran dihitung dari harga
  katalog sesi × qty dan sisa kapasitas `slot_produksi.json`; unduhan hanya
  sesudah disetujui tombol, berisi nama produk, total, dan draf WhatsApp.
- `POST /api/demo/chat/sessions/:id/reset` — reset sesi itu saja.

Tool MCP tambahan terekspos lewat SDK resmi: `daftar_katalog_sesi`,
`periksa_nama_menu` (read), dan `simpan_menu_katalog` (write; selalu
ditolak tanpa approval token server yang sah).

Jalur percakapan ini deterministik berbasis aturan di server — UI
menyatakannya terus terang dan tidak mengklaim model Kuon 1 live.
Polish Kuon 1 opt-in pada workbench lama tetap tersedia.
