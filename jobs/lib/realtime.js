// Shared Realtime Biometrics access: bakes in the WSL/Ubuntu-26.04 browser env
// (so callers don't need an env prefix), launches Chromium, and logs in.
const path = require('path');
const fs = require('fs');
const { chromium } = require('@playwright/test');

// --- WSL browser env (Ubuntu 26.04 unsupported by PW 1.60) — LOCAL ONLY ---
// On GitHub Actions (a normal Ubuntu runner) the nativelibs dir doesn't exist and Playwright's
// own browser works, so we skip these overrides there.
const NATIVE_LIBS = path.resolve(__dirname, 'nativelibs');
if (fs.existsSync(NATIVE_LIBS)) {
  process.env.LD_LIBRARY_PATH = [NATIVE_LIBS, process.env.LD_LIBRARY_PATH || ''].filter(Boolean).join(':');
  process.env.PLAYWRIGHT_HOST_PLATFORM_OVERRIDE = process.env.PLAYWRIGHT_HOST_PLATFORM_OVERRIDE || 'ubuntu24.04-x64';
}

const SITE_URL = 'https://onlinerealsoft.com/Default.aspx';
// Portal redesign (2026-06-14): login moved to ErpLogin.aspx with a "Corporate ID" tab; the
// corporate fields (TextBox1/2/3) are the same, and it lands on Home.aspx (was Welcome.aspx).
const LOGIN_URL = 'https://onlinerealsoft.com/ErpLogin.aspx';
const SECRETS_FILE = path.resolve(__dirname, '..', 'secrets.json');

function loadSecrets() {
  // env (GitHub Actions secrets) takes precedence; falls back to local secrets.json
  if (process.env.REALTIME_CORP && process.env.REALTIME_USER && process.env.REALTIME_PASS) {
    return { corporateId: process.env.REALTIME_CORP, username: process.env.REALTIME_USER, password: process.env.REALTIME_PASS };
  }
  return JSON.parse(fs.readFileSync(SECRETS_FILE, 'utf8'));
}

async function launch() {
  return chromium.launch({ headless: true });
}

// The portal's account-renewal nag (<div id="accexp" class="modal fade show">, appeared
// ~2026-07-22) covers EVERY page and intercepts all clicks — it silently broke every portal
// job for 3 days (att_attendance froze at 21 Jul, salaries stopped accruing on screen).
// Remove exactly THIS modal (never other dialogs) as soon as it appears, and keep removing
// it after ASP.NET postbacks re-insert it. Registered as an init script so every navigation
// of the page is covered, whichever job is running.
function zapRenewalModal() {
  const zap = () => {
    const m = document.getElementById('accexp');
    if (!m) return;
    m.remove();
    document.querySelectorAll('.modal-backdrop').forEach(e => e.remove());
    if (document.body) { document.body.classList.remove('modal-open'); document.body.style.overflow = ''; }
  };
  zap();
  setInterval(zap, 400);
  document.addEventListener('DOMContentLoaded', zap);
}

async function login(page, s = loadSecrets()) {
  await page.addInitScript(zapRenewalModal);   // renewal-nag killer rides along on every page load
  // The vendor flip-flops between the OLD portal (Default.aspx + a[href="#corporate"] →
  // Welcome.aspx) and the V26 portal (ErpLogin.aspx + a "Corporate ID" nav-tab → Home.aspx).
  // Both use the same TextBox1/2/3 + Button1. Detect whichever is live so we survive the flips.
  // 08-12-2026: portal intermittently takes >30 s to answer (GitHub runner + Oracle both hit it
  // 06-08 Dec) → every job died here. Retry the first page load 3 x 60 s before giving up.
  for (let i = 1; ; i++) {
    try { await page.goto(SITE_URL, { waitUntil: 'domcontentloaded', timeout: 60000 }); break; }   // SITE_URL = Default.aspx
    catch (e) { if (i >= 3) throw e; console.log(`portal slow (try ${i}/3): ${e.message.split('\n')[0]}`); await page.waitForTimeout(15000); }
  }
  await page.waitForTimeout(1000);
  if (await page.locator('a[href="#corporate"]').count().catch(() => 0)) {
    await page.click('a[href="#corporate"]').catch(() => {});      // OLD portal
  } else {
    await page.goto(LOGIN_URL, { waitUntil: 'domcontentloaded' }).catch(() => {});   // V26 portal
    await page.waitForTimeout(800);
    const tab = page.locator('li.nav-item', { hasText: 'Corporate ID' }).first();
    if (await tab.count().catch(() => 0)) await tab.click().catch(() => {});
  }
  await page.waitForSelector('#TextBox1', { state: 'visible', timeout: 15000 });
  await page.fill('#TextBox1', s.corporateId);
  await page.fill('#TextBox2', s.username);
  await page.fill('#TextBox3', s.password);
  await Promise.all([
    // lands on Home.aspx now (was Welcome.aspx) — just wait until we leave the login page
    page.waitForURL((u) => !/ErpLogin|Default\.aspx/i.test(u.toString()), { timeout: 40000 }).catch(() => {}),
    page.click('#Button1'),
  ]);
  await page.waitForLoadState('networkidle', { timeout: 20000 }).catch(() => {});
}

