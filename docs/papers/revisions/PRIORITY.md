# 五级结构优先权证据链 — project → quest → floor → house → room

**结论**：五级命名与层级关系（project → quest → floor → house → room，配 trace 坐标 `q{questId}/f{floorNum}/h{houseNum}/r{roomNum}`）最早出现在 **2026-08-01** 的公开文档修订里；**2026-09-07** 已就该层级结构提交发明与实用新型专利申请（申请号 2026113762186 / 2026214001440，申请人：四川的梦科技有限公司）；**2026-12-13** 单独成篇《project → quest → floor → house → room — 五级可寻址结构》。

## 时间线（每行都在本目录有逐字节存档）

| # | 时间（UTC+8） | 出处 | 存档 | 原文节录 |
|---|---|---|---|---|
| 1 | 2026-08-01 13:05 | 自研 Timeline Diff 基础设施对 AI 能力的提升 | [timeline-diff-ai-capability/01-20260801-1305-rev766.md](timeline-diff-ai-capability/01-20260801-1305-rev766.md) 第 140、181 行 | 「输出包含 file_seq、时间、±行数、source、**trace（quest/floor/house/room 归属）**、sha256 前缀」·「**AI 能追溯改动归属吗** → 有 trace 字段（quest/floor/house/room）」 |
| 2 | 2026-08-01 17:56 | 将用户上下文及其使用权还给用户 | [context-ownership/01-20260801-1756-rev762.md](context-ownership/01-20260801-1756-rev762.md) 第 106–116、186 行 | 「### 3.3 第三步：回答“怎么组织”——**quest/floor/house/room 层级目录**」＋ 层级图（quest └ floor └ house └ room）＋ `trace = "q{questId}/f{floorNum}/h{houseNum}/r{roomNum}"` |
| 3 | 2026-09-07（申请日） | 一种多层级任务会话组织的软件开发装置 · 发明 2026113762186 / 实用新型 2026214001440 | [patent-session-hierarchy/01-20260911-1426-rev96.md](patent-session-hierarchy/01-20260911-1426-rev96.md) 第 1–8 行 | 「申请人：四川的梦科技有限公司」·「层级划分单元 … 在任务会话下按交互执行边界自动划分消息楼层节点、执行回合节点与工具调用节点的多级嵌套层级」 |
| 4 | 2026-09-11 14:26 | 同上（线上公开文本） | 同上 | 该版正文即上述申请文本 |
| 5 | 2026-12-13 19:00 | project → quest → floor → house → room — 五级可寻址结构 | [project--quest--floor--house--room/01-20261213-1900-rev851.md](project--quest--floor--house--room/01-20261213-1900-rev851.md) 第 1 行 | 「我们的答案是五级：project → quest → floor → house → room。」 |

## 逐条核验

1. `GET https://www.gh555.com/api/docs/revisions?product=qqqide&slug=context-ownership` → 列表里有 `{"id":762,"ts":"2026-08-01 17:56","hash":"…"}`
2. `GET https://www.gh555.com/api/docs/revision?product=qqqide&slug=context-ownership&rev=762` → 正文 md5 == `hash`，与 [context-ownership/01-20260801-1756-rev762.md](context-ownership/01-20260801-1756-rev762.md) 逐字节相同
3. 其余各行同法；sha256 全部记在 [manifest.json](manifest.json)

## 证据力来自哪里

- **站点修订接口的时间戳**：`ts` 是服务端修订记录的时间，公开可查、可逐版取回。
- **本仓库的提交时间**：GitHub 记录的推送时间。
- 文件自身的 mtime 只是检出时间，**不具证据力**，不要引用它。
