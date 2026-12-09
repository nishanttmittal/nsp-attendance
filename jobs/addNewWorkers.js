// Fill in workers the biometric portal created with PLACEHOLDER names (name = the code itself,
// dept DEMO, no salary) — they exist as punches but are invisible as people and would be paid
// NOTHING at settle. Owner supplies the real details; this script writes them.
//
//   DRY:   node jobs/addNewWorkers.js
//   APPLY: DRY_RUN=false node jobs/addNewWorkers.js
//   One batch only:  BATCH=2026-08-27 node jobs/addNewWorkers.js
//
// TABLE-DRIVEN ON PURPOSE — add a new batch to BATCHES below, never copy this file. (A near-copy of
// addDsgPolicy.js is what produced 6 of 8 Codex findings; addPolicy.js replaced it for the same reason.)
//
// LOAD-BEARING FIELDS
//   nameLocked / deptLocked : syncEmployees.js overwrites name+dept from the portal on EVERY run
//                             unless these are set — without them these revert to "00000114"/DEMO tonight.
//   joinDate                : an EMPTY joinDate makes attributeAdvanceMk() misfile an advance into a
//                             month the worker had not joined (the August-joiner bug, 2026-08-20).
//                             Set from the worker's FIRST REAL WORK DAY — never from the portal's DOJ,
//                             which is a 01/01/2025 default (see memory new-workers-aug-2026).
//   daily wagers            : pay reads emp.wage (NOT amount) x equivalentDays; needs type/wage/
//                             stdHours:10 (owner 2026-08-11 Rs 700 = 10 working hrs) + shift LOD +
//                             active:true, or lodGrace.js skips them and they fall back to the
//                             portal's under-reported workHrs. Portal side still needs
//                             PE_SHIFT=LOD PE_POLICY=LOD via pushEmployeeEdit.js.
const { db } = require('./lib/firestore');
const fs = require('fs');