// Open a logged-in page; returns { browser, context, page }.
async function session() {
  const browser = await launch();
  const context = await browser.newContext({ viewport: { width: 1400, height: 1100 } });
  // 2026-09-09: the factory network started black-holing third-party CDNs (cdnjs, jsdelivr,
  // Google Fonts). Those requests never fail, they just hang, and the login page's render-blocking
  // CSS kept `domcontentloaded` from ever firing → every job died in login() with a 30s timeout.
  // Abort ONLY stylesheet/font/image requests to those hosts — never scripts, never the portal itself.
  await context.route(/https?:\/\/(cdnjs\.cloudflare\.com|cdn\.jsdelivr\.net|fonts\.googleapis\.com|fonts\.gstatic\.com)\//, (route) => {
    const t = route.request().resourceType();
    return (t === 'stylesheet' || t === 'font' || t === 'image') ? route.abort() : route.continue();
  });
  const page = await context.newPage();
  // 04-11-2026: if login fails (portal timeout from the GitHub runner at 00:01 IST on 04-11), close the
  // browser HERE — the caller's finally never runs because session() never returned, and the leaked
  // Chromium kept worker.js alive for 6 h, blocking every queued run behind it.
  try { await login(page); } catch (e) { await browser.close().catch(() => {}); throw e; }
  return { browser, context, page };
}

// Read a grid table from the current page into array-of-row-arrays.
async function readGrid(page) {
  return page.evaluate(() =>
    Array.from(document.querySelectorAll('table tr'))
      .map(tr => Array.from(tr.querySelectorAll('th,td')).map(c => c.innerText.replace(/\s+/g, ' ').trim()))
      .filter(r => r.some(c => c.length > 0))
  );
}

// V26 portal: the employee list is `LstEmployee_N` checkboxes; each row's text reads
// "name (code)". The list DEFAULTS TO ALL CHECKED — so to target ONE employee we MUST uncheck
// every box first, then check only the target. (The 2026-06-14 mass-insert bug was caused by
// not unchecking the rest.) Returns { label, checkedCount }; callers MUST verify checkedCount===1
// before any write (insert). Was: optFewEmployee radio + chkemployeelist on the old portal.
async function selectFewEmployee(page, code) {
  const isV26 = await page.locator('input[id^="LstEmployee_"]').count().catch(() => 0);
  if (isV26) {
    // V26: the LstEmployee list DEFAULTS ALL-CHECKED → uncheck everything, then check only the target.
    const res = await page.evaluate((c) => {
      const boxes = Array.from(document.querySelectorAll('input[id^="LstEmployee_"]'));
      const rowText = cb => { const r = cb.closest('tr') || cb.parentElement; return (r && r.innerText ? r.innerText : '').replace(/\s+/g, ' ').trim(); };
      boxes.forEach(cb => { if (cb.checked) { cb.checked = false; cb.dispatchEvent(new Event('click', { bubbles: true })); cb.dispatchEvent(new Event('change', { bubbles: true })); } });
      const target = boxes.find(cb => rowText(cb).includes(c));
      if (!target) return { ok: false, count: boxes.length };
      target.checked = true; target.dispatchEvent(new Event('click', { bubbles: true })); target.dispatchEvent(new Event('change', { bubbles: true }));
      return { ok: true, label: rowText(target), checkedCount: boxes.filter(b => b.checked).length };
    }, code);
    if (!res.ok) throw new Error(`Employee ${code} not found among ${res.count}`);
    return res;
  }
  // OLD portal: "Few Employee" radio (AutoPostBack loads the checkbox list), then tick the one whose label has the code.
  const clickRadio = () => page.locator('#optFewEmployee').evaluate(r => { if (!r.checked) r.click(); }).catch(() => {});
  const waitList = () => page.waitForSelector('input[id^="chkemployeelist_"]', { timeout: 30000 }).then(() => true).catch(() => false);
  await clickRadio();
  if (!(await waitList())) { await clickRadio(); await waitList(); }
  await page.waitForLoadState('networkidle', { timeout: 20000 }).catch(() => {});
  const res = await page.evaluate((c) => {
    const boxes = Array.from(document.querySelectorAll('input[id^="chkemployeelist_"]'));
    const labelOf = cb => { const l = document.querySelector(`label[for="${cb.id}"]`); return (l ? l.innerText : (cb.parentElement ? cb.parentElement.innerText : '')).trim(); };
    const target = boxes.find(cb => labelOf(cb).includes(c));
    if (!target) return { ok: false, count: boxes.length };
    if (!target.checked) target.click();
    return { ok: true, label: labelOf(target), checkedCount: boxes.filter(b => b.checked).length };
  }, code);
  if (!res.ok) throw new Error(`Employee ${code} not found among ${res.count}`);
  return res;   // { label, checkedCount }
}

