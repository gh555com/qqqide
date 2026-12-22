# dsecret — the dedicated secret-redaction console

**English** ｜ [简体中文](README.zh-CN.md)

> Exclusive to qqqide. The engine lives in [`server-app/core/secret-guard.js`](../../core/secret-guard.js); this directory is its **only handling surface**.

qqqide writes "raw-material context" to disk inside your project (full transcripts, bullets, timeline snapshots…). That is what makes everything searchable — and the price is that **plaintext secrets can land on disk too**: push that project to a public repository once and it is a leak.

`dsecret` is the last valve on that chain: **it acts only when you have switched it on and a file is about to be committed to git**, cleaning the secrets out of what is about to be committed; the rest of the time it does not exist at all.

- **Switch**: Settings → Advanced → "Assisted secret redaction" (`secret.maskHelp`, off by default)
- **Entry**: X-zone, gaea group tab `dsecret` (single instance) · the persistent reminder "go handle it" (with project focus relay)
- **Only handling surface**: this tab; the engine ships no second panel

## This directory

| File | Role |
|---|---|
| `dsecret.js` | goods registration (`qqqGaea.register`) + iframe relay (`dsecret:*` messages → `window.__qqqSecretGuard`) + event bridge |
| `dsecret-ui.html` | Console UI (iframe): pending queue / audit log / whitelist / ignore & exposure |
| `PROTOCOL.md` · `PROTOCOL.zh-CN.md` | Full message tables and lifecycle for iframe ↔ parent ↔ engine (English · 简体中文) |
| `README.md` · `README.zh-CN.md` | This document (English · 简体中文) |

## When it acts

No full-disk scanning. When the AI viewport's git badge polling emits a `qqq:git-dirty` event, the engine takes the raw `git status --porcelain` output and does a **rising-edge** check (if the text has not changed, skip), then walks the uncommitted files one by one:

1. Skip `_qqq/`, `_qqqvault/`, `.git/`; skip directory entries, files larger than 2MB, binary files;
2. Three-tier detection (next section) → hits;
3. Filter against the whitelist (file-level / value-level) and the 30-day value-level de-duplication (`state.json`);
4. **What can be automatic** (T1 × config/doc type × engine not stale × no unsaved editor changes) → rewritten to `***REDACTED***` on disk, passes the syntax gate, then the editor is told to do a clean refresh; staged files are also `git add`ed;
5. **Everything else goes to the collaborative queue** → persistent reminder + decided by a human in the console.

## Three-tier detection

| Tier | Test | Examples | Auto power |
|---|---|---|---|
| **T1 strong signature** | prefix + format double check | cloud AKs, code-hosting / payment / messaging platform tokens, PEM private key blocks, connection strings with credentials | **only** config/doc files are redacted automatically (prefix kept, e.g. `LTAI***REDACTED***`); source code only goes to the queue |
| **T2 strong label + high entropy** | a strong label such as `api_key` / `token` / `password` followed by a high-entropy value (length ≥ 12 and entropy ≥ 3.2) | `token: <random string>` | never automatic — always collaborative |
| **T3 weak signal** | broad labels (`key` / `code` / `session`…) or borderline entropy | `pwd: <short string>` | never automatic — persistent reminder + queue |

T1 auto-redaction file-type whitelist: `.env` / `.env.*`, plus `conf ini txt md yaml yml toml json cfg properties xml`. In source files (js / ts / py / html …) 99% of "secrets" are variable references, and real secrets belong in `.env` — so source code only ever goes to the collaborative queue.

**Value-shape filter** (a pre-filter shared by all three tiers): templates/variables (containing `$ % { } *`), URLs, paths, comments, leading brackets, function calls, property access chains, bare identifiers, ALL-CAPS enums, values containing a colon — all treated as not a secret.

## Safety valves

1. **T2 has no auto power** — every historical false positive came from T2 (expressions / property chains / bare identifiers), so it is always downgraded to collaborative.
2. **File-type split** — T1 auto-redaction only lands on config/doc files; source code only goes to the queue.
3. **Syntax gate** — both automatic and manual redaction pass a syntax check before writing (`.json` strict `JSON.parse`, `.js/.mjs/.cjs` via `new Function`). Failure → **nothing is written** (auto rollback) + everything moves to the queue + audit writes `GATE-FAIL`.
4. **Stale-engine self-check** — before every scan `fetch('core/secret-guard.js')` compares the rule version (`SG_VER`); mismatch → **zero auto-redaction** for this run (read-only collaborative), audit writes `STALE-ENGINE`.
5. **Editor gate** — the single rule: **skip only when there are unsaved changes**. A cleanly opened file is redacted as usual and then `notifyExternalWrite` does a clean refresh (cursor / scroll preserved); with unsaved changes → no disk write, downgraded into the collaborative queue marked `editor-dirty` (a rescan after saving applies it automatically; it never silently disappears).
6. **Off by default** — switching it off stops the listener and clears the queue; nothing is left behind.

## Console

Toolbar: project dropdown (each line carries that project's pending count + the `ALL (all projects)` aggregate) · mode (**Uncommitted** / **Full checkup**) · Scan · assisted-redaction switch (two-way sync with the same key in Settings).

| Tab | Contents |
|---|---|
| Pending queue | Auto-redaction results + T3 items awaiting a decision (per item: erase / keep / ignore this file; bulk: erase all / keep all); clicking an item's source line → read-only preview in the right-hand editor, jumping to that line |
| Audit log | `{project}/_qqq/secret-guard.log`: `REDACT[...]` / `SKIP` / `GATE-FAIL` / `ERROR` / `(user-confirmed)` |
| Whitelist | file-level ignore / value-level keep, each removable |
| Ignore & exposure | files hit by the last scan → one click to add to `.gitignore` / ignore and untrack (`git rm --cached`); history exposure check = `git log --all -S <value>` |

- **Uncommitted** (dirty) is the same path as the background event; **Full checkup** (full) walks the whole project read-only, zero disk writes.
- **ALL** only aggregates pending items the engine has already found in memory (no disk scan, no disk write); bulk actions go back to each item's own project, never crossing projects.
- Whitelist semantics: **keep** = value-level whitelist (other values in the same file, or a new value, will still be reported); **ignore this file** = file-level whitelist (skipped now and in the future).

## Files on disk

| Path | Purpose |
|---|---|
| `{project}/_qqq/secret-guard/state.json` | value-level de-duplication: `hash(value) → timestamp`, 30-day TTL |
| `{project}/_qqq/secret-guard/whitelist.json` | whitelist: `files` (file-level) / `values` (value-level, key = relative path + `\0` + value hash) |
| `{project}/_qqq/secret-guard.log` | audit log (append) |

All three live under the project's `_qqq/`, which the engine itself skips by default.

## Related

- Site docs: <https://www.gh555.com/gaea/d/qqqide#docs/secret-redaction>
- Root README section "An IDE that truly protects your privacy and security"
- Copyright: `Copyright (C) 2025-2026 Sichuan Dream Technology Co., Ltd. All Rights Reserved.` (see `LICENSE` in the repository)
