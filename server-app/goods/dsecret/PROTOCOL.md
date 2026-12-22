# dsecret message protocol

**English** ｜ [简体中文](PROTOCOL.zh-CN.md)

Three hops: `dsecret-ui.html` (iframe) ⇄ `dsecret.js` (parent, the goods relay) ⇄ `core/secret-guard.js` (engine, `window.__qqqSecretGuard`).

Everything between the iframe and the parent goes over `postMessage`, and every message type carries the `dsecret:` prefix. The parent only forwards and checks the source (`e.source === iframe.contentWindow`); it holds no business logic.

## iframe → parent

| Message | Payload | Response | Notes |
|---|---|---|---|
| `dsecret:ready` | — | `dsecret:init` | The iframe finished loading for the first time |
| `dsecret:init` | — | `dsecret:init` | Actively re-fetch the initialization data |
| `dsecret:scan` | `{path, mode}` | `dsecret:scan-result` | mode = `dirty` (uncommitted) \| `full` (whole-project check, read-only) |
| `dsecret:act` | `{path, action, item}` or `{path, action, paths}` | `dsecret:act-result` | action = `erase` `keep` `ignoreFile` `eraseAll` `keepAll`; `paths` is for the ALL-view batch only (one reply per project) |
| `dsecret:pending` | `{path, projects, seq}` | `dsecret:pending-result` | Pending collaboration snapshot: `view = { table: { list, all }, items }` |
| `dsecret:data` | `{path}` | `dsecret:data` | Log + whitelist + pending collaboration |
| `dsecret:wl-remove` | `{path, kind, key}` | `dsecret:data-updated` | kind = `files` \| `values` |
| `dsecret:git-log` | `{path, value}` | `dsecret:git-log-result` | `git log --all -S <value>` history-exposure check |
| `dsecret:gitignore` | `{path, relPath, rmCached}` | `dsecret:gitignore-result` | Append to `.gitignore` (optionally `git rm --cached`) |
| `dsecret:toggle` | `{on}` | — | Write `secret.maskHelp` (the same key as the settings panel) |
| `dsecret:open-file` | `{path, relPath, line}` | — | The parent opens a read-only preview in the right-hand editor and jumps to the line (nothing written to disk) |

## parent → iframe

| Message | Payload | Trigger | Notes |
|---|---|---|---|
| `dsecret:init` | `{enabled, projects: [{path, name}], current, focus}` | ready / init | `focus` = the last project that was never delivered |
| `dsecret:focus` | `{path}` | the persistent "go handle it" reminder hits an already-open console | Lands on that project and lays out the queue with zero I/O |
| `dsecret:enabled` | `{on}` | the settings panel changes `secret.maskHelp` | Syncs the checkbox in real time and rescans |
| `dsecret:pending-result` | `{view, path}` | pending | `view.table` = per-project counts; `view.items` = the queue (each entry carries `proj` / `projName`) |
| `dsecret:scan-result` | `{path, mode, result}` or `{path, mode, error}` | scan | The UI caches the whole message and re-renders on language switch |
| `dsecret:act-result` | `{action, pending}` or `{action, error}` | act | `pending` = how many entries are left in that project |
| `dsecret:data` | `{data}` | data | `{state, wlFiles, wlValues, log, pendingT3}` |
| `dsecret:data-updated` | `{}` | wl-remove | The UI re-fetches data after receiving it |
| `dsecret:git-log-result` | `{result: {found, detail}}` | git-log | The result area is coloured by `found` |
| `dsecret:gitignore-result` | `{relPath, result: {ok, msg}}` | gitignore | Shown in the status line |
| `dsecret:git-dirty` | `{path, count}` | the engine's `onDirty` (the `qqq:git-dirty` event bridge) | The dropdown count follows immediately (zero I/O); current project + dirty mode → 500 ms debounced rescan |

The host-broadcast `qqqide-theme-change` (`{dark}`) is listened to by `dsecret-ui.html` itself, not through `dsecret.js`.

## Engine API (`window.__qqqSecretGuard`)

| Method | Returns | Notes |
|---|---|---|
| `scanProject(projPath, mode)` | dirty: `{mode, porcelain, fileCount, auto, t3, skip, disabled}`; full: `{mode, fileCount, t1, t2, t3}` | Scan |
| `act(projPath, action, item)` | remaining pending array | Single item, or a batch within one project |
| `actMany(projectPaths, action)` | — | Cross-project batch from the ALL view |
| `pendingView(projectList, path)` | `{table: {list: [{path, name, count, orphan}], all}, items}` | Pure in-memory, zero I/O; `all` is always the sum of each row's `count` |
| `getData(projPath)` | `{state, wlFiles, wlValues, log, pendingT3}` | Log and whitelist |
| `removeWl(projPath, kind, key)` | `true` | Remove a whitelist entry |
| `gitLogSearch(projPath, value)` | `{found, detail}` | History-exposure check |
| `gitIgnoreAdd(projPath, relPath, rmCached)` | `{ok, msg}` | `.gitignore` tool |
| `setEnabled(on)` | — | Write `secret.maskHelp` |
| `onDirty(cb)` | unsubscribe function | Subscribe to `qqq:git-dirty` |
| `isEnabled()` | boolean | Current switch state |
| `PENDING_ALL` | `'__all__'` | ALL sentinel (same value in engine and UI — never change one side only) |

## Lifecycle

```
persistent "go handle it" reminder (project X)
  → qqqGaea.open('dsecret', { focusProject: X })
  → opener(ctx, opts) → openDsecretTab(X)
  → addGaeaTab('dsecret') creates the iframe → dsecret-ui.html
  → iframe sends dsecret:ready
  → parent postInit → dsecret:init { enabled, projects, current, focus: X }
  → UI lands on project X → dsecret:pending { projects }
  → engine pendingView → dsecret:pending-result → lays out the queue (zero I/O)
  → user clicks "Erase" → dsecret:act → sg.act → dsecret:act-result
  → rescan → dsecret:scan-result
```

Closing the tab (pane removed from the DOM) → unsubscribe the event bridge, `_iframe` / `_readyWin` set to null.
