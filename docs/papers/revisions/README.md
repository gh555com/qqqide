# 论文与专利 · 修订全史（61 版）

[`docs/papers/`](../README.md) 的 23 篇文档，在官网文档区 [www.gh555.com/gaea/d/qqqide#docs](https://www.gh555.com/gaea/d/qqqide#docs) 的**每一次修订**都逐版存档在本目录：共 61 版，最早 2026-08-01 13:05，最晚 2026-12-29 21:49。

## 本目录

| 路径 | 内容 |
|---|---|
| [PRIORITY.md](PRIORITY.md) | 五级结构（project → quest → floor → house → room）优先权证据链 |
| [manifest.json](manifest.json) | 全量机器可读清单：每篇每版的 rev id / 时间 / md5 / sha256 / 字符数 / 文件路径 |
| `<slug>/<序号>-<日期>-<时分>-rev<id>.md` | 单版正文（逐字节即服务端那一版，未做任何改写）；`01` = 该篇最早一版，按时间升序 |

`<slug>` 与 [`docs/papers/<slug>.md`](../README.md) 一一对应，也等于官网锚点 `#docs/<slug>`。

## 为什么此前仓库里没有

- 修订历史住在文档站的服务端表（`doc_page_revisions`：2026-10-29 上线，2026-11-24 起随修订存正文），只服务站点阅读器的「历史版本」抽屉，从来不进 git。
- 本仓库 2026-08-02 曾放进 5 个文档文件，2026-08-08 整批删除（`57d9e8f`）；此后文档只在官网维护。
- 2026-12-29 的 `3eaa11c` 只把 23 篇**当前版**搬进 `docs/papers/`；本次补的是**全量历史**（每一版正文都回来了）。

## 怎么核验（公开接口，无需登录）

1. 修订列表：`GET https://www.gh555.com/api/docs/revisions?product=qqqide&slug=<slug>` → 每版的 rev id / 时间 / 字节数 / hash（md5）
2. 单版正文：`GET https://www.gh555.com/api/docs/revision?product=qqqide&slug=<slug>&rev=<id>`
3. 本地比对：`md5(文件字节) == 修订 hash`（本目录 61/61 全部相等）；sha256 每条都记在 `manifest.json`（其中 8 版原样带 CRLF 行尾，未做换行归一，就是为了 md5 对得上）
4. 公开时间：本目录随本仓库一次提交进入 GitHub，GitHub 记录的推送时间与站点修订时间相互印证

## 全量索引（23 篇 / 61 版）

| 文档 | 目录 | 版数 | 首版 | 末版 |
|---|---|---:|---|---|
| 自研 Timeline Diff 基础设施对 AI 能力的提升 | [`timeline-diff-ai-capability`](timeline-diff-ai-capability/) | 2 | 2026-08-01 13:05 | 2026-10-29 10:12 |
| 将用户上下文及其使用权还给用户 | [`context-ownership`](context-ownership/) | 5 | 2026-08-01 17:56 | 2026-10-29 10:13 |
| Timeline Diff — 版本一致性与脏文本保护 | [`timeline-diff`](timeline-diff/) | 5 | 2026-08-01 17:56 | 2026-10-29 10:18 |
| The qwr Machine — Five-Layer Defense Against Concurrent AI Code Edits | [`qwr-machine`](qwr-machine/) | 7 | 2026-08-01 21:06 | 2026-10-27 20:17 |
| Roam 文件中枢 | [`roam`](roam/) | 5 | 2026-09-11 15:03 | 2026-10-29 10:36 |
| ghrun 执行引擎 | [`ghrun`](ghrun/) | 4 | 2026-09-11 15:17 | 2026-10-29 10:36 |
| qd (qqqide) 引擎总览 | [`engine-overview`](engine-overview/) | 3 | 2026-09-27 15:57 | 2026-10-29 10:36 |
| qqqide滴上下文背包设计 | [`qqqide-backpack-design`](qqqide-backpack-design/) | 3 | 2026-10-27 20:18 | 2026-12-29 21:49 |
| qd 要「媒体查看」快 | [`qd-player-paper`](qd-player-paper/) | 3 | 2026-10-29 10:12 | 2026-12-29 21:49 |
| E-Flow — 上下文是座位，不是仓库 | [`e-flow-2`](e-flow-2/) | 2 | 2026-12-13 19:00 | 2026-12-22 21:43 |
| project → quest → floor → house → room — 五级可寻址结构 | [`project--quest--floor--house--room`](project--quest--floor--house--room/) | 1 | 2026-12-13 19:00 | 2026-12-13 19:00 |
| 一种对话内容存留分级与自动剥离的软件开发装置 | [`patent-content-retention`](patent-content-retention/) | 2 | 2026-09-11 14:26 | 2026-09-11 14:29 |
| 一种对话上下文结构化压缩与恢复的软件开发装置 | [`patent-context-compression`](patent-context-compression/) | 2 | 2026-09-11 14:26 | 2026-09-11 14:29 |
| 一种历史任务上下文资产检索与复用的软件开发装置 | [`patent-history-assets`](patent-history-assets/) | 3 | 2026-09-11 14:26 | 2026-09-13 14:10 |
| 一种多面板协同工作的软件开发装置 | [`patent-multi-panel`](patent-multi-panel/) | 2 | 2026-09-11 14:26 | 2026-09-11 14:29 |
| 一种多项目视野组织与内容注入的软件开发装置 | [`patent-project-viewport`](patent-project-viewport/) | 2 | 2026-09-11 14:26 | 2026-09-11 14:29 |
| 一种多层级任务会话组织的软件开发装置 | [`patent-session-hierarchy`](patent-session-hierarchy/) | 2 | 2026-09-11 14:26 | 2026-09-11 14:29 |
| 一种文件变更版本保全与审计追溯的软件开发装置 | [`patent-version-audit`](patent-version-audit/) | 2 | 2026-09-11 14:26 | 2026-09-11 14:29 |
| 一种多窗口编队组织与全局召回的软件开发装置 | [`patent-window-squad`](patent-window-squad/) | 2 | 2026-09-11 14:26 | 2026-09-11 14:29 |
| 一种文档素材编排与人工智能上下文解析的软件开发装置 | [`patent-doc-assets`](patent-doc-assets/) | 1 | 2026-09-23 15:56 | 2026-09-23 15:56 |
| 一种文件资源定位响应与视图呈现的软件开发装置 | [`patent-roam-locator`](patent-roam-locator/) | 1 | 2026-09-23 15:56 | 2026-09-23 15:56 |
| 项目文档契约化索引与分层注入软件 V1.0（软件说明书） | [`soft-copyright-eflow`](soft-copyright-eflow/) | 1 | 2026-12-22 21:43 | 2026-12-22 21:43 |
| 全格式媒体播放与硬件转码软件 V1.0（软件说明书） | [`soft-copyright-media`](soft-copyright-media/) | 1 | 2026-12-22 21:43 | 2026-12-22 21:43 |

## 服务端缺正文的 6 版（已按 md5 逐字节找回）

服务端只存了 hash、没存正文（2026-10-27～29 那批直推库）。按 md5 在本地镜像（`do/网站文档/`）逐字节找回，`md5(正文) == 服务端修订 hash`，`manifest.json` 里 `content_source: "mirror-md5"`：

| slug | rev | 时间 | md5 | 文件 |
|---|---:|---|---|---|
| `context-ownership` | 7 | 2026-10-29 10:13 | `44c64c82f9f1f023526c1bc31230ee05` | [05-20261029-1013-rev7.md](context-ownership/05-20261029-1013-rev7.md) |
| `timeline-diff` | 27 | 2026-10-29 10:18 | `4339fce4b669c602c487723c23bfecc0` | [05-20261029-1018-rev27.md](timeline-diff/05-20261029-1018-rev27.md) |
| `qwr-machine` | 32 | 2026-10-27 20:17 | `92b436674a788d7495d4e71dacc5bc59` | [07-20261027-2017-rev32.md](qwr-machine/07-20261027-2017-rev32.md) |
| `roam` | 789 | 2026-10-29 10:36 | `60fdc18110220229b4f60efe4521ccff` | [05-20261029-1036-rev789.md](roam/05-20261029-1036-rev789.md) |
| `ghrun` | 790 | 2026-10-29 10:36 | `877752854301167f4d89ec035b7b91b0` | [04-20261029-1036-rev790.md](ghrun/04-20261029-1036-rev790.md) |
| `engine-overview` | 791 | 2026-10-29 10:36 | `e686cbec206caa43f8200043e78e49dd` | [03-20261029-1036-rev791.md](engine-overview/03-20261029-1036-rev791.md) |

## 与 `docs/papers/` 的关系

`docs/papers/<slug>.md` = 该篇**当前版**，搬运时按 [`docs/papers/README.md`](../README.md) 的约定做过两处规范化（无 H1 的补 `# 标题`；站内附件链接补成绝对地址）。本目录各版**不做任何加工**——逐字取自服务端——所以两者字节数略有差异属正常。

## 后续

官网每出一次新修订，按同样三步追加：`GET /api/docs/revisions` → `GET /api/docs/revision` → 落 `NN-<日期>-<时分>-rev<id>.md` 并更新 `manifest.json`。