// Set a date/time text field by value + events (handles flatpickr/datepicker fields).
async function setField(page, sel, value) {
  await page.locator(sel).evaluate((n, v) => {
    n.value = v;
    n.dispatchEvent(new Event('input', { bubbles: true }));
    n.dispatchEvent(new Event('change', { bubbles: true }));
    n.blur();
  }, value);
}

// Reprocess a date range for all employees (recomputes attendance). Works on EITHER portal.
// 2026-12-08: routed portal (~04-12) — /Attendance/Process has the V26 ids (#txtdate, #txtdateto, #cmdShowReport).
// Tried FIRST; the .aspx pages stay as fallbacks in case the vendor flips back.
async function openFirst(page, urls, probe) {
  for (const u of urls) {
    await page.goto(u, { waitUntil: 'domcontentloaded' }).catch(() => {});
    await page.waitForTimeout(1500);
    for (const p of probe) if (await page.locator(p).count().catch(() => 0)) return p;
  }
  return null;
}
async function reprocessRange(page, fromDdmmyyyy, toDdmmyyyy) {
  const hit = await openFirst(page, ['https://onlinerealsoft.com/Attendance/Process', 'https://onlinerealsoft.com/ManualProcess.aspx', 'https://onlinerealsoft.com/ERP_ManualProcess.aspx'],
    ['#MainContent_txtdate', '#txtdate']);
  if (!hit) throw new Error('reprocessRange: no process page rendered a date box (portal changed again?)');
  const isOld = hit === '#MainContent_txtdate';
  const dFrom = isOld ? '#MainContent_txtdate' : '#txtdate';
  const dTo = isOld ? '#MainContent_txttodate' : '#txtdateto';
  const btn = isOld ? '#MainContent_cmdShowReport' : '#cmdShowReport';   // "Process Data"
  await setField(page, dFrom, fromDdmmyyyy);
  await setField(page, dTo, toDdmmyyyy);
  await Promise.all([page.waitForLoadState('networkidle', { timeout: 90000 }).catch(() => {}), page.click(btn)]);
  await page.waitForTimeout(3000);
}
const reprocessDay = (page, ddmmyyyy) => reprocessRange(page, ddmmyyyy, ddmmyyyy);

// Download a monthly report, working on EITHER portal (the vendor flip-flops old<->V26).
// kind: 'summary' (Monthly Summary In Excel) | 'inout' (In_OUT IN .Excel Format).
// Detects which portal is live, sets the dates, clicks the right control, returns the Download.
async function downloadMonthly(page, fromDdmmyyyy, toDdmmyyyy, kind = 'summary') {
  // 2026-12-08: routed portal — /Attendance/Monthly carries the V26 ids (#txtdate, #LinkButton22 ...). Tried first.
  const hit = await openFirst(page, ['https://onlinerealsoft.com/Attendance/Monthly', 'https://onlinerealsoft.com/NewMonthly.aspx', 'https://onlinerealsoft.com/ERP_NewMonthly.aspx'],
    ['#MainContent_txtdate', '#txtdate']);
  if (!hit) throw new Error('downloadMonthly: no monthly report page rendered a date box (portal changed again?)');
  const isOld = hit === '#MainContent_txtdate';
  let dFrom, dTo, btn;
  if (isOld) {                                   // OLD portal
    if (await page.locator('#MainContent_chknewwindow').isChecked().catch(() => false)) await page.uncheck('#MainContent_chknewwindow').catch(() => {});
    dFrom = '#MainContent_txtdate'; dTo = '#MainContent_txttodate';
    btn = kind === 'inout' ? '#MainContent_Button15' : '#MainContent_Button10';
  } else {                                       // V26 / routed portal (same ids)
    dFrom = '#txtdate'; dTo = '#txtdateto';
    btn = kind === 'inout' ? '#LinkButton22' : '#LinkButton21';
  }
  await setField(page, dFrom, fromDdmmyyyy);
  await setField(page, dTo, toDdmmyyyy);
  const [dl] = await Promise.all([page.waitForEvent('download', { timeout: 60000 }), page.click(btn)]);
  return dl;
}

