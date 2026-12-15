# forge-sync-obsidian
Obsidian plugin: pulls task state from `forge-sync.json` (The Forge) and applies it to vault task lines matched by Tasks-plugin ID (`🆔`). One-way, Forge → Obsidian.

## What it does (v0.2, plus v0.4 and v0.5 below)
- **Completions** (any note): open here + done in Forge → checked off with `✅ date`.
- **Metadata** (only the files in *Metadata files*, default Master Priority List + Master Milestones): open lines are rewritten in place from Forge.
  - Tasks: name, `[due:: D]`, `#Qn #Mnn #Wnn`, `#High/#Mid/#Low`, `#Gn`. Month/week come from Forge, or are derived from the due date (Greek month, ISO week) when blank. No due date → date and month/week tags removed (on hold).
  - Retired tasks become `[-] … ❌ date` and lose date/month/week tags; un-retiring reopens them.
  - Milestones: name, `` `due:: D` (@D) ``, `#MSnn #MSWnn`, `#Gn`. `#Ln` is never touched.
  - Unmanaged text (🆔, notes, `*(annotations)*`, other tags) stays as-is. Done (`[x]`) lines are never rewritten.
- **Missing lines**: Forge tasks/milestones from the current Greek month onward with no line in the metadata files are listed with paste-ready lines and a Copy button. By default the plugin does not insert them; see *Insert missing lines* (v0.4) below. It never moves or deletes lines.
- **Deleted in Forge**: a vault line whose Forge record was deleted is fine if it is cancelled or done; if it is still open it is listed as "Deleted in Forge, still open here". True orphans (no Forge record at all) are listed as "No matching Forge record".
- **Skipped and reported**: same ID on several lines (within the metadata files), more than one `🆔` on a line, inline `[completion::]`, done-here/open-in-Forge, no matching Forge record. Three of these can be fixed automatically with *Fix warnings* (v0.5, below).

## Insert missing lines (v0.4, opt-in, off by default)
Turn on *Insert missing lines* and set *Insert into file* (default `Tasks/Master Priority List`, which must be one of the metadata files). On each pull, every missing **task** is added as one line:
- under the `##` heading whose single tag is the task's Greek month, e.g. `## Nu — Dec 3 – Dec 30, 2026 (#M13)`;
- inside the `###` block for the task's goal (`### G1 — …`);
- at the end of that block, after its last non-blank line (right under the heading if the block is empty). Order inside a block is not by due date: existing blocks are not sorted, and the Dataview queries sort for themselves.

It **never guesses**. A task stays on the paste list, with the reason shown, when it has no due date, when the month heading or the goal heading is missing or appears more than once, or when its id already appears anywhere in the file (also what makes a second pull harmless). A combined heading such as `## Alpha – Beta 2027 (#M01 – #M02)` is not a month heading, so 2027 tasks stay on the paste list until their own month heading exists. Milestones are never inserted.

Inserts are written last, in one atomic edit on the file's current text, after the line-number edits above. If the headings changed between the scan and the write, the insert is skipped and counted, and the next pull tries again. Preview mode lists exactly where each line would go, using the same code path as the write.

Preview mode is on by default — nothing is written until you turn it off in settings. A line that changed between scan and write is skipped, never overwritten.

## Fix warnings (v0.5, opt-in, off by default)
Turn on *Fix warnings* and the plugin resolves the three report types where Forge is authoritative and the fix is mechanical:

| Warning | Fix |
|---|---|
| Inline `[completion::]` blocks a Forge completion | The inline field (and any stale `✅`) is removed; the line is checked off with Forge's `✅ date`. |
| Checked `[x]` here, **retired** in Forge (metadata files only) | Becomes `[-]` with `❌ <retirement date>`; `✅` and inline `[completion::]` removed; date and month/week tags dropped like any retired line. |
| Deleted in Forge, still open here | Becomes `[-]` with `❌ <deletion date>` (today if Forge has no timestamp). The line is kept, never deleted. |

Never touched, always reported: the same ID on several lines, a line with more than one `🆔`, no matching Forge record, and done-here/open-in-Forge for any task that is not retired (that needs a decision in Forge, and this plugin does not write to Forge). A line whose id appears more than once on the scan is never fixed. A checked line outside the metadata files (a daily note, say) is history and is reported, not changed.

A fix is a one-way rewrite of that line, so Preview mode lists every one under "Would fix" first, using the same code path as the write. A line that changed between scan and write is skipped. A fixed line is stable: the next pull finds nothing left to do.

## Settings
Preview mode · Sync metadata · Sync task names · Insert missing lines · Fix warnings · Insert into file · Metadata files · Sync file URL · GitHub token · Skip folders

## Private repo (v0.3)
Paste a fine-grained GitHub token (Forge repo only, Contents: **read-only**) into *GitHub token*. The plugin then reads through the GitHub API. It is stored in plain text in this plugin's `data.json`, so keep the `.obsidian` config folder out of cloud sync and git.

## Tests
`node test/run-tests.js` (no dependencies).