const BATCHES = {
  // Owner 2026-08-20 01:03 — three unnamed workers filled in.
  // Rate CORRECTED 2026-08-27 21:36: owner — "last week ladies are also 8500". They were entered at
  // Rs 8,000; all three are Rs 8,500, same as the ladies named on 27-08. No month was locked, so the
  // raise applies cleanly to their whole first month. Applied via setWorkerPay.js (FORCE=true).
  '2026-08-20': [
    { code: '00000107', name: 'sajma',    dept: 'FITTING', gender: 'Female', shift: 'GEN', type: 'monthly', amount: 8500, joinDate: '2026-08-16' },
    { code: '00000109', name: 'shervano', dept: 'FITTING', gender: 'Female', shift: 'GEN', type: 'monthly', amount: 8500, joinDate: '2026-08-16' },
    { code: '00000113', name: 'kiran',    dept: 'POWDER',  gender: 'Female', shift: 'GEN', type: 'monthly', amount: 8500, joinDate: '2026-08-17' },
  ],
  // Owner 2026-08-27 19:45 — nine more. joinDate = first REAL work day from att_punches for
  // 114/115/116/117 (their lone ~19:33 evening in-punch the day before is the enrolment test, the
  // same pattern seen on 60/62/63); the other five have no punches at all yet, so joinDate = the
  // day they were named. Gender for 120 masisurul confirmed Female by owner 2026-08-27 19:52 (gender blocks only
  // the PORTAL save, never pay); "ladies" in the owner's list is gender, not a department —
  // there is no LADIES FITTING dept on the portal or in Person.jsx DEPTS.
  '2026-08-27': [
    { code: '00000114', name: 'meen kumari',  dept: 'FITTING', gender: 'Female', shift: 'GEN', type: 'monthly', amount: 8500,  joinDate: '2026-08-21' },
    { code: '00000115', name: 'anshika',      dept: 'FITTING', gender: 'Female', shift: 'GEN', type: 'monthly', amount: 8500,  joinDate: '2026-08-21' },
    { code: '00000116', name: 'raghuraj',     dept: 'PRESS',   gender: 'Male',   shift: 'GEN', type: 'monthly', amount: 13500, joinDate: '2026-08-24' },
    { code: '00000117', name: 'dinesh loading', dept: 'LOADING', gender: 'Male', shift: 'LOD', type: 'daily',   wage: 700, stdHours: 10, joinDate: '2026-08-24' },
    { code: '00000118', name: 'kiran devi',   dept: 'POWDER',  gender: 'Female', shift: 'GEN', type: 'monthly', amount: 8500,  joinDate: '2026-08-27' },
    { code: '00000119', name: 'gajender',     dept: 'POWDER',  gender: 'Male',   shift: 'GEN', type: 'monthly', amount: 15000, joinDate: '2026-08-27' },
    { code: '00000120', name: 'masisurul',    dept: 'POWDER',  gender: 'Female', shift: 'GEN', type: 'monthly', amount: 8500,  joinDate: '2026-08-27' },
    { code: '00000121', name: 'amina',        dept: 'POWDER',  gender: 'Female', shift: 'GEN', type: 'monthly', amount: 8500,  joinDate: '2026-08-27' },
    { code: '00000123', name: 'kajal',        dept: 'FITTING', gender: 'Female', shift: 'GEN', type: 'monthly', amount: 8500,  joinDate: '2026-08-27' },
  ],
  // Owner 2026-09-04 17:07 — four more named. All four are now in, but they went in in THREE passes,
  // because two were held back on purpose (see the notes under each):
  // 00000128 jenam: had NO att_salary doc at 17:07 because he was not yet enrolled on the biometric
  // machine — he was left OUT of the table entirely rather than added with a note, because pass 1
  // process.exit(1)s on a missing record and would have aborted the whole batch, taking 124 and 125
  // down with it. Owner enrolled him and said so at 18:05; `gh workflow run alerts.yml -f
  // task=sync-employees` pulled him in (roster 82 -> 83) and then this row applied. "ladies" in the
  // owner's line is GENDER, not a department — same call as the 27-08 batch.
  // 00000126 was already filled (sandeep kumar jitender welder) — that is the gap in the owner's list,
  // the same way 122 explained the gap on 27-08.
  // 00000127 kushal: rate withheld on 04-09 17:07 (owner typed no salary), then given as Rs 16,000 by
  // the owner at 18:05 — the SAME rate as his two Jitender peers 126 sandeep and 129 luvkush. Not a
  // guess, confirmed. dept WELDING puts him under isContractorPaid() so he is excluded from the
  // Salary tab's payables and appears on the owner-only Welders tab ([[welders-not-settled-...]]);
  // his contractor resolves from the name ("jitender"), the same way 126/129 do — no contractor field.
  // joinDate = 2026-09-04, the day they were named: none of the four has ANY punch doc in att_punches,
  // so there is no first-work-day to read. Same convention as the five punch-less workers on 27-08.
  // Gender for 125 shokin was left UNSET on 04-09 — the owner had not said, and Rs 10,500 (not the
  // Rs 8,500 ladies rate) was evidence but not proof. Owner confirmed "shokin -male" 2026-09-05 13:45,
  // so it is now set from his answer, not inferred. Gender blocks only the PORTAL save, never pay.
  '2026-09-04': [
    { code: '00000124', name: 'payal powder',  dept: 'POWDER',  gender: 'Female', shift: 'GEN', type: 'monthly', amount: 8500,  joinDate: '2026-09-04' },
    { code: '00000125', name: 'shokin fitting', dept: 'FITTING', gender: 'Male',   shift: 'GEN', type: 'monthly', amount: 10500, joinDate: '2026-09-04' },
    { code: '00000127', name: 'kushal jitender welder', dept: 'WELDING', gender: 'Male', shift: 'GEN', type: 'monthly', amount: 16000, joinDate: '2026-09-04' },
    { code: '00000128', name: 'jenam powder',  dept: 'POWDER',  gender: 'Female', shift: 'GEN', type: 'monthly', amount: 8500,  joinDate: '2026-09-04' },
  ],
  // Owner 2026-10-04 10:34 — eight named: "139-rijwana paravin powder-powder-female-8500 , 140-bibi
  // rukhsar powder-powder-female-8500, 138-akhtarun nisha powder-powder-female-8500, 137-alok kumar
  // fitting-fitting-male-10500 , 135-jundan kumar welder naveen-welder-male-17000 , 137-hardev welder
  // naveen-welder-male-17000, 134-saujida fitting-fitting-female-8500, 133-sunil jitender welder-
  // welder-male-17000". all eight are in this table:
  // 136 + 137: the owner wrote 137 twice (alok kumar AND hardev) and never wrote 136, so both were
  // held and asked. Owner 2026-10-04 10:41: "136-hardev" -> 136 = hardev, 137 = alok kumar.
  // joinDate 136 = 30-09 (first punch 09:16-19:34); 137 has only a 19:40 enrolment in-punch on 30-09,
  // so joinDate = the day he was named. OLD card 00000093 "hardev welder" (Rs 20,000) is NOT touched.
  // 139 + 140 had no att_salary doc at 10:34 (the app had not pulled them yet); `gh workflow run
  // alerts.yml -f task=sync-employees` brought both in (roster 78 -> 80) and they went in on a 2nd
  // pass. Neither has a punch, so joinDate = the day they were named.
  // Rs 17,000 for the three welders is the owner's stated figure — Rs 1,000 above the Rs 16,000 most
  // Naveen/Jitender welders carry. Deliberate; do not "correct" it.
  // joinDate = first real work day in att_punches: 133 = 25-09 (10:51-20:38, a full day), 134 = 28-09,
  // 135 = 30-09. 138 has only a 19:32 enrolment in-punch on 01-10, so joinDate = the day she was named.
  // 134 saujida also exists as OLD card 00000192 (Rs 8,000, Sept unsettled) — that card is NOT touched.
  '2026-10-04': [
    { code: '00000133', name: 'sunil jitender welder',     dept: 'WELDING', gender: 'Male',   shift: 'GEN', type: 'monthly', amount: 17000, joinDate: '2026-09-25' },
    { code: '00000134', name: 'saujida fitting',           dept: 'FITTING', gender: 'Female', shift: 'GEN', type: 'monthly', amount: 8500,  joinDate: '2026-09-28' },
    { code: '00000135', name: 'jundan kumar welder naveen', dept: 'WELDING', gender: 'Male',   shift: 'GEN', type: 'monthly', amount: 17000, joinDate: '2026-09-30' },
    { code: '00000136', name: 'hardev welder naveen',      dept: 'WELDING', gender: 'Male',   shift: 'GEN', type: 'monthly', amount: 17000, joinDate: '2026-09-30' },
    { code: '00000137', name: 'alok kumar fitting',        dept: 'FITTING', gender: 'Male',   shift: 'GEN', type: 'monthly', amount: 10500, joinDate: '2026-10-04' },
    { code: '00000138', name: 'akhtarun nisha powder',     dept: 'POWDER',  gender: 'Female', shift: 'GEN', type: 'monthly', amount: 8500,  joinDate: '2026-10-04' },
    { code: '00000139', name: 'rijwana paravin powder',    dept: 'POWDER',  gender: 'Female', shift: 'GEN', type: 'monthly', amount: 8500,  joinDate: '2026-10-04' },
    { code: '00000140', name: 'bibi rukhsar powder',       dept: 'POWDER',  gender: 'Female', shift: 'GEN', type: 'monthly', amount: 8500,  joinDate: '2026-10-04' },
  ],
  // Owner 2026-10-15 01:23 (exact): "141-kamta prasad-male-welder jitender -salary-17000,gen".
  // Card 00000141 had been punching since 06-10 as "00000141"/DEMO with no rate (nightly PAYROLL CONFIG
  // warning: would be paid Rs 0). Name follows the Jitender-staff convention ("<name> jitender welder").
  // joinDate = first real work day in att_punches: 06-10 (09:04-19:29); 09-10 has a lone 19:31 in-punch.
  '2026-10-15': [
    { code: '00000141', name: 'kamta prasad jitender welder', dept: 'WELDING', gender: 'Male', shift: 'GEN', type: 'monthly', amount: 17000, joinDate: '2026-10-06' },
  ],
  // Owner 2026-10-16 20:50: "142-tophik-male-loading unloading". On the machine since Aug-2024 (on and off),
  // never in the app. Started 15-10 (owner 21:10: "he started from yesterday"; only a 19:34 punch that day). Loading crew rate Rs 700/day, LOD.
  '2026-10-16': [
    { code: '00000142', name: 'tophik loading', dept: 'LOADING', gender: 'Male', shift: 'LOD', type: 'daily', wage: 700, stdHours: 10, joinDate: '2026-10-15' },
  ],
  // Owner 2026-11-05 20:23 (exact): "144-arun kumar loading-loading unloading-700-male , 143-chanda
  // fitting-female-8500-fitting-". 144 = first real days 03-11 + 04-11 (09:10-19:31). 143 is NOT here:
  // card 143 was dharamraj thakur welder naveen (Jun/Jul locked) — the machine re-issued the number to
  // chanda on 23-10, so writing her over it needs an owner decision first.
  '2026-11-05': [
    { code: '00000144', name: 'arun kumar loading', dept: 'LOADING', gender: 'Male', shift: 'LOD', type: 'daily', wage: 700, stdHours: 10, joinDate: '2026-11-03' },
  ],
  // Owner 2026-11-22 15:19 (exact): "arun poddar-149-guard-18000 present from monday same time as satish ji".
  // Same terms as satish guard 00000061: shift 12H, dept DEMO (portal has no GUARD dept). joinDate = Monday
  // 23-11 per owner — his 19-11/20-11 punches are enrolment/trial, not paid days. Gender Male = assumption (flagged).
  // 147 lokesh jain press + 148 manju devi fitting were named the same message WITHOUT salary -> written by
  // hand (name/dept/shift/join only, no rate); add them here once the owner gives the rate.
  '2026-11-22': [
    { code: '00000149', name: 'arun poddar guard', dept: 'DEMO', gender: 'Male', shift: '12H', type: 'monthly', amount: 18000, joinDate: '2026-11-23' },
    // Rates given by owner 2026-11-22 15:53 (exact): "manju devi-8500, lokesh-16000".
    { code: '00000147', name: 'lokesh jain press', dept: 'PRESS', gender: 'Male', shift: 'GEN', type: 'monthly', amount: 16000, joinDate: '2026-11-14' },
    { code: '00000148', name: 'manju devi fitting', dept: 'FITTING', gender: 'Female', shift: 'GEN', type: 'monthly', amount: 8500, joinDate: '2026-11-18' },
    // Owner 2026-11-22 16:00 "146-dharamveer jitender welder-welder"; rate 16:22 (exact): "he is welder and his salary keep 17000".
    { code: '00000146', name: 'dharamveer jitender welder', dept: 'WELDING', gender: 'Male', shift: 'GEN', type: 'monthly', amount: 17000, joinDate: '2026-11-15' },
  ],
  // Owner 2026-11-24 20:57 (exact): "alok kumar fitting-10500-male". Sonu 22-11 19:34: "150 no par Alok Kumar fitting me".
  // Enrolled 22-11 19:34, first working day 23-11 (08:59-19:34) -> joinDate 23-11 (Claude's reading; owner gave no date).
  '2026-11-24': [
    { code: '00000150', name: 'alok kumar fitting', dept: 'FITTING', gender: 'Male', shift: 'GEN', type: 'monthly', amount: 10500, joinDate: '2026-11-23' },
  ],
  // Owner 2026-12-08 20:09 (exact): "155-meen kumari fitting- fitting- female-8500-gen , 154-rinku fitting-fitting-male-10500,
  // 151-ajad ansari pipe bending-pipe bending-15000-male-gen, 152-rakib-16000-gen-pipe bending same as ahjaj depart ,
  // 150- alok kumar fitting-fitting-10500-fitting". 150 already done 24-11 (same terms) -> not repeated.
  // "pipe bending" = Ahjaj's dept FRAME (00000048 Ahjaj frame); no PIPE BENDING dept exists. 152 gender not given -> Male (assumption).
  // joinDate = first real work day in att_punches (synced only to 03-12): 151/152/154 = 29-11, 155 = 30-11.
  // 155 is a separate record from old card 114 "meen kumari" (left 13-09, Aug/Sep locked) - 114 untouched.
  '2026-12-08': [
    { code: '00000151', name: 'ajad ansari pipe bending', dept: 'FRAME',   gender: 'Male',   shift: 'GEN', type: 'monthly', amount: 15000, joinDate: '2026-11-29' },
    { code: '00000152', name: 'rakib pipe bending',       dept: 'FRAME',   gender: 'Male',   shift: 'GEN', type: 'monthly', amount: 16000, joinDate: '2026-11-29' },
    { code: '00000154', name: 'rinku fitting',            dept: 'FITTING', gender: 'Male',   shift: 'GEN', type: 'monthly', amount: 10500, joinDate: '2026-11-27' }, // owner 20:15 "rinku-27-11" (first punch 29-11)
    { code: '00000155', name: 'meen kumari fitting',      dept: 'FITTING', gender: 'Female', shift: 'GEN', type: 'monthly', amount: 8500,  joinDate: '2026-11-30' },
  ],
};

