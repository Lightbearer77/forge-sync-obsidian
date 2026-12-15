'use strict';

const { Plugin, PluginSettingTab, Setting, Notice, Modal, requestUrl } = require('obsidian');

/* ─────────────────────────────────────────────────────────────
   Forge Sync — one-way pull: forge-sync.json → vault task lines.

   Contract:
     · Forge is the write surface. This plugin never sends anything
       back; it only applies Forge's state to the vault.
     · Lines are matched by the Tasks plugin's native ID field
       (🆔 <id>) against task/milestone ids in forge-sync.json.
       No second ID system.
     · COMPLETION. Open here + done in Forge → checked off with the
       Tasks marker (✅ YYYY-MM-DD). An inline [completion:: …] field
       on the same line would override that date in Dataview, so such
       lines are skipped and reported rather than silently written to.
     · METADATA (v0.2). On OPEN lines in the metadata files only
       (default: Master Priority List + Master Milestones), the
       managed tokens are rewritten in place from Forge:
         tasks       name · [due:: D] · #Qn #Mnn #Wnn · #High/#Mid/#Low · #Gn
         milestones  name · `due:: D` (@D) · #MSnn #MSWnn · #Gn
       Everything else on the line (🆔, #L, notes, other tags) is left
       exactly as it was. A task with no due date loses its date and
       month/week tags (on hold / backlog). A RETIRED task becomes a
       cancelled line `[-] … ❌ date` with its date and month/week
       tags removed; if Forge un-retires it, the line reopens.
       Checked (done) lines are history and are never rewritten.
     · Lines are never moved or deleted. Forge tasks that have no line
       in the metadata files are listed in the report with paste-ready
       lines. v0.4 (opt-in, default OFF): "Insert missing lines" adds
       those task lines itself, at the end of the matching goal block
       under the matching Greek-month heading, in the file named by
       "Insert into file". If the month heading, the goal heading or a
       due date is missing, or the id already appears in the file, the
       line is NOT inserted and stays on the paste list. Preview mode
       shows exactly where each line would go. Milestones are never
       inserted.
     · A vault id appearing on more than one line, or a line with
       more than one 🆔, is ambiguous. Those lines are skipped and
       reported — never guessed at.
     · Vault-ahead-of-Forge lines (done here, open there) are
       reported read-only. Fix those in Forge; this plugin will
       not un-check anything. The one exception is v0.5 below.
     · v0.5 (opt-in, default OFF): "Fix warnings" resolves three
       warning types where Forge is authoritative and the fix is
       mechanical. Everything else stays a report.
         1. Open here, done in Forge, but an inline [completion::]
            blocks the date → the inline field is removed and the
            line is checked off with Forge's ✅ date.
         2. Checked [x] here, RETIRED in Forge, line in a metadata
            file → cancelled [-] with ❌ <retirement date>; ✅ and
            inline [completion::] removed; date/month/week tags
            dropped like any retired line.
         3. Deleted in Forge, still open here → cancelled [-] with
            ❌ <deletion date>. The line is kept.
       Never touched: duplicate ids, multi-🆔 lines, no-matching-
       record lines, and done-here/open-in-Forge for any task that is
       not retired. A line whose id appears more than once is never
       fixed. Preview shows every fix first, on the same code path.
   ───────────────────────────────────────────────────────────── */

const SETTINGS_VERSION = 2;

const DEFAULT_SETTINGS = {
  syncUrl: 'https://raw.githubusercontent.com/Lightbearer77/Forge/main/forge-sync.json',
  token: '',
  excludeFolders: 'Archive, Templates, .trash',
  dryRun: true,
  syncMetadata: true,
  syncNames: true,
  metadataFiles: 'Tasks/Master Priority List, Tasks/Master Milestones',
  insertMissing: false,
  insertFile: 'Tasks/Master Priority List',
  fixWarnings: false,
  settingsVersion: SETTINGS_VERSION,
};

