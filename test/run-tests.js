'use strict';
// Zero-dependency tests. Run: node test/run-tests.js
const assert = require('assert');
const Module = require('module');

const origLoad = Module._load;
Module._load = function (req, ...rest) {
  if (req === 'obsidian') {
    class Plugin {}
    class PluginSettingTab {}
    class Modal {}
    class Setting {}
    class Notice {}
    return { Plugin, PluginSettingTab, Setting, Notice, Modal, requestUrl() {} };
  }
  return origLoad.call(this, req, ...rest);
};

const P = require('../main.js');
const { insertLines, locateInsertion, syncRequest, rewriteLine, splitName, formatTaskLine, formatMilestoneLine, greekMonthOf, greekMonthTagOf, isoWeekTagOf, TASK_LINE } = P._internals;

let passed = 0;
const t = (name, fn) => {
  try { fn(); passed++; } catch (e) { console.error('FAIL:', name, '\n', e.message); process.exitCode = 1; }
};
const same = (a, b, msg) => { assert.strictEqual(a, b, msg); };

const task = (o) => ({ name: 'X', dueDate: '', month: '', week: '', priority: 'Mid', goal: 'G1', status: 'todo', flagDate: '', ...o });
const ms = (o) => ({ name: 'M', dueDate: '', msTag: '', msWeek: '', goal: 'G1', ...o });

/* ── task lines ── */
const RAW = 'https://raw.githubusercontent.com/Lightbearer77/Forge/main/forge-sync.json';
t('no token reads the raw URL, unsigned', () => {
  const r = syncRequest(RAW, '  ');
  assert.ok(r.url.startsWith(RAW + '?t=')); assert.deepStrictEqual(r.headers, {}); same(r.signedIn, false);
});
t('token reads the Contents API', () => {
  const r = syncRequest(RAW, ' abc ');
  assert.ok(r.url.startsWith('https://api.github.com/repos/Lightbearer77/Forge/contents/forge-sync.json?ref=main&t='));
  same(r.headers.Authorization, 'token abc'); same(r.headers.Accept, 'application/vnd.github.raw+json');
});
t('token is never sent to another host', () => {
  for (const u of ['https://example.com/forge-sync.json', 'https://api.github.com.evil.example/x']) {
    const r = syncRequest(u, 'abc');
    assert.deepStrictEqual(r.headers, {}); assert.ok(r.url.startsWith(u));
  }
});

t('retag due/month/week', () => {
  const line = '- [ ] Review protective order — send to friend [due:: 2026-08-08] #Q3 #M08 #W32 #High #G2 🆔 c01';
  const r = rewriteLine(line, task({ name: 'Review protective order — send to friend', dueDate: '2026-11-20', month: 'M12', week: 'W47', priority: 'High', goal: 'G2' }), 'task');
  same(r.after, '- [ ] Review protective order — send to friend [due:: 2026-11-20] #Q4 #M12 #W47 #High #G2 🆔 c01');
  assert.ok(r.changes.length === 1);
});

t('idempotent', () => {
  const rec = task({ name: 'A', dueDate: '2026-11-20', month: 'M12', week: 'W47', priority: 'High', goal: 'G2' });
  const a = rewriteLine('- [ ] A [due:: 2026-01-01] #Q1 #M01 #W01 #Low #G1 🆔 x', rec, 'task').after;
  const b = rewriteLine(a, rec, 'task');
  same(b.after, a); same(b.changes.length, 0);
});

t('name containing #3 survives', () => {
  const line = '- [ ] Body composition scan #3 (pre-gate) [due:: 2026-11-25] #Q4 #M12 #W48 #High #G3 🆔 f26_082';
  const r = rewriteLine(line, task({ name: 'Body composition scan #3 (pre-gate)', dueDate: '2026-11-25', month: 'M12', week: 'W48', priority: 'High', goal: 'G3' }), 'task');
  same(r.after, line);
});

t('name sync on/off', () => {
  const line = '- [ ] Old name [due:: 2026-11-25] #Q4 #M12 #W48 #High #G3 🆔 a';
  const rec = task({ name: 'New name', dueDate: '2026-11-25', month: 'M12', week: 'W48', priority: 'High', goal: 'G3' });
  same(rewriteLine(line, rec, 'task').after, '- [ ] New name [due:: 2026-11-25] #Q4 #M12 #W48 #High #G3 🆔 a');
  same(rewriteLine(line, rec, 'task', { syncNames: false }).after, line);
});

t('on hold strips date and month/week, keeps priority+goal', () => {
  const line = '- [ ] War council [due:: 2026-11-04] #Q4 #M11 #W45 #High #G2 🆔 f26_079';
  const r = rewriteLine(line, task({ name: 'War council', priority: 'High', goal: 'G2', status: 'backlog' }), 'task');
  same(r.after, '- [ ] War council #High #G2 🆔 f26_079');
});

t('undated line gains tags when Forge gives a date', () => {
  const r = rewriteLine('- [ ] Thing #Low #G3 🆔 z', task({ name: 'Thing', dueDate: '2026-12-02', month: 'M12', week: 'W49', priority: 'Low', goal: 'G3' }), 'task');
  same(r.after, '- [ ] Thing [due:: 2026-12-02] #Q4 #M12 #W49 #Low #G3 🆔 z');
});

t('line with no managed tokens inserts before 🆔', () => {
  const r = rewriteLine('- [ ] Bare 🆔 q', task({ name: 'Bare', dueDate: '2026-11-06', month: 'M12', week: 'W45', priority: 'Mid', goal: 'G3' }), 'task');
  same(r.after, '- [ ] Bare [due:: 2026-11-06] #Q4 #M12 #W45 #Mid #G3 🆔 q');
});