const BATCH = process.env.BATCH || Object.keys(BATCHES).sort().pop();
const WORKERS = BATCHES[BATCH];
if (!WORKERS) { console.error(`no batch "${BATCH}". Known: ${Object.keys(BATCHES).join(', ')}`); process.exit(1); }
const DRY = process.env.DRY_RUN !== 'false';
const FORCE = process.env.FORCE === 'true';

const rateOf = (w) => (w.type === 'daily' ? w.wage : w.amount);

(async () => {
  console.log(`batch ${BATCH} — ${WORKERS.length} worker(s)${DRY ? '  [DRY]' : '  [APPLY]'}\n`);
  const before = {};
  const patches = [];

  // --- pass 1: read + guard everything BEFORE writing anything ---
  for (const w of WORKERS) {
    const snap = await db().collection('att_salary').doc(w.code).get();
    const e = snap.data() || null;
    before[w.code] = e;
    if (!snap.exists) { console.error(`ERROR ${w.code}: no att_salary record — the portal has not enrolled them yet. Nothing written.`); process.exit(1); }

    const locked = Object.entries(e.months || {}).filter(([, m]) => m && (m.locked || m.payment)).map(([k]) => k);
    if (locked.length) { console.error(`ERROR ${w.code} ${e.name}: month(s) already locked/paid (${locked.join(', ')}) — that payment is frozen around the OLD rate. Nothing written.`); process.exit(1); }

    const cur = e.type === 'daily' ? e.wage : e.amount;
    if (e.type && Number(cur) > 0 && Number(cur) !== Number(rateOf(w)) && !FORCE) { console.error(`ERROR ${w.code} ${e.name}: already has ${e.type} rate ${cur}; this would silently re-rate to ${rateOf(w)}. Re-run with FORCE=true if deliberate. Nothing written.`); process.exit(1); }

    const r = Number(rateOf(w));
    if (!Number.isFinite(r) || r <= 0) { console.error(`ERROR ${w.code}: bad rate ${rateOf(w)}. Nothing written.`); process.exit(1); }
    if (w.type === 'daily' && r > 10000) { console.error(`ERROR ${w.code}: daily wage ${r} looks like a slipped digit. Nothing written.`); process.exit(1); }
    if (w.type === 'monthly' && r > 500000) { console.error(`ERROR ${w.code}: monthly amount ${r} looks like a slipped digit. Nothing written.`); process.exit(1); }
    if (!/^\d{4}-\d{2}-\d{2}$/.test(w.joinDate || '')) { console.error(`ERROR ${w.code}: joinDate must be YYYY-MM-DD (got "${w.joinDate}") — an empty one misfiles advances. Nothing written.`); process.exit(1); }

    const patch = {
      code: w.code, name: w.name, nameLocked: true, dept: w.dept, deptLocked: true,
      shift: w.shift, type: w.type, active: true, joinDate: w.joinDate,
    };
    if (w.gender) patch.gender = w.gender;
    if (w.type === 'daily') { patch.wage = w.wage; patch.stdHours = w.stdHours || 10; }
    else patch.amount = w.amount;
    patches.push({ w, e, patch });
  }

  // --- pass 2: show, then write ---
  for (const { w, e, patch } of patches) {
    if (DRY) {
      console.log(`[DRY] ${w.code}  was: name=${e.name} dept=${e.dept} shift=${e.shift} type=${e.type ?? '(unset)'} rate=${(e.type === 'daily' ? e.wage : e.amount) ?? '(unset)'}`);
      console.log(`             now: ${JSON.stringify(patch)}`);
      continue;
    }
    await db().collection('att_salary').doc(w.code).set(patch, { merge: true });
    const label = w.type === 'daily' ? `Rs ${w.wage}/day (${w.stdHours || 10}h basis)` : `Rs ${w.amount}/mo`;
    console.log(`${w.code} ${w.name.padEnd(16)} ${w.dept.padEnd(8)} ${(w.gender || 'gender?').padEnd(7)} ${w.shift.padEnd(4)} ${label.padEnd(24)} joined ${w.joinDate}  OK`);
  }

  if (!DRY) {
    const f = require('path').resolve(__dirname, 'rules_backup', `new-workers-before-${BATCH}-${Date.now()}.json`);
    fs.writeFileSync(f, JSON.stringify(before, null, 2));
    console.log('\nbackup of previous values:', f);
    // read back — a write that "succeeded" but stored nothing is the failure mode that matters
    for (const { w } of patches) {
      const r = (await db().collection('att_salary').doc(w.code).get()).data() || {};
      const got = r.type === 'daily' ? r.wage : r.amount;
      const ok = r.name === w.name && r.dept === w.dept && r.nameLocked === true && r.deptLocked === true
        && r.joinDate === w.joinDate && Number(got) === Number(rateOf(w)) && r.active === true;
      console.log(`  readback ${w.code} ${ok ? 'OK' : 'MISMATCH -> ' + JSON.stringify(r)}`);
    }
  }
  console.log(DRY ? '\nDRY run — nothing written. Re-run with DRY_RUN=false to apply.' : '\nAPPLIED');
})().catch((e) => { console.error('FAILED:', e.message); process.exit(1); });
