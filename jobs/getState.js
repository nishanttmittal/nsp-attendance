// Pulls the live floor state from Realtime: present count (+ per-dept), the day's
// late-comers, and the 17:45 meal headcount (still punched-in, excluding WELDING).
// Prints JSON to stdout; later this feeds Supabase daily_stats + Telegram.
const { session, readGrid } = require('./lib/realtime');

const MEAL_EXCLUDE_DEPT = 'WELDING'; // welders excluded from the food headcount

// Navigate to a page that exists on EITHER portal: try the OLD url; if it 404s, use the V26 url.
async function gotoDual(page, oldUrl, v26Url) {
  await page.goto(oldUrl, { waitUntil: 'domcontentloaded' }).catch(() => {});
  await page.waitForTimeout(700);
  const notFound = /resource cannot be found|HTTP 404|Parser Error|Not yet available|has not been moved to the new version/i.test(await page.title().catch(() => '') + ' ' + await page.evaluate(() => document.body ? document.body.innerText.slice(0, 80) : '').catch(() => ''));
  if (notFound) { await page.goto(v26Url, { waitUntil: 'domcontentloaded' }).catch(() => {}); await page.waitForTimeout(800); }
  await page.waitForTimeout(600);
}

function colIndex(header, ...names) {
  const lower = header.map(h => h.toLowerCase());
  for (const n of names) {
    const i = lower.findIndex(h => h.includes(n));
    if (i !== -1) return i;
  }
  return -1;
}

async function dashboardCounts(page) {
  await gotoDual(page, 'https://onlinerealsoft.com/Welcome.aspx', 'https://onlinerealsoft.com/Home.aspx');
  return page.evaluate(() => {
    const num = (label) => {
      const el = Array.from(document.querySelectorAll('*')).find(e =>
        e.children.length === 0 && e.innerText && e.innerText.trim() === label);
      // walk up to the card and find a number
      let node = el;
      for (let i = 0; node && i < 5; i++) { node = node.parentElement;
        const m = node && node.innerText.match(/\b(\d{1,4})\b/); if (m) return parseInt(m[1], 10); }
      return null;
    };
    // the date the portal considers "current" (US MM/DD/YYYY on the dashboard)
    const dateRaw = (document.body.innerText.match(/\b\d{1,2}\/\d{1,2}\/\d{4}\b/) || [])[0] || '';
    return {
      totalEmployees: num('Total Employees'),
      totalPresent: num('Total Present'),
      totalAbsent: num('Total Absent Employees'),
      totalLate: num('Total Late Employees'),
      dateRaw,
    };
  });
}

// Portal date: OLD portal showed US MM/DD/YYYY; the NEW portal (seen 07-12-2026) shows DD/MM/YYYY.
// Unambiguous dates are read as they are; ambiguous ones take whichever reading is today (IST), else DD/MM.
function normalizeUsDate(raw) {
  const m = String(raw || '').match(/^(\d{1,2})\/(\d{1,2})\/(\d{4})$/);
  if (!m) return null;
  const a = m[1].padStart(2, '0'), b = m[2].padStart(2, '0');
  const dmy = `${m[3]}-${b}-${a}`, mdy = `${m[3]}-${a}-${b}`;
  if (+m[1] > 12) return dmy;
  if (+m[2] > 12) return mdy;
  const today = new Date(Date.now() + 5.5 * 3600 * 1000).toISOString().slice(0, 10);
  return mdy === today ? mdy : dmy;
}

// code -> { name, dept } from the employee master (DailyPresentEmployee lacks Department)
async function employeeMaster(page) {
  await gotoDual(page, 'https://onlinerealsoft.com/EmployeeList.aspx', 'https://onlinerealsoft.com/ERP_EmployeeList.aspx');
  await page.waitForTimeout(800);
  const grid = await readGrid(page);
  const map = {};
  if (grid.length < 2) return map;
  const h = grid[0];
  const ci = colIndex(h, 'empcode', 'emp code', 'code'), ni = colIndex(h, 'empname', 'emp name', 'name'),
        di = colIndex(h, 'dept_name', 'dept', 'department');
  for (const r of grid.slice(1)) {
    const code = ci >= 0 ? r[ci] : '';
    if (code) map[code] = { name: ni >= 0 ? r[ni] : '', dept: (di >= 0 ? r[di] : '').toUpperCase() };
  }
  return map;
}

async function presentList(page) {
  await gotoDual(page, 'https://onlinerealsoft.com/DailyPresentEmployee.aspx', 'https://onlinerealsoft.com/ERP_DailyPresent.aspx');
  const grid = await readGrid(page);
  if (grid.length < 2) return { rows: [], header: [] };
  const header = grid[0];
  const di = colIndex(header, 'department', 'dept');
  const ii = colIndex(header, 'in time', 'in-time', 'intime');
  const oi = colIndex(header, 'out-time', 'out time', 'outtime');
  const ni = colIndex(header, 'employee name', 'name');
  const ci = colIndex(header, 'employee code', 'empcode', 'code');
  const rows = grid.slice(1).map(r => ({
    code: ci >= 0 ? r[ci] : '', name: ni >= 0 ? r[ni] : '',
    dept: di >= 0 ? r[di] : '', inT: ii >= 0 ? r[ii] : '', outT: oi >= 0 ? r[oi] : '',
  })).filter(r => r.code || r.name);
  return { rows, header };
}