t('unmanaged tokens and trailing text preserved', () => {
  const line = '- [ ] Task [due:: 2026-01-01] #Q1 #M01 #W01 #Low #G1 #HabitNow 🆔 id9 *(note)*';
  const r = rewriteLine(line, task({ name: 'Task', dueDate: '2026-11-06', month: 'M12', week: 'W45', priority: 'Low', goal: 'G1' }), 'task');
  same(r.after, '- [ ] Task [due:: 2026-11-06] #Q4 #M12 #W45 #Low #G1 #HabitNow 🆔 id9 *(note)*');
});

t('quarter mapping', () => {
  const q = (m) => /#Q(\d)/.exec(rewriteLine('- [ ] A 🆔 i', task({ name: 'A', dueDate: '2026-01-01', month: m, week: 'W01' }), 'task').after)[1];
  same(q('M01'), '1'); same(q('M03'), '1'); same(q('M04'), '2'); same(q('M09'), '3'); same(q('M10'), '4'); same(q('M13'), '4');
});

t('retired → cancelled, then stable, then un-retire reopens', () => {
  const line = '- [ ] Old plan [due:: 2026-11-16] #Q4 #M12 #W47 #High #G4 🆔 f26_075';
  const rec = task({ name: 'Old plan', status: 'retired', flagDate: '2026-11-05', priority: 'High', goal: 'G4', dueDate: '', month: '', week: '' });
  const r = rewriteLine(line, rec, 'task');
  same(r.after, '- [-] Old plan #High #G4 🆔 f26_075 ❌ 2026-11-05');
  same(rewriteLine(r.after, rec, 'task').after, r.after);
  const back = rewriteLine(r.after, task({ name: 'Old plan', dueDate: '2026-11-16', month: 'M12', week: 'W47', priority: 'High', goal: 'G4' }), 'task');
  same(back.after, '- [ ] Old plan [due:: 2026-11-16] #Q4 #M12 #W47 #High #G4 🆔 f26_075');
});

/* ── milestone lines ── */
t('milestone retag keeps #L', () => {
  const line = '- [ ] Protective order reviewed `due:: 2026-06-30` (@2026-06-30) #MS12 #MSW26 #G2 #L2 🆔 ms6_03';
  const r = rewriteLine(line, ms({ name: 'Protective order reviewed', dueDate: '2026-11-20', msTag: 'MS12', msWeek: 'MSW47', goal: 'G2' }), 'milestone');
  same(r.after, '- [ ] Protective order reviewed `due:: 2026-11-20` (@2026-11-20) #MS12 #MSW47 #G2 #L2 🆔 ms6_03');
});

t('milestone parked to #MS2027 drops date and week', () => {
  const line = '- [ ] Body scan `due:: 2026-11-25` (@2026-11-25) #MS12 #G3 #L1 🆔 ms11_02';
  const r = rewriteLine(line, ms({ name: 'Body scan', msTag: 'MS2027', goal: 'G3' }), 'milestone');
  same(r.after, '- [ ] Body scan #MS2027 #G3 #L1 🆔 ms11_02');
  same(rewriteLine(r.after, ms({ name: 'Body scan', msTag: 'MS2027', goal: 'G3' }), 'milestone').after, r.after);
});

t('milestone MSW vs MS regex do not collide', () => {
  const line = '- [ ] T `due:: 2026-12-02` (@2026-12-02) #MS12 #MSW49 #G1 #L4 🆔 m';
  const r = rewriteLine(line, ms({ name: 'T', dueDate: '2026-12-02', msTag: 'MS12', msWeek: 'MSW49', goal: 'G1' }), 'milestone');
  same(r.after, line);
});

/* ── formatting + calendar ── */
t('format lines round-trip as stable', () => {
  const rec = task({ id: 'f26_170', name: 'Habit', dueDate: '2026-11-06', month: 'M12', week: 'W45', priority: 'Mid', goal: 'G3' });
  const l = formatTaskLine(rec);
  same(l, '- [ ] Habit [due:: 2026-11-06] #Q4 #M12 #W45 #Mid #G3 🆔 f26_170');
  same(rewriteLine(l, rec, 'task').after, l);
  const m = ms({ id: 'ms1', name: 'T', dueDate: '2026-12-30', msTag: 'MS13', goal: 'G4' });
  same(formatMilestoneLine(m), '- [ ] T `due:: 2026-12-30` (@2026-12-30) #MS13 #G4 🆔 ms1');
});

t('greek month', () => {
  same(greekMonthOf(new Date(2026, 0, 1)), 1);
  same(greekMonthOf(new Date(2026, 10, 5)), 12);
  same(greekMonthOf(new Date(2026, 11, 2)), 12);
  same(greekMonthOf(new Date(2026, 11, 3)), 13);
  same(greekMonthOf(new Date(2026, 11, 31)), 13);
});