const RAW_URL = /^https:\/\/raw\.githubusercontent\.com\/([^/]+)\/([^/]+)\/(?:refs\/heads\/)?([^/]+)\/([^?#]+)/;

// Where to read from and what to send. With a token, a GitHub raw URL is read
// through the Contents API (works on a private repo). The token is only ever
// sent to api.github.com.
const syncRequest = (syncUrl, token) => {
  const url = String(syncUrl || '').trim();
  const auth = String(token || '').trim();
  const bust = (u) => `${u}${u.includes('?') ? '&' : '?'}t=${Date.now()}`;
  const raw = RAW_URL.exec(url);
  const api = raw
    ? `https://api.github.com/repos/${raw[1]}/${raw[2]}/contents/${raw[4]}?ref=${raw[3]}`
    : url.startsWith('https://api.github.com/') ? url : '';
  if (!auth || !api) return { url: bust(url), headers: {}, signedIn: false };
  return {
    url: bust(api),
    headers: { Authorization: `token ${auth}`, Accept: 'application/vnd.github.raw+json' },
    signedIn: true,
  };
};

const TASK_LINE = /^(\s*(?:[-*+])\s+\[)([ xX\-])(\]\s*)(.*)$/;
const ID_TAG = /🆔\s*([A-Za-z0-9_\-]+)/;
const ID_TAG_ALL = /🆔/g;
const DONE_MARKER = /✅\s*\d{4}-\d{2}-\d{2}/;
const CANCEL_DATE = /\s*❌\s*\d{4}-\d{2}-\d{2}/;
const INLINE_COMPLETION = /\[completion::\s*[^\]]*\]/;
const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/;

// First whitespace before any managed/structural token = end of the task name.
// (A bare "#3" inside a name is not a token, so names like "scan #3" survive.)
const NAME_END =
  /\s(?=\[due::|`due::|#(?:Q[1-4]|M\d{2}|W\d{2}|MSW?\d+|High|Mid|Low|G[1-4]|L[1-6])\b|🆔|✅|❌)/;

const TASK_MANAGED = /\s*(?:\[due::[^\]]*\]|#Q[1-4]\b|#M\d{2}\b|#W\d{2}\b|#(?:High|Mid|Low)\b|#G[1-4]\b)/g;
const MS_MANAGED = /\s*(?:`due::[^`]*`|\(@\d{4}-\d{2}-\d{2}\)|#MS\d+\b|#MSW\d+\b|#G[1-4]\b)/g;

const PLACEHOLDER = '\u0001';

const localISO = (d) => {
  const p = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
};
const todayISO = () => localISO(new Date());
// Forge timestamps are ms since epoch. Returns local YYYY-MM-DD, or null when unusable.
const isoOfMs = (ms) => {
  const n = Number(ms);
  return Number.isFinite(n) && n > 0 ? localISO(new Date(n)) : null;
};

/* ── Greek calendar: thirteen 28-day months, Planning Day (Dec 31) = Nu ── */

const greekMonthOf = (d = new Date()) => {
  const start = new Date(d.getFullYear(), 0, 1);
  const doy = Math.floor((new Date(d.getFullYear(), d.getMonth(), d.getDate()) - start) / 86400000) + 1;
  return Math.min(13, Math.floor((doy - 1) / 28) + 1);
};

// Derive Greek month / ISO week tags from a YYYY-MM-DD date (UTC math, no timezone drift).
const parseISO = (iso) => {
  const [y, m, d] = iso.split('-').map(Number);
  return new Date(Date.UTC(y, m - 1, d));
};
const greekMonthTagOf = (iso) => {
  const dt = parseISO(iso);
  const doy = Math.floor((dt - Date.UTC(dt.getUTCFullYear(), 0, 1)) / 86400000) + 1;
  return `M${String(Math.min(13, Math.floor((doy - 1) / 28) + 1)).padStart(2, '0')}`;
};
const isoWeekTagOf = (iso) => {
  const dt = parseISO(iso);
  const day = dt.getUTCDay() || 7; // Mon=1..Sun=7
  dt.setUTCDate(dt.getUTCDate() + 4 - day); // Thursday of this ISO week
  const week = Math.ceil(((dt - Date.UTC(dt.getUTCFullYear(), 0, 1)) / 86400000 + 1) / 7);
  return `W${String(week).padStart(2, '0')}`;
};

const monthNum = (m) => parseInt(String(m || '').replace(/\D/g, ''), 10) || 0;

/* ── Pure line rewriting (exported for tests) ── */

function splitName(body) {
  const m = NAME_END.exec(body);
  return m ? [body.slice(0, m.index), body.slice(m.index)] : [body, ''];
}

// Replace every managed token in `rest` with one canonical segment, placed where
// the first managed token stood (or just before 🆔 when the line had none).
function applyManaged(rest, managedRe, segment) {
  let seen = false;
  let out = rest.replace(managedRe, () => {
    if (!seen) {
      seen = true;
      return PLACEHOLDER;
    }
    return '';
  });
  if (seen) return out.replace(PLACEHOLDER, segment ? ' ' + segment : '');
  if (!segment) return out;
  if (/🆔/.test(out)) return out.replace(/\s*🆔/, ' ' + segment + ' 🆔');
  return out + ' ' + segment;
}

function taskSegment(rec, retired) {
  const p = [];
  // Month/week tags exist only for dated tasks: a task with no due date is on hold
  // or backlog, and a stale month left on it would count toward that month's stats.
  // Forge fields win when set; blanks are derived from the due date.
  const dated = !retired && !!rec.dueDate;
  if (dated) p.push(`[due:: ${rec.dueDate}]`);
  if (dated) {
    const mn = monthNum(rec.month) || monthNum(greekMonthTagOf(rec.dueDate));
    p.push(`#Q${Math.min(4, Math.ceil(mn / 3))}`);
    p.push(`#M${String(mn).padStart(2, '0')}`);
    const wk = /^W\d{2}$/.test(rec.week || '') ? rec.week : isoWeekTagOf(rec.dueDate);
    p.push(`#${wk}`);
  }
  if (['High', 'Mid', 'Low'].includes(rec.priority)) p.push(`#${rec.priority}`);
  if (/^G[1-4]$/.test(rec.goal || '')) p.push(`#${rec.goal}`);
  return p.join(' ');
}

function msSegment(rec) {
  const p = [];
  if (rec.dueDate) {
    p.push('`due:: ' + rec.dueDate + '`');
    p.push(`(@${rec.dueDate})`);
  }
  if (rec.msTag) p.push('#' + rec.msTag);
  if (rec.msWeek) p.push('#' + rec.msWeek);
  if (/^G[1-4]$/.test(rec.goal || '')) p.push(`#${rec.goal}`);
  return p.join(' ');
}

const managedOf = (rest, re) => (rest.match(re) || []).map((s) => s.trim()).join(' ');

/**
 * Compute the desired state of one open/cancelled line.
 * Returns { after, changes[] } — `after` equals the input line when nothing differs.
 */
function rewriteLine(line, rec, kind, opts = {}) {
  const m = TASK_LINE.exec(line);
  if (!m) return { after: line, changes: [] };
  const [, prefix, marker, close, body] = m;

  const retired = kind === 'task' && rec.status === 'retired';
  const [name, rest] = splitName(body);
  const managedRe = kind === 'milestone' ? MS_MANAGED : TASK_MANAGED;
  const segment = kind === 'milestone' ? msSegment(rec) : taskSegment(rec, retired);

  const changes = [];

  let newName = name;
  const forgeName = String(rec.name || '').trim();
  // A vault-only *(annotation)* after the name is yours; it only counts as a rename
  // when the name itself differs.
  const bare = (x) => x.replace(/\s*\*\([^)]*\)\*/g, '').replace(/\s+/g, ' ').trim();
  if (opts.syncNames !== false && forgeName && bare(name) !== bare(forgeName)) {
    newName = forgeName;
    changes.push(`name: “${name.trim().slice(0, 60)}” → “${forgeName.slice(0, 60)}”`);
  }

  let newRest = applyManaged(rest, managedRe, segment);

  const oldSeg = managedOf(rest, managedRe);
  if (oldSeg !== segment) changes.push(`${oldSeg || '∅'} → ${segment || '∅'}`);

  let newMarker = marker;
  if (kind === 'task') {
    if (retired) {
      newMarker = '-';
      if (!CANCEL_DATE.test(newRest) && ISO_DATE.test(rec.flagDate || '')) newRest += ` ❌ ${rec.flagDate}`;
    } else if (marker === '-') {
      newMarker = ' ';
      newRest = newRest.replace(CANCEL_DATE, '');
    }
    if (newMarker !== marker) changes.push(retired ? 'retired → cancelled [-]' : 'un-retired → reopened');
  }

  const after = `${prefix}${newMarker}${close}${newName}${newRest}`;
  if (after === line) return { after: line, changes: [] };
  return { after, changes };
}

function formatTaskLine(rec) {
  const seg = taskSegment(rec, false);
  return `- [ ] ${rec.name}${seg ? ' ' + seg : ''} 🆔 ${rec.id}`;
}

function formatMilestoneLine(rec) {
  const seg = msSegment(rec);
  return `- [ ] ${rec.name}${seg ? ' ' + seg : ''} 🆔 ${rec.id}`;
}

/* ── Fix warnings (v0.5, opt-in) — pure line fixes ── */

const INLINE_COMPLETION_ALL = /\s*\[completion::\s*[^\]]*\]/g;
const DONE_MARKER_ALL = /\s*✅\s*\d{4}-\d{2}-\d{2}/g;

// Body of a task line with any inline [completion:: …] and ✅ date removed.
const withoutCompletion = (body) =>
  body.replace(INLINE_COMPLETION_ALL, '').replace(DONE_MARKER_ALL, '').replace(/\s+$/, '');

// Open line, done in Forge, blocked by an inline [completion::] → check it off with
// Forge's date. The inline field (and any stale ✅) is removed so the date cannot be overridden.
function completeLine(line, date) {
  const m = TASK_LINE.exec(line);
  if (!m || !ISO_DATE.test(date || '')) return null;
  return `${m[1]}x${m[3]}${withoutCompletion(m[4])} ✅ ${date}`;
}

// Any task line → cancelled `[-]` ending in ❌ date. ✅ and inline [completion::] are removed;
// an existing ❌ date is kept as it is. The line itself is never deleted.
function cancelLine(line, date) {
  const m = TASK_LINE.exec(line);
  if (!m || !ISO_DATE.test(date || '')) return null;
  let body = withoutCompletion(m[4]);
  if (!CANCEL_DATE.test(body)) body += ` ❌ ${date}`;
  return `${m[1]}-${m[3]}${body}`;
}

// Checked line whose Forge record is retired: cancel it, then (metadata files only)
// run the normal retired rewrite so date/month/week tags drop like any retired line.
function retireLine(line, rec, date, opts = {}) {
  const cancelled = cancelLine(line, date);
  if (cancelled === null) return null;
  if (!opts.tidy) return cancelled;
  return rewriteLine(cancelled, rec, 'task', { syncNames: opts.syncNames }).after;
}

/* ── Insert missing task lines (v0.4, opt-in) ── */

// "## Nu — Dec 3 – Dec 30, 2026 (#M13)" — exactly one month tag at the end of an H2.
// A combined heading such as "## Alpha – Beta 2027 (#M01 – #M02)" deliberately does not match.
const MONTH_HEADING = /^##\s+.*\(#M(\d{2})\)\s*$/;
const escapeRe = (str) => str.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

// Where would a line for `rec` go? Pure. Returns { index, where } or { reason }.
// Rule: under the H2 whose tag is the task's Greek month, in the H3 for its goal,
// after the last non-blank line of that goal block (right after the heading if empty).
function locateInsertion(lines, rec) {
  if (!rec.dueDate) return { reason: 'no due date (backlog placement is a manual call)' };
  const mn = monthNum(rec.month) || monthNum(greekMonthTagOf(rec.dueDate));
  if (!mn) return { reason: 'no month' };
  if (!/^G[1-4]$/.test(rec.goal || '')) return { reason: 'no goal' };
  const tag = '#M' + String(mn).padStart(2, '0');

  const months = [];
  lines.forEach((l, i) => {
    const m = MONTH_HEADING.exec(l);
    if (m && parseInt(m[1], 10) === mn) months.push(i);
  });
  if (months.length === 0) return { reason: `no month heading for ${tag}` };
  if (months.length > 1) return { reason: `more than one month heading for ${tag}` };
  const mStart = months[0];
  let mEnd = lines.length;
  for (let i = mStart + 1; i < lines.length; i++) {
    if (/^#{1,2}\s/.test(lines[i])) { mEnd = i; break; }
  }

  const goalRe = new RegExp('^###\\s+' + rec.goal + '\\b');
  const goals = [];
  for (let i = mStart + 1; i < mEnd; i++) if (goalRe.test(lines[i])) goals.push(i);
  if (goals.length === 0) return { reason: `no ${rec.goal} heading under ${tag}` };
  if (goals.length > 1) return { reason: `more than one ${rec.goal} heading under ${tag}` };
  const gStart = goals[0];
  let gEnd = mEnd;
  for (let i = gStart + 1; i < mEnd; i++) {
    if (/^#{1,3}\s/.test(lines[i])) { gEnd = i; break; }
  }

  let index = gStart + 1;
  for (let i = gEnd - 1; i > gStart; i--) {
    if (lines[i].trim() !== '') { index = i + 1; break; }
  }
  const monthLabel = lines[mStart].replace(/^##\s+/, '').replace(/\s*\(#M\d{2}\)\s*$/, '');
  return { index, where: `${monthLabel} › ${rec.goal}` };
}

// Insert one formatted task line per record. Pure: returns the new text plus what
// went in and what was skipped (with the reason). An id that already appears anywhere
// in the text is never inserted again, so running twice is harmless.
function insertLines(data, recs) {
  const lines = data.split('\n');
  const inserted = [];
  const skipped = [];
  for (const rec of recs) {
    const present = new RegExp('🆔\\s*' + escapeRe(String(rec.id)) + '(?![A-Za-z0-9_\\-])');
    if (lines.some((l) => present.test(l))) {
      skipped.push({ rec, reason: 'id already appears in the file' });
      continue;
    }
    const loc = locateInsertion(lines, rec);
    if (loc.reason) {
      skipped.push({ rec, reason: loc.reason });
      continue;
    }
    const line = formatTaskLine(rec);
    lines.splice(loc.index, 0, line);
    inserted.push({ rec, line, where: loc.where });
  }
  return { data: lines.join('\n'), inserted, skipped };
}

/* ── Plugin ── */

class ForgeSyncPlugin extends Plugin {
  async onload() {
    const saved = (await this.loadData()) || {};
    this.settings = Object.assign({}, DEFAULT_SETTINGS, saved);
    // v0.2 rewrites far more than completions. Anyone upgrading from an older
    // saved config gets Preview mode forced back on once, so the first run is a report.
    if ((saved.settingsVersion || 1) < SETTINGS_VERSION) {
      this.settings.dryRun = true;
      this.settings.settingsVersion = SETTINGS_VERSION;
      await this.saveSettings();
    }

    this.addRibbonIcon('hammer', 'Pull from Forge', () => this.run());

    this.addCommand({
      id: 'pull-from-forge',
      name: 'Pull from Forge (completions + metadata)',
      callback: () => this.run(),
    });

    this.addSettingTab(new ForgeSyncSettingTab(this.app, this));
  }

  async saveSettings() {
    await this.saveData(this.settings);
  }

  /* ── Remote state ── */

  async fetchSyncFile() {
    const url = this.settings.syncUrl.trim();
    if (!url) throw new Error('No sync URL set. Open Forge Sync settings.');

    const req = syncRequest(url, this.settings.token);
    const res = await requestUrl({ url: req.url, method: 'GET', headers: req.headers, throw: false });

    if (req.signedIn && (res.status === 401 || res.status === 403)) {
      throw new Error(`GitHub refused the token (HTTP ${res.status}). Check it in Forge Sync settings.`);
    }
    if (res.status === 404) {
      throw new Error(req.signedIn
        ? 'forge-sync.json not found. The token may not have access to the Forge repo.'
        : 'forge-sync.json not found. If the repo is private, add a token in Forge Sync settings.');
    }
    if (res.status !== 200) throw new Error(`Fetch failed: HTTP ${res.status}`);

    let json;
    try {
      json = typeof res.json === 'object' ? res.json : JSON.parse(res.text);
    } catch (e) {
      throw new Error('Sync file is not valid JSON.');
    }
    if (json.version !== 1) throw new Error(`Unsupported sync file version: ${json.version}`);
    return json;
  }

  /* ── Index Forge records by id. Returns { byId, kindById } ── */

  indexForge(json) {
    const byId = new Map();
    const kindById = new Map();
    const tombstones = new Set(); // ids deleted in Forge
    const tombstoneAt = new Map(); // id → latest tombstone updatedAt (ms)
    const sources = [
      ['task', json.tasks],
      ['milestone', json.milestones],
      ['rune', json.runes],
    ];
    for (const [kind, collection] of sources) {
      if (!Array.isArray(collection)) continue;
      for (const rec of collection) {
        if (!rec || !rec.id) continue;
        if (rec.deleted) {
          const id = String(rec.id);
          tombstones.add(id);
          const at = Number(rec.updatedAt) || 0;
          if (at > (tombstoneAt.get(id) || 0)) tombstoneAt.set(id, at);
          continue;
        }
        byId.set(String(rec.id), rec);
        kindById.set(String(rec.id), kind);
      }
    }
    // A live record always wins over a tombstone with the same id.
    for (const id of byId.keys()) {
      tombstones.delete(id);
      tombstoneAt.delete(id);
    }
    return { byId, kindById, tombstones, tombstoneAt };
  }

  /* ── Vault scan ── */

  isExcluded(path) {
    const parts = this.settings.excludeFolders
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean);
    return parts.some((p) => path === p || path.startsWith(p + '/') || path.includes('/' + p + '/'));
  }

  isMetadataFile(path) {
    const bare = path.replace(/\.md$/i, '');
    return this.settings.metadataFiles
      .split(',')
      .map((s) => s.trim().replace(/\.md$/i, ''))
      .filter(Boolean)
      .some((p) => bare === p);
  }

  async scanVault() {
    const files = this.app.vault.getMarkdownFiles().filter((f) => !this.isExcluded(f.path));
    const hits = [];

    for (const file of files) {
      const content = await this.app.vault.cachedRead(file);
      const lines = content.split('\n');
      for (let i = 0; i < lines.length; i++) {
        const m = TASK_LINE.exec(lines[i]);
        if (!m) continue;
        const body = m[4];
        const idm = ID_TAG.exec(body);
        if (!idm) continue;
        hits.push({
          file,
          lineNo: i,
          id: idm[1],
          marker: m[2],
          state: m[2] === '-' ? 'cancelled' : m[2] === ' ' ? 'open' : 'done',
          idCount: (body.match(ID_TAG_ALL) || []).length,
          line: lines[i],
          text: body,
        });
      }
    }
    return hits;
  }

  /* ── Plan ── */

  buildPlan(hits, index, now = new Date()) {
    const { byId: forgeById, kindById } = index;
    const tombstones = index.tombstones || new Set();
    const tombstoneAt = index.tombstoneAt || new Map();
    const fix = !!this.settings.fixWarnings;
    const counts = new Map();
    const metaCounts = new Map(); // duplicates that matter for metadata: within the metadata files only
    for (const h of hits) {
      counts.set(h.id, (counts.get(h.id) || 0) + 1);
      if (this.isMetadataFile(h.file.path)) metaCounts.set(h.id, (metaCounts.get(h.id) || 0) + 1);
    }

    const plan = {
      toApply: [], // completion check-offs
      toUpdate: [], // metadata rewrites
      toFix: [], // v0.5 warning fixes (only when "Fix warnings" is on)
      duplicates: [],
      ambiguous: [],
      conflicts: [],
      vaultAhead: [],
      unmatched: [],
      deletedOpen: [],
      missing: { tasks: [], milestones: [] },
      alreadyInSync: 0,
    };

    for (const h of hits) {
      const rec = forgeById.get(h.id);

      if (!rec) {
        if (tombstones.has(h.id)) {
          // Deleted in Forge. A cancelled/done line is consistent; an open one needs a look.
          if (h.state !== 'open') {
            plan.alreadyInSync++;
          } else {
            // Fix: cancel the line (kept, never deleted). Skipped when the id is not unique
            // on this scan or the line carries two 🆔 — those stay a report.
            const date = isoOfMs(tombstoneAt.get(h.id)) || localISO(now);
            const after = fix && counts.get(h.id) === 1 && h.idCount === 1 ? cancelLine(h.line, date) : null;
            if (after && after !== h.line) {
              plan.toFix.push({ ...h, fix: 'deleted', before: h.line, after, note: `deleted in Forge → cancelled [-] ❌ ${date}` });
            } else {
              plan.deletedOpen.push(h);
            }
          }
        } else {
          plan.unmatched.push(h);
        }
        continue;
      }

      const forgeDone = !!rec.completed;

      if (h.state === 'done') {
        if (forgeDone) {
          plan.alreadyInSync++;
        } else if (
          // Fix: Forge says retired (not done, not missed). Only for a unique line in a metadata
          // file — checked lines elsewhere (daily notes, logs) are history and stay a report.
          fix &&
          kindById.get(h.id) === 'task' &&
          rec.status === 'retired' &&
          counts.get(h.id) === 1 &&
          h.idCount === 1 &&
          this.isMetadataFile(h.file.path)
        ) {
          const date = ISO_DATE.test(rec.flagDate || '') ? rec.flagDate : localISO(now);
          const after = retireLine(h.line, rec, date, { tidy: this.settings.syncMetadata, syncNames: this.settings.syncNames });
          if (after && after !== h.line) {
            plan.toFix.push({ ...h, fix: 'retired', before: h.line, after, note: `retired in Forge → checked [x] becomes cancelled [-] ❌ ${date}` });
          } else {
            plan.vaultAhead.push(h);
          }
        } else {
          plan.vaultAhead.push(h);
        }
        continue;
      }

      if (h.state === 'cancelled' && forgeDone) {
        plan.alreadyInSync++;
        continue;
      }

      // Open here, done in Forge — a candidate completion write.
      if (h.state === 'open' && forgeDone) {
        if (counts.get(h.id) > 1) {
          plan.duplicates.push(h);
          continue;
        }
        if (INLINE_COMPLETION.test(h.text)) {
          const cdate = ISO_DATE.test(rec.completedAt || '') ? rec.completedAt : localISO(now);
          const after = fix && h.idCount === 1 ? completeLine(h.line, cdate) : null;
          if (after) {
            plan.toFix.push({ ...h, fix: 'completion', before: h.line, after, note: `inline [completion::] removed → ✅ ${cdate}` });
          } else {
            plan.conflicts.push(h);
          }
          continue;
        }
        const date = ISO_DATE.test(rec.completedAt || '') ? rec.completedAt : todayISO();
        const m = TASK_LINE.exec(h.line);
        let body = m[4].replace(/\s+$/, '');
        if (!DONE_MARKER.test(body)) body += ` ✅ ${date}`;
        plan.toApply.push({ ...h, date, before: h.line, after: `${m[1]}x${m[3]}${body}` });
        continue;
      }

      // Open/cancelled here, not done in Forge — metadata candidate.
      const kind = kindById.get(h.id);
      const eligible =
        this.settings.syncMetadata &&
        (kind === 'task' || kind === 'milestone') &&
        this.isMetadataFile(h.file.path);

      if (!eligible) {
        plan.alreadyInSync++;
        continue;
      }
      if (metaCounts.get(h.id) > 1) {
        plan.duplicates.push(h);
        continue;
      }
      if (h.idCount > 1) {
        plan.ambiguous.push(h);
        continue;
      }

      const { after, changes } = rewriteLine(h.line, rec, kind, { syncNames: this.settings.syncNames });
      if (after === h.line) {
        plan.alreadyInSync++;
      } else {
        plan.toUpdate.push({ ...h, kind, before: h.line, after, changes });
      }
    }

    // Forge items with no line in the metadata files (current Greek month onward).
    if (this.settings.syncMetadata) {
      const present = new Set(hits.filter((h) => this.isMetadataFile(h.file.path)).map((h) => h.id));
      const cur = greekMonthOf(now);
      for (const [id, rec] of forgeById) {
        const kind = kindById.get(id);
        if (present.has(id) || rec.completed) continue;
        const mn = monthNum(rec.month) || (rec.dueDate ? monthNum(greekMonthTagOf(rec.dueDate)) : 0);
        if (!mn || mn < cur) continue;
        if (kind === 'task' && rec.status !== 'retired') plan.missing.tasks.push(rec);
        else if (kind === 'milestone') plan.missing.milestones.push(rec);
      }
      const byDue = (a, b) => (a.dueDate || '9999').localeCompare(b.dueDate || '9999') || a.id.localeCompare(b.id);
      plan.missing.tasks.sort(byDue);
      plan.missing.milestones.sort(byDue);
    }

    return plan;
  }

  /* ── Insert missing lines (opt-in) ── */

  findInsertFile() {
    const raw = String(this.settings.insertFile || '').trim().replace(/\.md$/i, '');
    if (!raw) return null;
    const f = this.app.vault.getAbstractFileByPath(raw + '.md');
    // Only a metadata file: "missing" is judged against those, so a line put anywhere
    // else would be reported missing again on every pull.
    return f && f.extension === 'md' && this.isMetadataFile(f.path) ? f : null;
  }

  // Split plan.missing.tasks into lines we can place (plan.toInsert) and the rest
  // (stay in plan.missing.tasks, shown as paste-ready lines). Uses the same
  // insertLines() the write uses, so Preview shows exactly what will happen.
  async planInserts(plan) {
    plan.toInsert = [];
    plan.insertFile = null;
    plan.insertNote = '';
    if (!this.settings.insertMissing || !plan.missing.tasks.length) return;
    const file = this.findInsertFile();
    if (!file) {
      plan.insertNote = `Insert is on, but “${this.settings.insertFile}” is not a metadata file in the vault, so nothing was placed.`;
      return;
    }
    const data = await this.app.vault.cachedRead(file);
    const { inserted } = insertLines(data, plan.missing.tasks);
    plan.insertFile = file;
    plan.toInsert = inserted;
    const placed = new Set(inserted.map((i) => i.rec.id));
    plan.missing.tasks = plan.missing.tasks.filter((r) => !placed.has(r.id));
  }

  /* ── Write ── */

  async applyPlan(plan) {
    const byFile = new Map();
    for (const item of [...plan.toApply, ...plan.toUpdate, ...(plan.toFix || [])]) {
      if (!byFile.has(item.file.path)) byFile.set(item.file.path, { file: item.file, items: [] });
      byFile.get(item.file.path).items.push(item);
    }

    const result = { completed: 0, updated: 0, fixed: 0, stale: 0, inserted: 0, insertSkipped: 0 };

    for (const { file, items } of byFile.values()) {
      await this.app.vault.process(file, (data) => {
        const lines = data.split('\n');
        for (const it of items) {
          // Re-verify: the line must be exactly what we planned against.
          if (lines[it.lineNo] !== it.before) {
            result.stale++;
            continue;
          }
          lines[it.lineNo] = it.after;
          if (it.fix) result.fixed++;
          else if (it.date) result.completed++;
          else result.updated++;
        }
        return lines.join('\n');
      });
    }

    // Inserts go last: they shift line numbers, and every edit above is by line number.
    if (plan.toInsert && plan.toInsert.length && plan.insertFile) {
      await this.app.vault.process(plan.insertFile, (data) => {
        const r = insertLines(data, plan.toInsert.map((i) => i.rec));
        result.inserted += r.inserted.length;
        result.insertSkipped += r.skipped.length;
        return r.data;
      });
    }

    return result;
  }

  /* ── Entry point ── */

  async run() {
    const notice = new Notice('Forge Sync: fetching…', 0);
    try {
      const json = await this.fetchSyncFile();
      const index = this.indexForge(json);
      const hits = await this.scanVault();
      const plan = this.buildPlan(hits, index);
      await this.planInserts(plan);

      let result = { completed: 0, updated: 0, fixed: 0, stale: 0, inserted: 0, insertSkipped: 0 };
      if (!this.settings.dryRun) {
        result = await this.applyPlan(plan);
      }

      notice.hide();
      new ForgeReportModal(this.app, {
        plan,
        result,
        dryRun: this.settings.dryRun,
        insertMissing: this.settings.insertMissing,
        fixWarnings: this.settings.fixWarnings,
        scanned: hits.length,
        lastUpdated: json.lastUpdated,
        updatedBy: json.updatedBy,
      }).open();
    } catch (err) {
      notice.hide();
      new Notice(`Forge Sync: ${err.message}`, 8000);
      console.error('[forge-sync]', err);
    }
  }
}

module.exports = ForgeSyncPlugin;
// Exposed for the test suite; Obsidian ignores extra properties.
module.exports._internals = { syncRequest,
  TASK_LINE,
  splitName,
  applyManaged,
  taskSegment,
  msSegment,
  rewriteLine,
  formatTaskLine,
  formatMilestoneLine,
  locateInsertion,
  insertLines,
  completeLine,
  cancelLine,
  retireLine,
  isoOfMs,
  greekMonthOf,
  greekMonthTagOf,
  isoWeekTagOf,
  DEFAULT_SETTINGS,
};

/* ─────────────────────────────────────────────────────────────
   Report
   ───────────────────────────────────────────────────────────── */

class ForgeReportModal extends Modal {
  constructor(app, data) {
    super(app);
    this.data = data;
  }

  onOpen() {
    const { contentEl } = this;
    const { plan, result, dryRun, insertMissing, scanned, lastUpdated, updatedBy } = this.data;

    contentEl.createEl('h2', { text: dryRun ? 'Forge Sync — preview' : 'Forge Sync — applied' });

    const meta = contentEl.createEl('p');
    meta.style.opacity = '0.7';
    meta.style.fontSize = '0.85em';
    meta.setText(
      `${scanned} tagged lines scanned · sync file updated ${lastUpdated || 'unknown'} by ${updatedBy || 'unknown'}`
    );

    const banner = contentEl.createEl('p');
    banner.style.fontWeight = '600';
    if (dryRun) {
      const ins = (plan.toInsert || []).length ? `, ${plan.toInsert.length} would be inserted` : '';
      const fx = (plan.toFix || []).length ? `, ${plan.toFix.length} warning(s) would be fixed` : '';
      banner.setText(
        `Preview only — nothing was written. ${plan.toApply.length} line(s) would be checked off, ${plan.toUpdate.length} would be updated${ins}${fx}. Turn off Preview mode in settings to apply.`
      );
    } else {
      const stale = result.stale ? ` ${result.stale} line(s) changed since the scan and were skipped — run again.` : '';
      const ins = result.inserted ? `, ${result.inserted} inserted` : '';
      const insSkip = result.insertSkipped ? ` ${result.insertSkipped} insert(s) skipped because the file changed since the scan — run again.` : '';
      const fx = result.fixed ? `, ${result.fixed} warning(s) fixed` : '';
      banner.setText(`${result.completed} line(s) checked off, ${result.updated} updated${ins}${fx}.${stale}${insSkip}`);
    }
    if (plan.insertNote) {
      const note = contentEl.createEl('p');
      note.style.fontSize = '0.85em';
      note.setText(plan.insertNote);
    }

    const MAX = 60;
    const section = (title, items, render) => {
      if (!items.length) return;
      contentEl.createEl('h3', { text: `${title} (${items.length})` });
      const ul = contentEl.createEl('ul');
      ul.style.fontSize = '0.9em';
      for (const it of items.slice(0, MAX)) {
        ul.createEl('li', { text: render(it) });
      }
      if (items.length > MAX) {
        ul.createEl('li', { text: `…and ${items.length - MAX} more` });
      }
    };

    const label = (it) => {
      const name = it.text.replace(ID_TAG, '').replace(/#\S+/g, '').trim();
      return `${it.id} — ${name.slice(0, 70)} (${it.file.basename})`;
    };

    section(dryRun ? 'Would check off' : 'Checked off', plan.toApply, (it) => `${label(it)} → ✅ ${it.date}`);

    section(
      dryRun ? 'Would update from Forge' : 'Updated from Forge',
      plan.toUpdate,
      (it) => `${it.id} · ${it.changes.join(' · ')}`
    );

    section(
      dryRun ? 'Would fix' : 'Fixed',
      plan.toFix || [],
      (it) => `${label(it)} · ${it.note}`
    );

    section(
      dryRun ? 'Would insert into Master Priority List' : 'Inserted into Master Priority List',
      plan.toInsert || [],
      (it) => `${it.rec.id} — ${String(it.rec.name).slice(0, 60)} → ${it.where}`
    );

    section(
      'Skipped — same ID on multiple lines',
      plan.duplicates,
      (it) => `${label(it)} · line ${it.lineNo + 1}`
    );

    section(
      'Skipped — more than one 🆔 on the line',
      plan.ambiguous,
      (it) => `${label(it)} · line ${it.lineNo + 1}`
    );

    section(
      'Skipped — inline [completion::] would override the date',
      plan.conflicts,
      label
    );

    section(
      'Done here, still open in Forge — fix in Forge',
      plan.vaultAhead,
      label
    );

    section('Deleted in Forge, still open here — cancel or delete the line', plan.deletedOpen, label);

    section('No matching Forge record', plan.unmatched, label);

    this.missingBlock(
      'Master Priority List',
      plan.missing.tasks,
      formatTaskLine,
      insertMissing
        ? 'These could not be placed automatically (no due date, or no matching month/goal heading). Paste them under the right heading.'
        : 'Paste these under the right goal heading. Turn on “Insert missing lines” in settings to have the plugin place them.'
    );
    this.missingBlock(
      'Master Milestones',
      plan.missing.milestones,
      formatMilestoneLine,
      'Paste these under the right heading. The plugin only inserts tasks, never milestones.'
    );

    const footer = contentEl.createEl('p');
    footer.style.opacity = '0.7';
    footer.style.fontSize = '0.85em';
    footer.setText(`${plan.alreadyInSync} line(s) already in sync.`);
  }

  missingBlock(fileName, recs, fmt, note) {
    if (!recs.length) return;
    const { contentEl } = this;
    contentEl.createEl('h3', { text: `In Forge, not in ${fileName} (${recs.length})` });
    const p = contentEl.createEl('p');
    p.style.fontSize = '0.85em';
    p.style.opacity = '0.7';
    p.setText(note);

    const text = recs.map(fmt).join('\n');
    const ta = contentEl.createEl('textarea');
    ta.value = text;
    ta.readOnly = true;
    ta.style.width = '100%';
    ta.style.minHeight = '9em';
    ta.style.fontSize = '0.8em';

    const btn = contentEl.createEl('button', { text: 'Copy lines' });
    btn.addEventListener('click', async () => {
      try {
        await navigator.clipboard.writeText(text);
        new Notice(`Copied ${recs.length} line(s).`);
      } catch (e) {
        ta.select();
        new Notice('Select-all done — copy manually.');
      }
    });
  }

  onClose() {
    this.contentEl.empty();
  }
}

/* ─────────────────────────────────────────────────────────────
   Settings
   ───────────────────────────────────────────────────────────── */

class ForgeSyncSettingTab extends PluginSettingTab {
  constructor(app, plugin) {
    super(app, plugin);
    this.plugin = plugin;
  }

  display() {
    const { containerEl } = this;
    containerEl.empty();

    const toggle = (name, desc, key) =>
      new Setting(containerEl)
        .setName(name)
        .setDesc(desc)
        .addToggle((t) =>
          t.setValue(this.plugin.settings[key]).onChange(async (v) => {
            this.plugin.settings[key] = v;
            await this.plugin.saveSettings();
          })
        );

    const text = (name, desc, key) =>
      new Setting(containerEl)
        .setName(name)
        .setDesc(desc)
        .addText((t) =>
          t
            .setPlaceholder(DEFAULT_SETTINGS[key])
            .setValue(this.plugin.settings[key])
            .onChange(async (v) => {
              this.plugin.settings[key] = v;
              await this.plugin.saveSettings();
            })
        );

    toggle(
      'Preview mode',
      'Show what would change without writing to any file. Leave on until a preview looks right.',
      'dryRun'
    );
    toggle(
      'Sync metadata',
      'Rewrite due dates, month/week tags, priority, goal and retired state on open lines in the metadata files. Off = completions only.',
      'syncMetadata'
    );
    toggle(
      'Sync task names',
      'Also rewrite the task name from Forge. Turn off if you keep your own wording or notes in the name part of a line.',
      'syncNames'
    );
    toggle(
      'Insert missing lines',
      'Add Forge tasks that have no line yet to the file below, at the end of the matching goal block under the matching Greek-month heading. Respects Preview mode. Anything it cannot place stays on the paste list.',
      'insertMissing'
    );
    toggle(
      'Fix warnings',
      'Resolve three warning types automatically: an inline [completion::] blocking a Forge completion (field removed, ✅ date applied); a checked line that Forge has retired in a metadata file (becomes [-] with ❌ date); an open line deleted in Forge (becomes [-] with ❌ date). Duplicates, multi-🆔 lines, unmatched ids and other done-here/open-in-Forge lines are never touched. Respects Preview mode.',
      'fixWarnings'
    );
    text(
      'Insert into file',
      'Vault path (no .md) of the task list to insert into. Must be one of the metadata files.',
      'insertFile'
    );
    text(
      'Metadata files',
      'Comma-separated vault paths (no .md) where metadata is rewritten. Completions apply everywhere.',
      'metadataFiles'
    );
    text('Sync file URL', 'Raw URL of forge-sync.json.', 'syncUrl');
    new Setting(containerEl)
      .setName('GitHub token (read-only)')
      .setDesc('Fine-grained, Forge repo only, Contents: read-only. Needed once the repo is private. ' +
        'The vault Forge lists read it from here too. Stored in plain text on this device.')
      .addText((t) => {
        t.inputEl.type = 'password';
        t.setPlaceholder('github_pat_…')
          .setValue(this.plugin.settings.token)
          .onChange(async (v) => {
            this.plugin.settings.token = v.trim();
            await this.plugin.saveSettings();
          });
      });
    text(
      'Skip folders',
      'Comma-separated folder names to leave untouched, so archived copies never get rewritten.',
      'excludeFolders'
    );
  }
}
