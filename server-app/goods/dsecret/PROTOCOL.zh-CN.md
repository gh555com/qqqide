# dsecret 消息协议

[English](PROTOCOL.md) ｜ **简体中文**

三跳：`dsecret-ui.html`（iframe） ⇄ `dsecret.js`（parent，goods 中转） ⇄ `core/secret-guard.js`（引擎，`window.__qqqSecretGuard`）。

iframe 与 parent 之间全部走 `postMessage`，消息类型统一 `dsecret:` 前缀。parent 只做转发与鉴源（`e.source === iframe.contentWindow`），不持有业务逻辑。

## iframe → parent

| 消息 | 载荷 | 回应 | 说明 |
|---|---|---|---|
| `dsecret:ready` | — | `dsecret:init` | iframe 首次加载完成 |
| `dsecret:init` | — | `dsecret:init` | 主动重新拉取初始化数据 |
| `dsecret:scan` | `{path, mode}` | `dsecret:scan-result` | mode = `dirty`（未提交）\| `full`（全量体检，只读） |
| `dsecret:act` | `{path, action, item}` 或 `{path, action, paths}` | `dsecret:act-result` | action = `erase` `keep` `ignoreFile` `eraseAll` `keepAll`；`paths` 仅 ALL 视图批量（跨项目逐项回投） |
| `dsecret:pending` | `{path, projects, seq}` | `dsecret:pending-result` | 待协同快照：`view = { table: { list, all }, items }` |
| `dsecret:data` | `{path}` | `dsecret:data` | 日志 + 白名单 + 待协同 |
| `dsecret:wl-remove` | `{path, kind, key}` | `dsecret:data-updated` | kind = `files` \| `values` |
| `dsecret:git-log` | `{path, value}` | `dsecret:git-log-result` | `git log --all -S <value>` 历史暴露检查 |
| `dsecret:gitignore` | `{path, relPath, rmCached}` | `dsecret:gitignore-result` | 追加 `.gitignore`（可选 `git rm --cached`） |
| `dsecret:toggle` | `{on}` | — | 写 `secret.maskHelp`（与设置面板同键） |
| `dsecret:open-file` | `{path, relPath, line}` | — | parent 侧在右侧编辑器开只读预览并跳行（不写盘） |

## parent → iframe

| 消息 | 载荷 | 触发 | 说明 |
|---|---|---|---|
| `dsecret:init` | `{enabled, projects: [{path, name}], current, focus}` | ready / init | `focus` = 上次未送达的聚焦项目 |
| `dsecret:focus` | `{path}` | 常驻提醒「去处理」命中已打开的控制台 | 落该项目并零 IO 铺队列 |
| `dsecret:enabled` | `{on}` | 设置面板改 `secret.maskHelp` | 实时同步勾选框并重扫 |
| `dsecret:pending-result` | `{view, path}` | pending | `view.table` = 各项目计数；`view.items` = 队列（每条带 `proj` / `projName`） |
| `dsecret:scan-result` | `{path, mode, result}` 或 `{path, mode, error}` | scan | UI 缓存整条消息，语言切换时重渲染 |
| `dsecret:act-result` | `{action, pending}` 或 `{action, error}` | act | `pending` = 该项目剩余待协同 |
| `dsecret:data` | `{data}` | data | `{state, wlFiles, wlValues, log, pendingT3}` |
| `dsecret:data-updated` | `{}` | wl-remove | UI 收到后重取 data |
| `dsecret:git-log-result` | `{result: {found, detail}}` | git-log | 结果区按 found 上色 |
| `dsecret:gitignore-result` | `{relPath, result: {ok, msg}}` | gitignore | 状态行提示 |
| `dsecret:git-dirty` | `{path, count}` | 引擎 `onDirty`（`qqq:git-dirty` 事件桥） | 下拉计数即时跟随（零 IO）；当前项目且 dirty 模式 → 500ms 防抖重扫 |

宿主广播的 `qqqide-theme-change`（`{dark}`）由 `dsecret-ui.html` 自己监听，不经 `dsecret.js`。

## 引擎 API（`window.__qqqSecretGuard`）

| 方法 | 返回 | 说明 |
|---|---|---|
| `scanProject(projPath, mode)` | dirty：`{mode, porcelain, fileCount, auto, t3, skip, disabled}`；full：`{mode, fileCount, t1, t2, t3}` | 扫描 |
| `act(projPath, action, item)` | 剩余待协同数组 | 单项或项目内批量 |
| `actMany(projectPaths, action)` | — | ALL 视图跨项目批量 |
| `pendingView(projectList, path)` | `{table: {list: [{path, name, count, orphan}], all}, items}` | 纯内存零 IO；`all` 恒等于各行 `count` 之和 |
| `getData(projPath)` | `{state, wlFiles, wlValues, log, pendingT3}` | 日志与白名单 |
| `removeWl(projPath, kind, key)` | `true` | 移除白名单条目 |
| `gitLogSearch(projPath, value)` | `{found, detail}` | 历史暴露检查 |
| `gitIgnoreAdd(projPath, relPath, rmCached)` | `{ok, msg}` | `.gitignore` 工具 |
| `setEnabled(on)` | — | 写 `secret.maskHelp` |
| `onDirty(cb)` | 退订函数 | 订阅 `qqq:git-dirty` |
| `isEnabled()` | boolean | 当前开关状态 |
| `PENDING_ALL` | `'__all__'` | ALL 哨兵（引擎与 UI 同值，禁单侧改） |

## 生命周期

```
常驻提醒「去处理」(项目 X)
  → qqqGaea.open('dsecret', { focusProject: X })
  → opener(ctx, opts) → openDsecretTab(X)
  → addGaeaTab('dsecret') 建 iframe → dsecret-ui.html
  → iframe 发 dsecret:ready
  → parent postInit → dsecret:init { enabled, projects, current, focus: X }
  → UI 落项目 X → dsecret:pending { projects }
  → 引擎 pendingView → dsecret:pending-result → 铺队列（零 IO）
  → 用户点「抹除」→ dsecret:act → sg.act → dsecret:act-result
  → 重扫 → dsecret:scan-result
```

关闭页签（pane 从 DOM 移除）→ 退订事件桥，`_iframe` / `_readyWin` 置空。
