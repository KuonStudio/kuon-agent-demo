// Generator seeded pack data demo (deterministik, tanpa data nyata).
// Menjalankan ulang skrip ini menghasilkan file yang sama persis.
// Pakai: node scripts/generate-packs.mjs
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const PACKS = join(ROOT, 'data', 'packs');

function mulberry32(seed) {
  let a = seed >>> 0;
  return () => {
    a |= 0; a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
const pick = (rnd, arr) => arr[Math.floor(rnd() * arr.length)];
const iso = (d) => d.toISOString().slice(0, 10);
const addDays = (base, n) => { const d = new Date(base); d.setUTCDate(d.getUTCDate() + n); return d; };
const csvCell = (v) => (/[",\n]/.test(String(v)) ? `"${String(v).replaceAll('"', '""')}"` : String(v));
const toCsv = (headers, rows) => [headers.join(','), ...rows.map((r) => headers.map((h) => csvCell(r[h])).join(','))].join('\n') + '\n';
function writePack(scenario, name, content) {
  const dir = join(PACKS, scenario);
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, name), content, 'utf8');
}

/* ---------------- 1. keluhan-toko-online: orders.csv + komplain.txt ---------------- */
function genKeluhan() {
  const rnd = mulberry32(20261201);
  const barang = ['Mukena rayon', 'Kemeja linen', 'Tas selempang', 'Sepatu sneakers', 'Hijab voal premium', 'Jam tangan analog', 'Sandal kulit', 'Dompet lipat', 'Kaos katun combed', 'Celana chino', 'Topi baseball', 'Tumbler stainless 750ml'];
  const pelanggan = ['Sari Wulandari', 'Budi Santoso', 'Ratna Dewi', 'Andi Pratama', 'Dewi Lestari', 'Rudi Hartono', 'Fitri Rahmawati', 'Agus Salim', 'Maya Putri', 'Eko Nugroho', 'Lina Marlina', 'Dedi Supriadi', 'Sri Wahyuni', 'Yudi Permana', 'Nina Kartika', 'Hendra Gunawan', 'Rina Amelia', 'Bagus Firmansyah', 'Tuti Alawiyah', 'Ilham Ramadhan'];
  const kurir = ['JNE', 'SiCepat', 'J&T', 'AnterAja'];
  const kota = ['Bandung', 'Jakarta', 'Surabaya', 'Semarang', 'Depok', 'Bekasi', 'Tangerang', 'Yogyakarta'];
  const rows = [];
  // Baris kanonis agar demo lama (#842 delay, #843 delivered) tetap hidup di data nyata.
  rows.push({ order_id: '842', pelanggan: 'Sari Wulandari', barang: 'Mukena rayon ×1', tgl_order: '2026-12-07', tgl_janji_kirim: '2026-12-10', status_terakhir: 'dalam perjalanan', tgl_status: '2026-12-09', kurir: 'JNE', kota: 'Bandung' });
  rows.push({ order_id: '843', pelanggan: 'Budi Santoso', barang: 'Kemeja linen ×2', tgl_order: '2026-12-08', tgl_janji_kirim: '2026-12-11', status_terakhir: 'terkirim', tgl_status: '2026-12-11', kurir: 'SiCepat', kota: 'Jakarta' });
  rows.push({ order_id: '844', pelanggan: 'Ratna Dewi', barang: 'Tas selempang ×1', tgl_order: '2026-12-11', tgl_janji_kirim: '2026-12-14', status_terakhir: 'diproses', tgl_status: '2026-12-11', kurir: 'J&T', kota: 'Surabaya' });
  for (let i = rows.length; i < 40; i++) {
    const tglOrder = addDays(new Date('2026-11-24T00:00:00Z'), Math.floor(rnd() * 15)); // 24 Nov - 8 Des
    const janji = addDays(tglOrder, 2 + Math.floor(rnd() * 3));
    const roll = rnd();
    const status = roll < 0.42 ? 'terkirim' : roll < 0.78 ? 'dalam perjalanan' : roll < 0.92 ? 'diproses' : 'retur';
    const tglStatus = status === 'terkirim' ? addDays(janji, rnd() < 0.8 ? -1 : 0) : addDays(tglOrder, Math.floor(rnd() * 5));
    const capped = iso(tglStatus) > '2026-12-12' ? '2026-12-12' : iso(tglStatus);
    rows.push({
      order_id: String(842 + i), pelanggan: pick(rnd, pelanggan), barang: `${pick(rnd, barang)} ×${1 + Math.floor(rnd() * 3)}`,
      tgl_order: iso(tglOrder), tgl_janji_kirim: iso(janji), status_terakhir: status, tgl_status: capped,
      kurir: pick(rnd, kurir), kota: pick(rnd, kota),
    });
  }
  rows.sort((a, b) => a.tgl_order.localeCompare(b.tgl_order) || Number(a.order_id) - Number(b.order_id));
  // Pastikan #842 tetap baris kanonis selambatnya janji & #843 terkirim tepat waktu.
  const late = rows.filter((r) => !/terkirim|diterima/.test(r.status_terakhir) && '2026-12-12' > r.tgl_janji_kirim);
  const komplain = [
    'Halo kak, pesanan #842 seharusnya tiba 10 Des, sampai sekarang belum ada kabar. Paket saya di mana? - Sari',
    'Paket #845 janji kirimnya kemarin tapi status masih jalan di tempat, tolong cek - Dewi',
    'Order 843 sudah diterima, terima kasih ya. - Budi',
    'kak pesanan #850 belum sampai juga, sudah lewat janji kirimnya - Maya',
    'Mau tanya pesanan #855, kata kurir masih di hub kota. Kapan tiba? - Rina',
    'Pesanan #999 tidak saya temukan nomornya, barangnya sepatu. Mohon dibantu cek. - Pelanggan baru',
    '#860 belum dikirim? statusnya diproses terus dari kemarin - Eko',
    'Sudah 2 hari paket #866 tidak bergerak, janji kirimnya sudah lewat - Fitri',
    'Terima kasih, pesanan #870 sudah sampai dengan baik. - Nina',
    'Tolong cek #875 ya, takut nyasar alamatnya ke kota lain - Andi',
  ].join('\n') + '\n';
  writePack('keluhan-toko-online', 'orders.csv', toCsv(['order_id', 'pelanggan', 'barang', 'tgl_order', 'tgl_janji_kirim', 'status_terakhir', 'tgl_status', 'kurir', 'kota'], rows));
  writePack('keluhan-toko-online', 'komplain.txt', komplain);
  console.log(`keluhan-toko-online: orders=${rows.length} terlambat=${late.length} komplain=${komplain.trim().split('\n').length}`);
}

/* ---------------- 2. chat-katering: katalog.csv + chat.txt + slot_produksi.json ---------------- */
function genKatering() {
  const katalog = [
    ['Paket A — Nasi kotak ayam goreng', 45000, 30, 'kotak'],
    ['Paket B — Nasi kotak rendang sapi', 65000, 20, 'kotak'],
    ['Paket C — Nasi kotak ikan bakar', 55000, 25, 'kotak'],
    ['Nasi kotak hemat ayam suwir', 35000, 50, 'kotak'],
    ['Snack box isi 4 kue', 28000, 30, 'box'],
    ['Snack box premium isi 6', 42000, 25, 'box'],
    ['Prasmanan per orang (buffet)', 75000, 100, 'pax'],
    ['Tumpeng mini nasi kuning', 38000, 20, 'paket'],
    ['Paket nasi liwet per porsi', 48000, 30, 'porsi'],
    ['Paket bento anak ayam katsu', 40000, 20, 'paket'],
    ['Paket hemat rendang mini', 52000, 30, 'kotak'],
    ['Paket ayam geprek box', 32000, 40, 'box'],
    ['Paket bubur ayam cup besar', 22000, 50, 'cup'],
    ['Paket salad buah cup', 25000, 30, 'cup'],
    ['Paket kopi dan roti meeting', 30000, 20, 'paket'],
  ].map(([nama, harga, min_order, satuan]) => ({ nama, harga, min_order, satuan }));
  const chat = [
    'Halo, berapa harga 40 nasi kotak untuk Jumat? Rencana untuk rapat kantor. - Bu Ratna',
    'Siang, mau pesan 100 snack box untuk hari Sabtu. Bisa pesan sekarang? - Pak Dedi',
    'Kak, untuk Minggu butuh 15 tumpeng mini. Harganya berapa? - Mbak Sinta',
    'Kami butuh 200 prasmanan per orang untuk Jumat depan, bisa disiapkan? - HRD PT Nusantara',
  ].join('\n') + '\n';
  const produksi = {
    Senin: { kapasitas: 100, terisi: 40 }, Selasa: { kapasitas: 100, terisi: 55 },
    Rabu: { kapasitas: 120, terisi: 70 }, Kamis: { kapasitas: 120, terisi: 65 },
    Jumat: { kapasitas: 120, terisi: 60 }, Sabtu: { kapasitas: 120, terisi: 110 },
    Minggu: { kapasitas: 100, terisi: 30 },
  };
  writePack('chat-katering', 'katalog.csv', toCsv(['nama', 'harga', 'min_order', 'satuan'], katalog));
  writePack('chat-katering', 'chat.txt', chat);
  writePack('chat-katering', 'slot_produksi.json', JSON.stringify(produksi, null, 2) + '\n');
  console.log(`chat-katering: katalog=${katalog.length} chat=${chat.trim().split('\n').length}`);
}

/* ---------------- 3. reservasi-salon: jadwal.json + requests.csv ---------------- */
const HARI_ID = ['Minggu', 'Senin', 'Selasa', 'Rabu', 'Kamis', 'Jumat', 'Sabtu'];
function genSalon() {
  const rnd = mulberry32(20261203);
  const staf = ['Rani', 'Dewi', 'Sinta'];
  const layanan = ['Potong rambut', 'Coloring', 'Creambath', 'Manicure', 'Hair spa', 'Blow dry'];
  const slots = [];
  const push = (id, staff, hari, tanggal, mulai, durasi, status, keterangan) =>
    slots.push({ id, staff, hari, tanggal, mulai, durasi_menit: durasi, status, keterangan });
  // Sabtu kanonis (14 Des 2026? -- 12 Des 2026 jatuh Sabtu; pakai pekan 7-13 Des 2026, Sabtu=12 Des).
  push('sabtu-0900', 'Rani', 'Sabtu', '2026-12-12', '09:00', 60, 'terisi', 'Dewi (coloring)');
  push('sabtu-1000', 'Rani', 'Sabtu', '2026-12-12', '10:00', 45, 'terisi', 'Pelanggan lain (potong rambut)');
  push('sabtu-1100', 'Rani', 'Sabtu', '2026-12-12', '11:00', 45, 'kosong', '');
  push('sabtu-1230', 'Rani', 'Sabtu', '2026-12-12', '12:30', 60, 'istirahat', 'Istirahat');
  push('sabtu-1400', 'Rani', 'Sabtu', '2026-12-12', '14:00', 45, 'kosong', '');
  push('sabtu-1600', 'Rani', 'Sabtu', '2026-12-12', '16:00', 45, 'kosong', '');
  for (let offset = 0; offset < 7; offset++) {
    const date = addDays(new Date('2026-12-07T00:00:00Z'), offset); // Senin 7 Des .. Minggu 13 Des
    const hari = HARI_ID[date.getUTCDay()];
    if (hari === 'Sabtu') continue; // Rani Sabtu sudah kanonis; staf lain ditambah di bawah
    for (const staff of staf) {
      for (const mulai of ['09:00', '10:00', '11:00', '13:00', '14:00', '15:30', '17:00']) {
        const roll = rnd();
        const status = roll < 0.45 ? 'terisi' : roll < 0.85 ? 'kosong' : 'istirahat';
        push(`${staff.toLowerCase()}-${hari.toLowerCase()}-${mulai.replace(':', '')}`, staff, hari, iso(date), mulai,
          pick(rnd, [30, 45, 45, 60]), status, status === 'terisi' ? pick(rnd, layanan) : status === 'istirahat' ? 'Istirahat' : '');
      }
    }
  }
  for (const staff of ['Dewi', 'Sinta']) {
    for (const mulai of ['09:00', '11:00', '14:00', '16:00']) {
      const roll = rnd();
      push(`${staff.toLowerCase()}-sabtu-${mulai.replace(':', '')}`, staff, 'Sabtu', '2026-12-12', mulai,
        pick(rnd, [45, 60]), roll < 0.5 ? 'terisi' : 'kosong', roll < 0.5 ? pick(rnd, layanan) : '');
    }
  }
  const requests = [
    { nama: 'Maya Kusuma', staf: 'Rani', hari: 'Sabtu', tanggal: '2026-12-12', jam_mulai: '10:00', durasi_menit: 45, layanan: 'Potong rambut' },
    { nama: 'Tania Wijaya', staf: 'Dewi', hari: 'Minggu', tanggal: '2026-12-13', jam_mulai: '09:00', durasi_menit: 60, layanan: 'Coloring' },
    { nama: 'Roro Amelia', staf: 'Rani', hari: 'Sabtu', tanggal: '2026-12-12', jam_mulai: '14:00', durasi_menit: 45, layanan: 'Creambath' },
    { nama: 'Nadia Safitri', staf: 'Sinta', hari: 'Jumat', tanggal: '2026-12-11', jam_mulai: '11:00', durasi_menit: 30, layanan: 'Manicure' },
    { nama: 'Putri Ayu', staf: 'Rani', hari: 'Senin', tanggal: '2026-12-07', jam_mulai: '10:00', durasi_menit: 45, layanan: 'Potong rambut' },
  ];
  writePack('reservasi-salon', 'jadwal.json', JSON.stringify(slots, null, 2) + '\n');
  writePack('reservasi-salon', 'requests.csv', toCsv(['nama', 'staf', 'hari', 'tanggal', 'jam_mulai', 'durasi_menit', 'layanan'], requests));
  console.log(`reservasi-salon: jadwal=${slots.length} requests=${requests.length}`);
}

/* ---------------- 4. pengadaan-restoran: po.json + surat_jalan.json + invoice.json + penerimaan.csv ---------------- */
function genPengadaan() {
  const po = { id: 'PO-2026-0148', supplier: 'PT Sumber Pangan', item: 'Beras premium 25 kg', qty: 100, harga_satuan: 385000, tanggal: '2026-12-08' };
  const sj = { id: 'SJ-7781', po_id: po.id, item: po.item, qty_diterima: 95, tanggal: '2026-12-12', penerima: 'Gudang — R. Prasetyo' };
  const invoice = { id: 'INV/2026/0891', po_id: po.id, supplier: po.supplier, item: po.item, qty: 100, harga_satuan: 395000, total: 39500000, tanggal: '2026-12-12' };
  const penerimaan = [
    { tanggal: '2026-12-12', item: po.item, qty_diterima: 60, penerima: 'R. Prasetyo', catatan: 'Truk 1, segel utuh' },
    { tanggal: '2026-12-12', item: po.item, qty_diterima: 35, penerima: 'R. Prasetyo', catatan: 'Truk 2, 5 sak kurang dari SJ' },
  ];
  writePack('pengadaan-restoran', 'po.json', JSON.stringify(po, null, 2) + '\n');
  writePack('pengadaan-restoran', 'surat_jalan.json', JSON.stringify(sj, null, 2) + '\n');
  writePack('pengadaan-restoran', 'invoice.json', JSON.stringify(invoice, null, 2) + '\n');
  writePack('pengadaan-restoran', 'penerimaan.csv', toCsv(['tanggal', 'item', 'qty_diterima', 'penerima', 'catatan'], penerimaan));
  console.log('pengadaan-restoran: po=1 surat_jalan=1 invoice=1 penerimaan=2 (total 95)');
}

/* ---------------- 5. ulasan-kedai-kopi: ulasan.csv ---------------- */
function genUlasan() {
  const rnd = mulberry32(20261205);
  const platform = ['Google', 'GoFood', 'GrabFood', 'Traveloka Eats'];
  const cabang = ['Tebet', 'Sudirman', 'Depok', 'Bekasi'];
  const tunggu = ['antre lama banget jam makan siang, kasir cuma satu', 'nunggu pesanannya lamaaa, 25 menit baru jadi', 'antriannya panjang, tempat duduk penuh semua', 'lama banget pelayanannya pas jam sibuk', 'ngantri di kasir lama, padahal cuma beli satu kopi'];
  const rasa = ['rasanya hambar, kopinya tipis banget', 'ayamnya dingin pas sampai, sambelnya beda rasa', 'enak sih rasanya, lumayan mantap sambalnya', 'kuahnya asin banget kali ini', 'rotinya agak keras, rasanya biasa aja'];
  const harga = ['harganya mahal untuk porsi segini', 'murah dan worth it, langganan tiap minggu', 'harga kopi naik, tapi masih oke kantong mahasiswa', 'agak mahal ya, parkirnya juga berbayar'];
  const layanan = ['kasirnya ramah dan cepat tanggap', 'baristanya jutek, ditanya menu jawabnya ketus', 'pelayanannya ramah, tempatnya enak buat nongkrong', 'stafnya kurang sigap, meja kotor lama dibersihkan'];
  const bersih = ['tempatnya bersih, toilet juga wangi', 'mejanya lengket, kayaknya kurang dibersihkan', 'ruangannya bersih dan sejuk', 'sampah menumpuk di pojok, jorok banget'];
  const netral = ['tempatnya lumayan buat kerja, wifi kencang', 'parkir luas, akses masuk gampang', 'musiknya enak, cocok buat santai'];
  const pools = [
    { rows: tunggu, rating: [1, 2, 2, 3] }, { rows: rasa, rating: [2, 3, 4, 5] },
    { rows: harga, rating: [2, 3, 4, 5] }, { rows: layanan, rating: [1, 2, 4, 5] },
    { rows: bersih, rating: [1, 2, 4, 5] }, { rows: netral, rating: [4, 5] },
  ];
  const rows = [];
  for (let i = 0; i < 60; i++) {
    // Tebet sengaja lebih banyak keluhan tunggu (pola cabang), sisanya tersebar seeded.
    const pool = i < 18 ? pools[0] : pick(rnd, pools);
    const cabangRow = i < 18 && rnd() < 0.75 ? 'Tebet' : pick(rnd, cabang);
    const tgl = addDays(new Date('2026-11-23T00:00:00Z'), Math.floor(rnd() * 19)); // 23 Nov - 11 Des
    rows.push({
      platform: pick(rnd, platform), cabang: cabangRow, rating: pick(rnd, pool.rating),
      teks: pick(rnd, pool.rows), tanggal: iso(tgl),
    });
  }
  rows.sort((a, b) => a.tanggal.localeCompare(b.tanggal));
  writePack('ulasan-kedai-kopi', 'ulasan.csv', toCsv(['platform', 'cabang', 'rating', 'teks', 'tanggal'], rows));
  console.log(`ulasan-kedai-kopi: ulasan=${rows.length}`);
}

/* ---------------- 6. tanya-sdm: panduan.md + pertanyaan.txt ---------------- */
function genSdm() {
  const panduan = [
    '# Panduan Karyawan — Ringkasan SOP',
    '',
    '## Bab 1 — Cuti tahunan',
    'Karyawan tetap berhak cuti tahunan 12 hari kerja per tahun. Isi formulir cuti tahunan',
    'paling lambat lima hari kerja sebelum tanggal cuti dimulai, lalu minta persetujuan atasan',
    'langsung. Cuti sakit cukup melampirkan surat keterangan dokter dan diberitahukan ke HRD',
    'pada hari pertama tidak masuk.',
    '',
    '## Bab 2 — Reimbursement (penggantian biaya)',
    'Biaya operasional yang dibayar pribadi dapat diajukan reimbursement maksimal 14 hari',
    'kalender setelah transaksi. Lampirkan kwitansi asli dan nota, isi formulir reimbursement,',
    'dan minta tanda tangan atasan. Pengajuan tanpa kwitansi akan dikembalikan ke pengaju.',
    '',
    '## Bab 3 — Lembur',
    'Lembur harus disetujui atasan sebelum dikerjakan. Catat jam mulai dan selesai di sistem',
    'absensi, maksimal 3 jam per hari pada hari kerja. Kompensasi lembur mengikuti ketentuan',
    'perusahaan dan peraturan yang berlaku; uang lembur dibayarkan bersama gaji bulan berikutnya.',
    '',
    '## Bab 4 — Kasbon',
    'Kasbon (pinjaman uang muka gaji) dapat diajukan setelah masa kerja 6 bulan, maksimal',
    'sebesar satu bulan gaji pokok. Isi formulir kasbon, minta persetujuan HRD dan keuangan,',
    'dan cicilan dipotong otomatis dari gaji selama maksimal 3 bulan.',
    '',
  ].join('\n');
  const pertanyaan = [
    'Kalau mau cuti bulan depan, saya harus mengisi formulir apa dan berapa lama sebelumnya?',
    'Boleh minta reimbursement kwitansi taksi minggu lalu? Batas waktunya berapa hari?',
    'Bagaimana aturan lembur di hari Sabtu, perlu ACC siapa dulu?',
    'Syarat kasbon apa saja? Saya baru kerja 3 bulan, sudah bisa belum?',
    'Kalau cuti sakit 1 hari, apakah harus ada surat dokter?',
    'Apakah ada tunjangan parkir untuk karyawan motor?',
  ].join('\n') + '\n';
  writePack('tanya-sdm', 'panduan.md', panduan);
  writePack('tanya-sdm', 'pertanyaan.txt', pertanyaan);
  console.log('tanya-sdm: bab=4 pertanyaan=6');
}

genKeluhan();
genKatering();
genSalon();
genPengadaan();
genUlasan();
genSdm();
console.log('selesai:', PACKS);