/* ── derivation ── */
t('derive month/week from due date when Forge fields are blank', () => {
  same(greekMonthTagOf('2026-05-28'), 'M06'); same(greekMonthTagOf('2026-11-05'), 'M12'); same(greekMonthTagOf('2026-12-31'), 'M13');
  same(isoWeekTagOf('2026-11-02'), 'W45'); same(isoWeekTagOf('2026-11-08'), 'W45'); same(isoWeekTagOf('2026-11-09'), 'W46');
  same(isoWeekTagOf('2026-12-30'), 'W53'); same(isoWeekTagOf('2026-01-01'), 'W01');
  const r = rewriteLine('- [ ] A [due:: 2026-05-28] #Q2 #M06 #W22 #High #G1 🆔 v10', task({ name: 'A', dueDate: '2026-05-28', month: '', week: '', priority: 'High', goal: 'G1' }), 'task');
  same(r.after, '- [ ] A [due:: 2026-05-28] #Q2 #M06 #W22 #High #G1 🆔 v10');
  // Forge month wins over derivation when set
  const m = rewriteLine('- [ ] A 🆔 v', task({ name: 'A', dueDate: '2026-06-30', month: 'M06', week: 'W26' }), 'task');
  assert.ok(m.after.includes('#M06') && m.after.includes('#Q2'));
});
t('no due date → no month/week tags even if Forge month is stale', () => {
  const r = rewriteLine('- [ ] Held #Q3 #M08 #W32 #Mid #G3 🆔 f26_008', task({ name: 'Held', dueDate: '', month: 'M08', week: 'W32', priority: 'Mid', goal: 'G3', status: 'backlog' }), 'task');
  same(r.after, '- [ ] Held #Mid #G3 🆔 f26_008');
});
t('vault *(annotation)* kept when the name itself is unchanged; rename replaces', () => {
  const line = '- [ ] Offsite backup *(the reason this exists)* [due:: 2026-08-03] #Q3 #M08 #W32 #High #G1 🆔 f26_021';
  const rec = task({ name: 'Offsite backup', dueDate: '2026-08-03', month: 'M08', week: 'W32', priority: 'High', goal: 'G1' });
  same(rewriteLine(line, rec, 'task').after, line);
  const r = rewriteLine(line, { ...rec, name: 'Offsite backup v2' }, 'task');
  same(r.after, '- [ ] Offsite backup v2 [due:: 2026-08-03] #Q3 #M08 #W32 #High #G1 🆔 f26_021');
});

/* ── plan ── */
const mkPlugin = (over = {}) => {
  const p = new P();
  p.settings = Object.assign({}, P._internals.DEFAULT_SETTINGS, { dryRun: false }, over);
  return p;
};
const hit = (path, lineNo, line) => {
  const m = TASK_LINE.exec(line);
  const idm = /🆔\s*([A-Za-z0-9_\-]+)/.exec(m[4]);
  return { file: { path, basename: path.split('/').pop() }, lineNo, id: idm[1], marker: m[2], state: m[2] === '-' ? 'cancelled' : m[2] === ' ' ? 'open' : 'done', idCount: (m[4].match(/🆔/g) || []).length, line, text: m[4] };
};
const idx = (tasks, milestones = [], deleted = []) => {
  const byId = new Map(), kindById = new Map(), tombstones = new Set(deleted);
  tasks.forEach((r) => { byId.set(r.id, r); kindById.set(r.id, 'task'); });
  milestones.forEach((r) => { byId.set(r.id, r); kindById.set(r.id, 'milestone'); });
  return { byId, kindById, tombstones };
};
const MPL = 'Tasks/Master Priority List.md';

t('plan: metadata only in metadata files; completions everywhere', () => {
  const p = mkPlugin();
  const rec = task({ id: 'a', name: 'A', dueDate: '2026-11-06', month: 'M12', week: 'W45', priority: 'Mid', goal: 'G1' });
  const hits = [
    hit(MPL, 3, '- [ ] A [due:: 2026-01-01] #Q1 #M01 #W01 #Mid #G1 🆔 a'),
    hit('2026/note.md', 2, '- [ ] A [due:: 2026-01-01] #Q1 #M01 #W01 #Mid #G1 🆔 a'),
  ];
  // a mention in another note does not block the metadata line; only the MPL line is rewritten
  const plan = p.buildPlan(hits, idx([rec]), new Date(2026, 10, 5));
  same(plan.duplicates.length, 0); same(plan.toUpdate.length, 1); same(plan.toUpdate[0].file.path, MPL);
  // same id twice inside the metadata files → both skipped as duplicates
  const dup = p.buildPlan([hits[0], hit(MPL, 9, '- [ ] A [due:: 2026-02-02] #Q1 #M02 #W06 #Mid #G1 🆔 a')], idx([rec]), new Date(2026, 10, 5));
  same(dup.duplicates.length, 2); same(dup.toUpdate.length, 0);
  // single occurrence in a non-metadata file → untouched
  const plan2 = p.buildPlan([hits[1]], idx([rec]), new Date(2026, 10, 5));
  same(plan2.toUpdate.length, 0); same(plan2.alreadyInSync, 1);
  // completion applies anywhere
  const done = { ...rec, completed: true, completedAt: '2026-11-05' };
  const plan3 = p.buildPlan([hits[1]], idx([done]), new Date(2026, 10, 5));
  same(plan3.toApply.length, 1);
  same(plan3.toApply[0].after, '- [x] A [due:: 2026-01-01] #Q1 #M01 #W01 #Mid #G1 🆔 a ✅ 2026-11-05');
});

t('plan: done lines never rewritten; vault-ahead reported', () => {
  const p = mkPlugin();
  const rec = task({ id: 'r', name: 'R', dueDate: '2026-11-06', month: 'M12', week: 'W45' });
  const plan = p.buildPlan([hit(MPL, 1, '- [x] R [due:: 2026-08-09] #Q3 #M08 #W32 #Mid #G1 🆔 r ✅ 2026-08-09')], idx([rec]), new Date(2026, 10, 5));
  same(plan.toUpdate.length, 0); same(plan.vaultAhead.length, 1);
});

