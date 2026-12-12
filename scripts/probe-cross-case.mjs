// Probe lintas-kasus untuk chat utama. Jalankan: node scripts/probe-cross-case.mjs [baseUrl]
const base = process.argv[2] ?? 'http://127.0.0.1:8790';

async function post(path, body) {
  const r = await fetch(base + path, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body ?? {}) });
  return r.json();
}

async function session() {
  const s = await post('/api/demo/chat/sessions', { lang: 'id' });
  return s.sessionId;
}

const turn = (id, text) => post(`/api/demo/chat/sessions/${id}/messages`, { text, lang: 'id' });
const lastAssistant = (v) => [...(v.messages ?? [])].reverse().find((m) => m.role === 'assistant')?.text ?? '(tidak ada balasan)';
const pend = (v) => (v.pendingApproval ? JSON.stringify(v.pendingApproval) : '');

const results = [];
function check(name, ok, detail) {
  results.push({ name, ok });
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${ok ? '' : `\n      -> ${String(detail).slice(0, 400)}`}`);
}

// 1. Draf katering tertunda, lalu "Cek pesanan #842" -> harus pindah kasus, bukan ditelan draf.
{
  const id = await session();
  await turn(id, 'Buat menu Ayam Sambal Matah Rp35.000');
  const v = await turn(id, 'Cek pesanan #842');
  const t = lastAssistant(v);
  check('1. draf katering tertunda tidak menelan "Cek pesanan #842"', /842/.test(t) && v.activeContext !== 'chat-katering', `ctx=${v.activeContext} :: ${t}`);
}

// 2. Nomor pesanan tidak ada -> jawaban jelas dan kartu persetujuan #842 yang lama harus hilang.
{
  const id = await session();
  const first = await turn(id, 'Cek pesanan #842');
  const hadCard = Boolean(first.pendingApproval);
  const v = await turn(id, 'Cek pesanan #999999');
  const t = lastAssistant(v);
  check('2. pesanan tak ditemukan -> jawaban jelas', /tidak menemukan|tidak ditemukan/i.test(t) && /999999/.test(t), t);
  check('2b. kartu persetujuan #842 lama tidak muncul untuk #999999', !hadCard || !v.pendingApproval || !/842/.test(pend(v)), pend(v));
}

// 3. Jam yang dipilih pengguna (14.00) dipakai di kartu persetujuan, bukan 11.00.
{
  const id = await session();
  await turn(id, 'Cek jadwal Rani Sabtu 10.00');
  const v = await turn(id, 'Sabtu 14.00');
  const blob = lastAssistant(v) + pend(v);
  check('3. jam 14.00 yang dipilih dipakai', /14[.:]00/.test(blob) && !/11[.:]00/.test(pend(v)), blob);
}

// 4. Kartu/konteks SDM tidak menghalangi cek jadwal salon sesudahnya.
{
  const id = await session();
  await turn(id, 'Bagaimana aturan cuti?');
  const v = await turn(id, 'Cek jadwal Rani Sabtu 10.00');
  const t = lastAssistant(v);
  check('4. SDM tidak menghalangi cek jadwal salon', v.activeContext === 'reservasi-salon' && /Rani/.test(t), `ctx=${v.activeContext} :: ${t}`);
}

// 5. Pindah kasus tidak membawa kartu persetujuan kasus lama (salon -> ulasan).
{
  const id = await session();
  await turn(id, 'Cek jadwal Rani Sabtu 10.00');
  await turn(id, 'Sabtu 14.00'); // kartu salon aktif
  const v = await turn(id, 'Lihat ulasan Tebet');
  check('5. kartu salon tidak terbawa ke kasus ulasan', !/Rani|Sabtu/.test(pend(v)), pend(v));
}

const failed = results.filter((r) => !r.ok).length;
console.log(`\n${results.length - failed}/${results.length} lolos`);
process.exit(failed ? 1 : 0);