// Find a worker's employee-edit page by card number, on EITHER portal (the vendor flip-flops
// between the OLD portal — EmployeeList.aspx / Employee.aspx — and V26 — ERP_EmployeeList.aspx /
// ERP_Employee.aspx). Returns { rowid, editUrl, portal } or null if that worker genuinely is not
// listed. Read-only.
// THROWS if NEITHER list rendered — "the portal did not answer" and "this worker is not on the
// machine" are different facts and callers acted on them as if they were the same (2026-08-02).
// ⚠ RowId is NOT numeric on V26 — it is a URL-encoded base64 token (e.g. "Mg%3d%3d", "Mzcy").
// The old `/RowId=(\d+)/` regex silently matched nothing there, so every V26 lookup looked like
// "worker not found". Match the raw token instead and hand it back untouched.
// 2026-12-08: the vendor moved to a routed portal (~04-12) — the .aspx lists show "Not yet available".
// New list = /Employees, edit = /Employees/Edit/<n> (numeric id), SAME form field ids (Txtempname,
// cbodeptname, CboGender, cmdsave ...) with no prefix. Listed FIRST because it is the live one; the
// two .aspx entries stay as fallbacks in case the vendor flips back.
const EMPLOYEE_LISTS = [
  { list: 'https://onlinerealsoft.com/Employees', edit: 'https://onlinerealsoft.com/Employees/Edit/', portal: 'v27',
    link: 'a[href*="/Employees/Edit/"]', rx: /\/Employees\/Edit\/([^/?#&"'\s]+)/, showAll: true },
  { list: 'https://onlinerealsoft.com/EmployeeList.aspx',     edit: 'https://onlinerealsoft.com/Employee.aspx?RowId=',     portal: 'old',
    link: 'a[href*="Employee.aspx?RowId="]', rx: /RowId=([^&"'\s]+)/ },
  { list: 'https://onlinerealsoft.com/ERP_EmployeeList.aspx', edit: 'https://onlinerealsoft.com/ERP_Employee.aspx?RowId=', portal: 'v26',
    link: 'a[href*="Employee.aspx?RowId="]', rx: /RowId=([^&"'\s]+)/ },
];

async function findEmployeeEdit(page, card) {
  const tried = [];
  for (const p of EMPLOYEE_LISTS) {
    await page.goto(p.list, { waitUntil: 'networkidle', timeout: 120000 }).catch(() => {});
    await page.locator(p.link).first()
      .waitFor({ state: 'attached', timeout: 20000 }).catch(() => {});
    // The routed list pages 50 rows at a time ("Rows per page 50/100/200/500/All") — a worker on
    // page 2 would look "not found". Switch the page-size select to All before searching.
    if (p.showAll) {
      const sel = await page.evaluate(() => {
        const s = [...document.querySelectorAll('select')].find(x => [...x.options].some(o => o.text.trim() === 'All'));
        if (!s) return null; if (!s.id) s.id = 'rt_rows_per_page'; return '#' + s.id;
      });
      if (sel) {
        await page.selectOption(sel, { label: 'All' }).catch(() => {});
        await page.waitForLoadState('networkidle', { timeout: 30000 }).catch(() => {});
        await page.waitForTimeout(1500);
      }
    }
    const listed = await page.locator(p.link).count();
    tried.push(`${p.portal}:${listed}`);
    if (!listed) continue;
    const rowid = await page.evaluate(({ c, link, rx }) => {
      const re = new RegExp(rx);
      for (const tr of document.querySelectorAll('tr')) {
        if ((tr.innerText || '').includes(c)) {
          const a = tr.querySelector(link);
          if (a) { const m = re.exec(a.getAttribute('href')); if (m) return m[1]; }
        }
      }
      return null;
    }, { c: String(card), link: p.link, rx: p.rx.source });
    // The list DID render, so a miss here is a real answer about this worker, not a dead portal.
    return rowid ? { rowid, editUrl: p.edit + rowid, portal: p.portal } : null;
  }
  throw new Error(`None of /Employees, EmployeeList.aspx, ERP_EmployeeList.aspx rendered any employee rows (${tried.join(', ')}) — the portal did not answer. This is NOT "worker not found"; retry rather than concluding anything about this worker.`);
}

// Back-compatible shim: the RowId alone, for callers that build their own URL.
async function findEmployeeRowId(page, card) {
  const hit = await findEmployeeEdit(page, card);
  return hit ? hit.rowid : null;
}

module.exports = { SITE_URL, loadSecrets, launch, login, session, readGrid, selectFewEmployee, setField, reprocessDay, reprocessRange, findEmployeeRowId, findEmployeeEdit, downloadMonthly };