t('plan: line with two 🆔 is ambiguous', () => {
  const p = mkPlugin();
  const rec = task({ id: 'r07', name: 'X', dueDate: '2026-12-02', month: 'M12', week: 'W49' });
  const plan = p.buildPlan([hit(MPL, 1, '- [ ] X *(BLOCKED by 🆔 r07)* [due:: 2026-06-21] #Q2 #M07 #W25 #High #G1 🆔 r07')], idx([rec]), new Date(2026, 10, 5));
  same(plan.ambiguous.length, 1); same(plan.toUpdate.length, 0);
});

t('plan: syncMetadata off → completions only', () => {
  const p = mkPlugin({ syncMetadata: false });
  const rec = task({ id: 'a', name: 'A', dueDate: '2026-11-06', month: 'M12', week: 'W45' });
  const plan = p.buildPlan([hit(MPL, 1, '- [ ] A [due:: 2026-01-01] #Q1 #M01 #W01 #Mid #G1 🆔 a')], idx([rec]), new Date(2026, 10, 5));
  same(plan.toUpdate.length, 0); same(plan.missing.tasks.length, 0);
});

t('plan: missing report — current month onward, open, non-retired only', () => {
  const p = mkPlugin();
  const tasks = [
    task({ id: 'now', name: 'N', dueDate: '2026-11-06', month: 'M12' }),
    task({ id: 'next', name: 'Nx', dueDate: '2026-12-10', month: 'M13' }),
    task({ id: 'past', name: 'P', dueDate: '2026-08-01', month: 'M08' }),
    task({ id: 'undated', name: 'U' }),
    task({ id: 'ret', name: 'R', dueDate: '2026-11-06', month: 'M12', status: 'retired' }),
    task({ id: 'done', name: 'D', dueDate: '2026-11-06', month: 'M12', completed: true }),
    task({ id: 'there', name: 'T', dueDate: '2026-11-06', month: 'M12' }),
  ];
  const plan = p.buildPlan([hit(MPL, 1, '- [ ] T [due:: 2026-11-06] #Q4 #M12 #W45 #Mid #G1 🆔 there')], idx(tasks), new Date(2026, 10, 5));
  assert.deepStrictEqual(plan.missing.tasks.map((r) => r.id), ['now', 'next']);
});

t('plan: missing only counts ids present in metadata files', () => {
  const p = mkPlugin();
  const rec = task({ id: 'a', name: 'A', dueDate: '2026-11-06', month: 'M12', week: 'W45', priority: 'Mid', goal: 'G1' });
  const plan = p.buildPlan([hit('2026/Q4/12. Mu/note.md', 1, '- [ ] A 🆔 a')], idx([rec]), new Date(2026, 10, 5));
  assert.deepStrictEqual(plan.missing.tasks.map((r) => r.id), ['a']);
});

/* ── apply ── */
t('plan: deleted in Forge — cancelled/done lines are in sync, open lines are flagged, true orphans stay unmatched', () => {
  const p = mkPlugin();
  const hits = [
    hit(MPL, 1, '- [-] Gone and cancelled #Low #G3 🆔 d1 ❌ 2026-11-01'),
    hit(MPL, 2, '- [x] Gone and done #Low #G3 🆔 d2 ✅ 2026-08-01'),
    hit(MPL, 3, '- [ ] Gone but still open #Low #G3 🆔 d3'),
    hit(MPL, 4, '- [ ] Never existed in Forge #Low #G3 🆔 zz'),
  ];
  const plan = p.buildPlan(hits, idx([], [], ['d1', 'd2', 'd3']), new Date(2026, 10, 5));
  same(plan.alreadyInSync, 2); same(plan.deletedOpen.length, 1); same(plan.deletedOpen[0].id, 'd3');
  same(plan.unmatched.length, 1); same(plan.unmatched[0].id, 'zz');
});
t('indexForge: tombstones collected; a live record beats a tombstone with the same id', () => {
  const p = mkPlugin();
  const ix = p.indexForge({ tasks: [{ id: 'a', deleted: true }, { id: 'b', name: 'B' }, { id: 'b', deleted: true }], milestones: [{ id: 'm', deleted: true }], runes: [] });
  assert.ok(ix.tombstones.has('a') && ix.tombstones.has('m') && !ix.tombstones.has('b'));
  same(ix.byId.size, 1);
});

t('apply: writes planned lines, skips stale ones', async () => {
  const p = mkPlugin();
  const file = { path: MPL, basename: 'Master Priority List.md' };
  let data = ['x', '- [ ] A [due:: 2026-01-01] #Q1 #M01 #W01 #Mid #G1 🆔 a', '- [ ] B 🆔 b'].join('\n');
  p.app = { vault: { process: async (_f, fn) => { data = fn(data); } } };
  const plan = {
    toApply: [],
    toUpdate: [
      { file, lineNo: 1, before: '- [ ] A [due:: 2026-01-01] #Q1 #M01 #W01 #Mid #G1 🆔 a', after: '- [ ] A NEW 🆔 a' },
      { file, lineNo: 2, before: '- [ ] B CHANGED-SINCE-SCAN 🆔 b', after: '- [ ] B NEW 🆔 b' },
    ],
  };
  const res = await p.applyPlan(plan);
  same(res.updated, 1); same(res.stale, 1);
  same(data.split('\n')[1], '- [ ] A NEW 🆔 a'); same(data.split('\n')[2], '- [ ] B 🆔 b');
});

t('upgrade from an older saved config forces Preview back on, once', async () => {
  const saves = [];
  const mk = (saved) => { const p = new P(); p.loadData = async () => saved; p.saveData = async (d) => saves.push(d); p.addRibbonIcon = () => {}; p.addCommand = () => {}; p.addSettingTab = () => {}; p.app = {}; return p; };
  const old = mk({ dryRun: false, syncUrl: 'u' }); await old.onload();
  same(old.settings.dryRun, true); same(old.settings.syncUrl, 'u'); same(old.settings.settingsVersion, 2); same(saves.length, 1);
  const cur = mk({ dryRun: false, settingsVersion: 2 }); await cur.onload();
  same(cur.settings.dryRun, false); same(saves.length, 1);
});