async function absentList(page) {
  await gotoDual(page, 'https://onlinerealsoft.com/DailyAbsentEmployee.aspx', 'https://onlinerealsoft.com/ERP_DailyAbsent.aspx');
  const grid = await readGrid(page);
  if (grid.length < 2) return [];
  const h = grid[0];
  const ci = colIndex(h, 'employee code', 'code'), ni = colIndex(h, 'name'), di = colIndex(h, 'department', 'dept');
  return grid.slice(1).map(r => ({ code: ci >= 0 ? r[ci] : '', name: ni >= 0 ? r[ni] : '', dept: di >= 0 ? r[di] : '' }))
    .filter(r => r.code || r.name);
}

async function lateList(page) {
  await gotoDual(page, 'https://onlinerealsoft.com/DailyLateEmployee.aspx', 'https://onlinerealsoft.com/ERP_DailyLate.aspx');
  const grid = await readGrid(page);
  if (grid.length < 2) return [];
  const h = grid[0];
  const ci = colIndex(h, 'employee code', 'code'), ni = colIndex(h, 'name'),
        di = colIndex(h, 'department', 'dept'), ii = colIndex(h, 'in time', 'in-time'),
        si = colIndex(h, 'status');
  return grid.slice(1).map(r => ({
    code: ci >= 0 ? r[ci] : '', name: ni >= 0 ? r[ni] : '',
    dept: di >= 0 ? r[di] : '', inT: ii >= 0 ? r[ii] : '', status: si >= 0 ? r[si] : '',
  })).filter(r => r.code || r.name);
}

// Gather the full live floor state on an already-logged-in page.
async function gatherState(page) {
  const counts = await dashboardCounts(page);
  const dataDate = normalizeUsDate(counts.dateRaw); // portal's "current" date (YYYY-MM-DD)
  delete counts.dateRaw;
  const master = await employeeMaster(page);
  const present = await presentList(page);
  const late = await lateList(page);
  const absent = await absentList(page);

  for (const r of present.rows) r.dept = (master[r.code] && master[r.code].dept) || r.dept || '';

  // V26 dashboard no longer exposes Present/Absent/Late count cards — derive them from the lists.
  counts.totalPresent = present.rows.length;
  counts.totalAbsent = absent.length;
  counts.totalLate = late.length;
  if (!counts.totalEmployees) counts.totalEmployees = Object.keys(master).length || (present.rows.length + absent.length);

  const perDept = {};
  for (const r of present.rows) perDept[r.dept || '—'] = (perDept[r.dept || '—'] || 0) + 1;

  // Department attendance ratio = present / total (total = headcount per dept from master)
  const deptTotals = {};
  for (const e of Object.values(master)) deptTotals[e.dept || '—'] = (deptTotals[e.dept || '—'] || 0) + 1;
  const deptRatio = {};
  for (const d of new Set([...Object.keys(deptTotals), ...Object.keys(perDept)])) {
    const present = perDept[d] || 0, total = deptTotals[d] || 0;
    deptRatio[d] = { present, total, pct: total ? Math.round((present / total) * 100) : 0 };
  }

  // dinner headcount = present staff who stayed past 17:45 (out-time after 17:45, or still in),
  // excluding welders. Robust whether the job runs at 17:45 or later in the evening.
  const toMin = t => { const m = String(t || '').match(/(\d{1,2}):(\d{2})/); return m ? (+m[1]) * 60 + (+m[2]) : null; };
  const CUTOFF = 17 * 60 + 45; // 17:45 — samosa served 18:00; punched out by 17:45 = not counted (owner 22-09-2026, aligned with the Oracle samosa post)
  const stayedPastShift = r => { const o = toMin(r.outT); return o === null || o > CUTOFF; };
  const stillIn = present.rows.filter(r => !r.outT || !r.outT.trim());
  const mealRows = present.rows.filter(r => stayedPastShift(r) && (r.dept || '').toUpperCase() !== MEAL_EXCLUDE_DEPT);

  return {
    at: new Date().toISOString(),
    dataDate, // the date the biometric portal is actually showing (may lag if device unsynced)
    counts,
    presentTotal: present.rows.length,
    perDept,
    deptRatio,
    stillInCount: stillIn.length,
    mealHeadcount: mealRows.length,
    mealExcludes: MEAL_EXCLUDE_DEPT,
    lateCount: late.length,
    late: late.map(l => ({ code: l.code, name: l.name, dept: l.dept, inT: l.inT, status: l.status })),
    absentCount: absent.length,
    absent: absent.map(a => ({ code: a.code, name: a.name, dept: a.dept })),
    presentRows: present.rows, // {code,name,dept,inT,outT} — for missed-punch detection
  };
}

module.exports = { gatherState };

// CLI: print the state as JSON
if (require.main === module) {
  (async () => {
    const { browser, page } = await session();
    try { console.log(JSON.stringify(await gatherState(page), null, 2)); }
    finally { await browser.close(); }
  })();
}
