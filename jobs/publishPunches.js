// Publishes RAW daily in/out punches to Firestore (att_punches) so the WEB APP's own attendance
// engine can compute present/half/absent itself — no dependency on the portal's classification.
// Punches are immutable facts (unlike computed status), so this is safe to refresh any time.
//   MONTHS=0,1  (0=current to-date, 1=last month)   node publishPunches.js
const XLSX = require('xlsx');
const { session, downloadMonthly } = require('./lib/realtime');
const { db } = require('./lib/firestore');

const PORTAL_PURGED_BEFORE = '2026-09';
const MONTHS = (process.env.MONTHS || '0,1').split(',').map(s => parseInt(s, 10));
const pad = n => String(n).padStart(2, '0');
const fmt = d => `${pad(d.getDate())}/${pad(d.getMonth() + 1)}/${d.getFullYear()}`;
const clean = s => { s = String(s).trim(); return /^\d{1,2}:\d{2}/.test(s) ? s.slice(0, 5) : null; };

function range(offset) {
  const now = new Date();
  const first = new Date(now.getFullYear(), now.getMonth() - offset, 1);
  const lastOfMonth = new Date(now.getFullYear(), now.getMonth() - offset + 1, 0);
  const yesterday = new Date(now.getFullYear(), now.getMonth(), now.getDate() - 1);
  // Owner 16-10-2026 ("do it"): the 21:00 run also pulls TODAY so the loading hisab can be cleared
  // "till today" the same evening (loaders punch out by ~19:35). Before 20:30 IST we still stop at
  // yesterday — a half-finished day would show single punches. A worker still inside at 21:00 shows
  // as "no OUT" (0 h, flagged) until the 10:00 run completes the day (merge-set fills the OUT).
  const istMin = (() => { const d = new Date(Date.now() + 5.5 * 3600 * 1000); return d.getUTCHours() * 60 + d.getUTCMinutes(); })();
  const includeToday = process.env.INCLUDE_TODAY === '1' || (process.env.INCLUDE_TODAY !== '0' && istMin >= 20 * 60 + 30);
  const today = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  const to = offset === 0 ? (includeToday ? today : yesterday) : lastOfMonth;
  return { first, to, label: `${first.getFullYear()}-${pad(first.getMonth() + 1)}` };
}

async function pullInOut(page, from, to) {
  const dl = await downloadMonthly(page, from, to, 'inout');
  const tmp = require('path').join(require('os').tmpdir(), `punches_${Date.now()}.xls`);
  await dl.saveAs(tmp);
  const wb = XLSX.readFile(tmp);
  require('fs').unlinkSync(tmp);
  const byCode = {};
  // 2026-12-08: the routed portal's file is .xlsx, sheet "Report", 2 title rows, then a header
  // "Emp Code | Card No | Name | Department | Date (dd/mm/yyyy) | Shift | In | Out | ...". Read by header names.
  if (!wb.Sheets['Sheet1']) {
    const all = XLSX.utils.sheet_to_json(wb.Sheets[wb.SheetNames[0]], { header: 1, blankrows: false });
    const h = all.findIndex((r) => r && r.some((c) => String(c).trim() === 'Emp Code') && r.some((c) => String(c).trim() === 'In'));
    if (h < 0) throw new Error('in-out file: header row "Emp Code ... In" not found — portal layout changed again');
    const col = (n) => all[h].findIndex((c) => String(c).trim() === n);
    const cCode = col('Emp Code'), cDate = col('Date'), cIn = col('In'), cOut = col('Out');
    if ([cCode, cDate, cIn, cOut].some((x) => x < 0)) throw new Error('in-out file: missing Emp Code/Date/In/Out column');
    for (const r of all.slice(h + 1)) {
      const code = String(r[cCode] ?? '').trim(); if (!/^\d+$/.test(code)) continue;
      const m = /^(\d{1,2})\/(\d{1,2})\/(\d{4})$/.exec(String(r[cDate] ?? '').trim()); if (!m) continue;
      (byCode[code] = byCode[code] || {})[m[1].padStart(2, '0')] = { i: clean(r[cIn] ?? ''), o: clean(r[cOut] ?? '') };
    }
    return byCode;
  }
  const rows = XLSX.utils.sheet_to_json(wb.Sheets['Sheet1'], { header: 1, blankrows: false }).slice(1);
  for (const r of rows) {
    const code = String(r[0]).trim(); if (!code) continue;
    const dd = String(r[1]).trim().slice(0, 2);              // day-of-month
    const i = clean(r[2]), o = clean(r[3]);
    (byCode[code] = byCode[code] || {})[dd] = { i, o };
  }
  return byCode;
}

(async () => {
  const { browser, page } = await session();
  try {
    for (const offset of MONTHS) {
      const { first, to, label } = range(offset);
      // Portal punches before Sep-2026 were deleted on 07-10-2026 (owner) — a re-pull would blank these months.
      if (label < PORTAL_PURGED_BEFORE) { console.log(`publishPunches: SKIP ${label} — portal punches purged before ${PORTAL_PURGED_BEFORE}`); continue; }
      const byCode = await pullInOut(page, fmt(first), fmt(to));
      let batch = db().batch(), n = 0, written = 0;
      for (const code of Object.keys(byCode)) {
        const ref = db().collection('att_punches').doc(code);
        batch.set(ref, { months: { [label]: byCode[code] }, updatedAt: new Date().toISOString() }, { merge: true });
        if (++n >= 400) { await batch.commit(); written += n; batch = db().batch(); n = 0; }
      }
      if (n) { await batch.commit(); written += n; }
      console.log(`att_punches ${label}: published raw in/out for ${written} employees`);
    }
  } finally { await browser.close(); }
})();