/* ── insert missing lines (v0.4) ── */
const DOC = [
  '# Master Priority List',
  '',
  '## Mu — Nov 5 – Dec 2, 2026 (#M12)',
  '',
  '### G1 — Ultimate Autonomous Man',
  '- [ ] Old 🆔 o1',
  '',
  '## Nu — Dec 3 – Dec 30, 2026 (#M13)',
  '',
  '### G1 — Ultimate Autonomous Man',
  '- [ ] A [due:: 2027-02-26] #Q1 #M03 #W08 #Mid #G1 🆔 a',
  '- [x] B [due:: 2026-12-11] #Q4 #M13 #W50 #High #G1 🆔 b ✅ 2026-12-05',
  '',
  '### G2 — Longhouse Tribe Legacy Fortress',
  '- [ ] C [due:: 2026-12-16] #Q4 #M13 #W51 #Mid #G2 🆔 c',
  '',
  '### G3 — Unbreakable Physical & Mental Foundation',
  '',
  '### G4 — High-Impact Legacy Work',
  '- [ ] D 🆔 d',
  '',
  '',
  '## Alpha – Beta 2027 (#M01 – #M02)',
  '*Dated past Nu.*',
  '',
  '- [ ] E [due:: 2027-01-15] #Q1 #M01 #W02 #Mid #G2 🆔 e',
  '',
  '### Epsilon (#M05)',
  '- [ ] F 🆔 f',
].join('\n');
const nu = (o) => task({ name: 'New', dueDate: '2026-12-26', month: 'M13', week: 'W52', priority: 'Mid', goal: 'G1', ...o });

t('insert: goes at the end of the goal block under the right month, blank line before next heading kept', () => {
  const r = insertLines(DOC, [nu({ id: 'f26_284', name: 'Put the result into the Read' })]);
  same(r.inserted.length, 1); same(r.skipped.length, 0);
  const L = r.data.split('\n');
  const at = L.indexOf('- [ ] Put the result into the Read [due:: 2026-12-26] #Q4 #M13 #W52 #Mid #G1 🆔 f26_284');
  assert.ok(at > 0);
  same(L[at - 1], '- [x] B [due:: 2026-12-11] #Q4 #M13 #W50 #High #G1 🆔 b ✅ 2026-12-05');
  same(L[at + 1], ''); same(L[at + 2], '### G2 — Longhouse Tribe Legacy Fortress');
  same(r.inserted[0].where, 'Nu — Dec 3 – Dec 30, 2026 › G1');
  same(r.inserted[0].line, formatTaskLine(nu({ id: 'f26_284', name: 'Put the result into the Read' })));
});

t('insert: right goal; empty goal block gets the line right after its heading; last block before an H2', () => {
  const g2 = insertLines(DOC, [nu({ id: 'n2', goal: 'G2' })]).data.split('\n');
  const i2 = g2.findIndex((l) => l.includes('🆔 n2'));
  same(g2[i2 - 1].includes('🆔 c'), true); same(g2[i2 + 1], '');
  const g3 = insertLines(DOC, [nu({ id: 'n3', goal: 'G3' })]).data.split('\n');
  const i3 = g3.findIndex((l) => l.includes('🆔 n3'));
  same(g3[i3 - 1], '### G3 — Unbreakable Physical & Mental Foundation'); same(g3[i3 + 1], '');
  const g4 = insertLines(DOC, [nu({ id: 'n4', goal: 'G4' })]).data.split('\n');
  const i4 = g4.findIndex((l) => l.includes('🆔 n4'));
  same(g4[i4 - 1], '- [ ] D 🆔 d'); same(g4[i4 + 1], ''); same(g4[i4 + 3], '## Alpha – Beta 2027 (#M01 – #M02)');
});

t('insert: other months resolve to their own heading', () => {
  const r = insertLines(DOC, [nu({ id: 'm12', month: 'M12', dueDate: '2026-11-20' })]);
  const L = r.data.split('\n');
  const i = L.findIndex((l) => l.includes('🆔 m12'));
  same(L[i - 1], '- [ ] Old 🆔 o1'); same(r.inserted[0].where, 'Mu — Nov 5 – Dec 2, 2026 › G1');
});

