# Sumber Data Pack Demo

Semua pack di folder ini **dibuat oleh generator seeded lokal**
(`scripts/generate-packs.mjs`, seed tetap per pack) untuk demo Kuon Studio
`/demo-agentic`. Tidak ada data yang diunduh dari Kaggle atau sumber eksternal
lain: Kaggle API membutuhkan token auth dan lisensi dataset beragam (banyak
yang NC), jadi jalur Kaggle tidak dipakai dan tidak diklaim dipakai.

Skema tiap pack meniru skema dataset publik yang sudah dipakai halaman kasus
landing (`src/data/caseDemos.ts` di repo landing): orders + komplain chat,
katalog penjualan, kalender reservasi, AP 3-way match (PO/surat jalan/invoice),
ulasan ritel marketplace, dan indeks SOP. Isi barisnya sintetis: nama orang dan
perusahaan, SKU/produk, serta harga IDR adalah karangan generator.

| Pack | File | Asal | Lisensi |
| --- | --- | --- | --- |
| `keluhan-toko-online` | `orders.csv` (40 baris), `komplain.txt` (10 chat) | Generated seeded, seed 20261201. Order kanonis #842 (terlambat, Bandung) dan #843 (terkirim) dipertahankan agar cabang demo lama tetap bisa direproduksi dari data nyata. | Sintetis lokal, tanpa lisensi pihak ketiga |
| `chat-katering` | `katalog.csv` (15 menu), `chat.txt` (4 chat), `slot_produksi.json` (7 hari) | Generated seeded; nilai kanonis Paket A Rp45.000/min 30 dan sisa produksi Jumat 60 kotak dipertahankan. | Sintetis lokal |
| `reservasi-salon` | `jadwal.json` (140 slot seminggu, 3 staf), `requests.csv` (5 permintaan) | Generated seeded; slot Sabtu Rani (09.00/10.00 terisi, 11.00/14.00/16.00 kosong) dipertahankan. | Sintetis lokal |
| `pengadaan-restoran` | `po.json`, `surat_jalan.json`, `invoice.json`, `penerimaan.csv` (2 baris, total 95) | Generated seeded dari varian beras yang sudah ada di store demo (PO-2026-0148, SJ-7781, INV/2026/0891; selisih Rp2.925.000, variansi 2,6%). | Sintetis lokal |
| `ulasan-kedai-kopi` | `ulasan.csv` (60 baris) | Generated seeded, seed 20261205, template teks per tema (antre/tunggu, rasa, harga, layanan, kebersihan). | Sintetis lokal |
| `tanya-sdm` | `panduan.md` (4 bab SOP ringkas), `pertanyaan.txt` (6 pertanyaan) | Generated seeded; teks SOP karangan untuk demo, bukan SOP perusahaan nyata. | Sintetis lokal |

Konsistensi internal dijaga generator: total invoice = qty × harga satuan,
jumlah penerimaan.csv = qty diterima di surat jalan, tanggal terurut, dan
`order_id` pada komplain merujuk ke `orders.csv` (satu pengecualian sengaja:
komplain #999 untuk menunjukkan cabang "tidak ditemukan").

Data unggahan pengunjung tidak masuk ke folder ini: diproses di memori per
sesi server dan hilang saat server restart.