t('insert: never guesses — undated, no month heading, combined 2027 heading, no goal heading, level-3 month tag', () => {
  const cases = [
    [nu({ id: 'u1', dueDate: '', month: '' }), /no due date/],
    [nu({ id: 'u2', month: 'M07', dueDate: '2026-07-01' }), /no month heading for #M07/],
    [nu({ id: 'u3', month: 'M01', dueDate: '2027-01-20', goal: 'G2' }), /no month heading for #M01/],
    [nu({ id: 'u4', month: 'M05', dueDate: '2026-05-20' }), /no month heading for #M05/],
    [nu({ id: 'u5', goal: '' }), /no goal/],
  ];
  for (const [rec, re] of cases) {
    const r = insertLines(DOC, [rec]);
    same(r.inserted.length, 0); assert.ok(re.test(r.skipped[0].reason), r.skipped[0].reason); same(r.data, DOC);
  }
  const noGoal = DOC.replace('### G4 — High-Impact Legacy Work\n- [ ] D 🆔 d\n', '');
  const r = insertLines(noGoal, [nu({ id: 'u6', goal: 'G4' })]);
  same(r.inserted.length, 0); assert.ok(/no G4 heading under #M13/.test(r.skipped[0].reason));
});

t('insert: two headings for one month is ambiguous, not a guess', () => {
  const twice = DOC + '\n\n## Nu again (#M13)\n### G1 — x\n';
  const r = insertLines(twice, [nu({ id: 'dup' })]);
  same(r.inserted.length, 0); assert.ok(/more than one month heading/.test(r.skipped[0].reason));
});

t('insert: idempotent — an id already in the file is never added again, even inside a note', () => {
  const rec = nu({ id: 'again' });
  const once = insertLines(DOC, [rec]);
  const twice = insertLines(once.data, [rec]);
  same(twice.inserted.length, 0); same(twice.data, once.data); assert.ok(/already appears/.test(twice.skipped[0].reason));
  const inNote = DOC.replace('- [ ] D 🆔 d', '- [ ] D *(BLOCKED by 🆔 ghost)* 🆔 d');
  same(insertLines(inNote, [nu({ id: 'ghost' })]).inserted.length, 0);
  // an id that merely starts the same is a different id
  same(insertLines(DOC.replace('🆔 d', '🆔 d_long'), [nu({ id: 'd' })]).inserted.length, 1);
});

t('insert: several lines for one block keep their order; the rest of the file is byte-identical', () => {
  const r = insertLines(DOC, [nu({ id: 'x1', dueDate: '2026-12-20' }), nu({ id: 'x2', dueDate: '2026-12-22' }), nu({ id: 'x3', goal: 'G2', dueDate: '2026-12-21' })]);
  same(r.inserted.length, 3);
  const L = r.data.split('\n');
  assert.ok(L.findIndex((l) => l.includes('🆔 x1')) + 1 === L.findIndex((l) => l.includes('🆔 x2')));
  const stripped = L.filter((l) => !/🆔 x[123]/.test(l)).join('\n');
  same(stripped, DOC);
});

t('insert: CRLF-free round trip and a file with no trailing newline', () => {
  const r = insertLines(DOC, [nu({ id: 'z' })]);
  assert.ok(!r.data.includes('\r')); same(r.data.endsWith('🆔 f'), true);
});

t('insert planner: off → nothing moves; on → splits placeable from paste-list; non-metadata file refused', async () => {
  const file = { path: MPL, extension: 'md' };
  const mkp = (over) => {
    const p = mkPlugin(over);
    p.app = { vault: { getAbstractFileByPath: (path) => (path === MPL ? file : null), cachedRead: async () => DOC, process: async () => {} } };
    return p;
  };
  const missing = () => ({ missing: { tasks: [nu({ id: 'ok' }), nu({ id: 'no', dueDate: '' })], milestones: [] } });
  const off = mkp({ insertMissing: false }); const a = missing(); await off.planInserts(a);
  same(a.toInsert.length, 0); same(a.missing.tasks.length, 2);
  const on = mkp({ insertMissing: true }); const b = missing(); await on.planInserts(b);
  assert.deepStrictEqual(b.toInsert.map((i) => i.rec.id), ['ok']); assert.deepStrictEqual(b.missing.tasks.map((r) => r.id), ['no']);
  const bad = mkp({ insertMissing: true, insertFile: 'Notes/Scratch' }); const c = missing(); await bad.planInserts(c);
  same(c.toInsert.length, 0); same(c.missing.tasks.length, 2); assert.ok(/not a metadata file/.test(c.insertNote));
  const gone = mkp({ insertMissing: true, insertFile: 'Tasks/Master Priority List 1', metadataFiles: 'Tasks/Master Priority List 1' }); const d = missing(); await gone.planInserts(d);
  same(d.toInsert.length, 0);
});

t('insert apply: edits by line number first, inserts last on fresh text; preview writes nothing', async () => {
  const file = { path: MPL, extension: 'md' };
  let data = DOC;
  const p = mkPlugin({ insertMissing: true });
  p.app = { vault: { getAbstractFileByPath: () => file, cachedRead: async () => data, process: async (_f, fn) => { data = fn(data); } } };
  const plan = { toApply: [], toUpdate: [], missing: { tasks: [nu({ id: 'ins1' })], milestones: [] } };
  await p.planInserts(plan);
  same(plan.toInsert.length, 1);
  const before = DOC.split('\n').indexOf('- [ ] C [due:: 2026-12-16] #Q4 #M13 #W51 #Mid #G2 🆔 c');
  plan.toUpdate.push({ file, lineNo: before, before: DOC.split('\n')[before], after: '- [ ] C renamed 🆔 c' });
  const res = await p.applyPlan(plan);
  same(res.updated, 1); same(res.inserted, 1); same(res.insertSkipped, 0);
  assert.ok(data.includes('- [ ] C renamed 🆔 c') && data.includes('🆔 ins1'));
  // the file changed under us between scan and write: the heading is gone → skipped, not forced
  data = DOC.replace('## Nu — Dec 3 – Dec 30, 2026 (#M13)', '## Nu renamed');
  const res2 = await p.applyPlan({ toApply: [], toUpdate: [], toInsert: plan.toInsert, insertFile: file });
  same(res2.inserted, 0); same(res2.insertSkipped, 1); assert.ok(!data.includes('🆔 ins1'));
});

/* ── v0.5 Fix warnings ── */
const { completeLine, cancelLine, retireLine, isoOfMs } = P._internals;
const NOW = new Date(2026, 11, 15);
const BUY = '- [x] Buy groceries [due:: 2026-12-11] #Q4 #M13 #W50 #Mid #G4 🆔 g1 [completion:: 2026-12-13]';
const BUY_DONE = '- [-] Buy groceries #Mid #G4 🆔 g1 ❌ 2026-12-13';
const idxT = (tasks, deleted = {}) => {
  const ix = idx(tasks, [], Object.keys(deleted));
  ix.tombstoneAt = new Map(Object.entries(deleted));
  return ix;
};

t('isoOfMs: local date from ms; unusable → null', () => {
  same(isoOfMs(new Date(2026, 11, 14, 12).getTime()), '2026-12-14');
  same(isoOfMs(0), null); same(isoOfMs('x'), null); same(isoOfMs(undefined), null);
});

t('completeLine: removes inline completion and stale ✅, applies Forge date', () => {
  same(completeLine('- [ ] A #Mid 🆔 a [completion:: 2026-01-01]', '2026-12-10'), '- [x] A #Mid 🆔 a ✅ 2026-12-10');
  same(completeLine('- [ ] A 🆔 a ✅ 2026-01-02 [completion:: 2026-01-01]', '2026-12-10'), '- [x] A 🆔 a ✅ 2026-12-10');
  same(completeLine('- [ ] A 🆔 a', 'nope'), null); same(completeLine('not a task', '2026-12-10'), null);
});

t('cancelLine: [-], ✅ and inline completion gone, ❌ appended once, line kept', () => {
  same(cancelLine('- [ ] Gone #Low 🆔 d', '2026-12-14'), '- [-] Gone #Low 🆔 d ❌ 2026-12-14');
  same(cancelLine('- [-] Gone 🆔 d ❌ 2026-11-01', '2026-12-14'), '- [-] Gone 🆔 d ❌ 2026-11-01');
  same(cancelLine('- [x] Done 🆔 d ✅ 2026-08-01 [completion:: 2026-08-01]', '2026-12-14'), '- [-] Done 🆔 d ❌ 2026-12-14');
  same(cancelLine('- [ ] Gone 🆔 d', ''), null);
});

t('retireLine: Buy-groceries line becomes the same line a retired open task gets; tidy off keeps tags', () => {
  const rec = task({ id: 'g1', name: 'Buy groceries', status: 'retired', priority: 'Mid', goal: 'G4', flagDate: '2026-12-13' });
  same(retireLine(BUY, rec, '2026-12-13', { tidy: true, syncNames: true }), BUY_DONE);
  same(retireLine(BUY, rec, '2026-12-13', { tidy: false }), '- [-] Buy groceries [due:: 2026-12-11] #Q4 #M13 #W50 #Mid #G4 🆔 g1 ❌ 2026-12-13');
  // the result is stable under the normal metadata rewrite
  same(rewriteLine(BUY_DONE, rec, 'task').changes.length, 0);
});

t('fix off (default): the three warnings stay reports and nothing is queued', () => {
  const p = mkPlugin();
  const rec = task({ id: 'c', name: 'C', completed: true, completedAt: '2026-12-10' });
  const ret = task({ id: 'g1', name: 'Buy groceries', status: 'retired', priority: 'Mid', goal: 'G4', flagDate: '2026-12-13' });
  const hits = [hit(MPL, 1, '- [ ] C 🆔 c [completion:: 2026-12-01]'), hit(MPL, 2, BUY), hit(MPL, 3, '- [ ] Gone #Low #G3 🆔 d3')];
  const plan = p.buildPlan(hits, idxT([rec, ret], { d3: 1 }), NOW);
  same(plan.toFix.length, 0); same(plan.conflicts.length, 1); same(plan.vaultAhead.length, 1); same(plan.deletedOpen.length, 1);
});

t('fix on: all three are queued with the right lines, and a second pass is clean', () => {
  const p = mkPlugin({ fixWarnings: true });
  const rec = task({ id: 'c', name: 'C', completed: true, completedAt: '2026-12-10' });
  const ret = task({ id: 'g1', name: 'Buy groceries', status: 'retired', priority: 'Mid', goal: 'G4', flagDate: '2026-12-13' });
  const del = new Date(2026, 11, 14, 12).getTime();
  const hits = [hit(MPL, 1, '- [ ] C 🆔 c [completion:: 2026-12-01]'), hit(MPL, 2, BUY), hit(MPL, 3, '- [ ] Gone #Low #G3 🆔 d3')];
  const plan = p.buildPlan(hits, idxT([rec, ret], { d3: del }), NOW);
  same(plan.toFix.length, 3); same(plan.conflicts.length + plan.vaultAhead.length + plan.deletedOpen.length, 0);
  const byId = Object.fromEntries(plan.toFix.map((f) => [f.id, f]));
  same(byId.c.after, '- [x] C 🆔 c ✅ 2026-12-10'); same(byId.c.fix, 'completion');
  same(byId.g1.after, BUY_DONE); same(byId.g1.fix, 'retired');
  same(byId.d3.after, '- [-] Gone #Low #G3 🆔 d3 ❌ 2026-12-14'); same(byId.d3.fix, 'deleted');
  // feed the fixed lines back: nothing left to do, nothing left to warn about
  const again = p.buildPlan([hit(MPL, 1, byId.c.after), hit(MPL, 2, byId.g1.after), hit(MPL, 3, byId.d3.after)], idxT([rec, ret], { d3: del }), NOW);
  same(again.toFix.length + again.toApply.length + again.toUpdate.length, 0);
  same(again.conflicts.length + again.vaultAhead.length + again.deletedOpen.length + again.unmatched.length, 0); same(again.alreadyInSync, 3);
});

t('fix on: deletion date falls back to today when the tombstone has no timestamp', () => {
  const p = mkPlugin({ fixWarnings: true });
  const plan = p.buildPlan([hit(MPL, 1, '- [ ] Gone 🆔 d3')], idxT([], { d3: 0 }), NOW);
  same(plan.toFix[0].after, '- [-] Gone 🆔 d3 ❌ 2026-12-15');
});

t('fix on: guards — duplicates, two 🆔, non-metadata files and non-retired vault-ahead are never fixed', () => {
  const p = mkPlugin({ fixWarnings: true });
  const ret = task({ id: 'g1', name: 'Buy groceries', status: 'retired', flagDate: '2026-12-13' });
  const live = task({ id: 'v', name: 'V', dueDate: '2026-12-20', month: 'M13', week: 'W51' });
  const done = task({ id: 'c', name: 'C', completed: true, completedAt: '2026-12-10' });
  // same retired id twice → both stay vault-ahead
  let plan = p.buildPlan([hit(MPL, 1, BUY), hit('Tasks/Other.md', 2, BUY)], idxT([ret]), NOW);
  same(plan.toFix.length, 0); same(plan.vaultAhead.length, 2);
  // retired but the checked line is in a daily note (history) → report only
  plan = p.buildPlan([hit('2026/Q4/12. Nu/day.md', 1, BUY)], idxT([ret]), NOW);
  same(plan.toFix.length, 0); same(plan.vaultAhead.length, 1);
  // vault done, Forge merely open → the original read-only warning, untouched
  plan = p.buildPlan([hit(MPL, 1, '- [x] V [due:: 2026-12-20] #Q4 #M13 #W51 #Mid #G1 🆔 v ✅ 2026-12-14')], idxT([live]), NOW);
  same(plan.toFix.length, 0); same(plan.vaultAhead.length, 1);
  // deleted id on two lines → stays flagged
  plan = p.buildPlan([hit(MPL, 1, '- [ ] Gone 🆔 d3'), hit('2026/n.md', 2, '- [ ] Gone 🆔 d3')], idxT([], { d3: 5 }), NOW);
  same(plan.toFix.length, 0); same(plan.deletedOpen.length, 2);
  // two 🆔 on one line → stays flagged / ambiguous
  plan = p.buildPlan([hit(MPL, 1, '- [ ] Gone 🆔 d3 *(was 🆔 q)*')], idxT([], { d3: 5 }), NOW);
  same(plan.toFix.length, 0); same(plan.deletedOpen.length, 1);
  plan = p.buildPlan([hit(MPL, 1, '- [ ] C 🆔 c *(see 🆔 q)* [completion:: 2026-12-01]')], idxT([done]), NOW);
  same(plan.toFix.length, 0); same(plan.conflicts.length, 1);
  // an id Forge has never heard of stays unmatched
  plan = p.buildPlan([hit(MPL, 1, '- [ ] ??? 🆔 zz')], idxT([]), NOW);
  same(plan.toFix.length, 0); same(plan.unmatched.length, 1);
});

t('fix on: duplicate open copy blocks the completion fix (still a duplicate, as before)', () => {
  const p = mkPlugin({ fixWarnings: true });
  const done = task({ id: 'c', name: 'C', completed: true, completedAt: '2026-12-10' });
  const plan = p.buildPlan([hit(MPL, 1, '- [ ] C 🆔 c [completion:: 2026-12-01]'), hit('2026/n.md', 2, '- [ ] C 🆔 c')], idxT([done]), NOW);
  same(plan.toFix.length, 0); same(plan.duplicates.length, 2);
});

t('indexForge: tombstoneAt keeps the latest deletion time; a live record clears it', () => {
  const p = mkPlugin();
  const ix = p.indexForge({ tasks: [
    { id: 'a', deleted: true, updatedAt: 100 }, { id: 'a', deleted: true, updatedAt: 300 }, { id: 'a', deleted: true, updatedAt: 200 },
    { id: 'b', name: 'B' }, { id: 'b', deleted: true, updatedAt: 999 },
  ] });
  same(ix.tombstoneAt.get('a'), 300); assert.ok(!ix.tombstoneAt.has('b') && !ix.tombstones.has('b'));
});

t('fix apply: toFix is written, counted as fixed (not completed/updated); a changed line is skipped', async () => {
  const file = { path: MPL, extension: 'md' };
  let data = ['# x', BUY, '- [ ] Gone 🆔 d3'].join('\n');
  const p = mkPlugin({ fixWarnings: true });
  p.app = { vault: { process: async (_f, fn) => { data = fn(data); } } };
  const plan = { toApply: [], toUpdate: [], toFix: [
    { file, lineNo: 1, before: BUY, after: BUY_DONE, fix: 'retired' },
    { file, lineNo: 2, before: '- [ ] Gone 🆔 d3', after: '- [-] Gone 🆔 d3 ❌ 2026-12-14', fix: 'deleted' },
  ] };
  const r = await p.applyPlan(plan);
  same(r.fixed, 2); same(r.completed, 0); same(r.updated, 0); same(r.stale, 0);
  same(data, ['# x', BUY_DONE, '- [-] Gone 🆔 d3 ❌ 2026-12-14'].join('\n'));
  // run the same plan again on the changed text → stale, not overwritten
  const r2 = await p.applyPlan(plan);
  same(r2.fixed, 0); same(r2.stale, 2);
  // a plan from before v0.5 (no toFix key) still applies
  const r3 = await p.applyPlan({ toApply: [], toUpdate: [] });
  same(r3.fixed, 0);
});

t('defaults: fixWarnings is off', () => { same(P._internals.DEFAULT_SETTINGS.fixWarnings, false); });

setImmediate(() => console.log(`${passed} passed${process.exitCode ? ', FAILURES above' : ', 0 failed'}`));
