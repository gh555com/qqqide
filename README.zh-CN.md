<p align="center">
  <img src="https://cdn.gh555.com/u/01KK1SAAR5B53SJXGNVQWP5EB6/FPXKHX4NKOZJ6.gif" width="100%" alt="qd (qqqide)">
  © 2005 <a href="https://www.gh555.com">gh555.com</a> All Rights Reserved.
</p>

# qd (qqqide)

[English](README.md) ｜ **简体中文** ｜ [繁體中文](README.zh-TW.md) ｜ [日本語](README.ja.md) ｜ [한국어](README.ko.md) ｜ [Deutsch](README.de.md) ｜ [Français](README.fr.md) ｜ [Español](README.es.md) ｜ [Português](README.pt-BR.md) ｜ [Русский](README.ru.md) ｜ [العربية](README.ar.md) ｜ [हिन्दी](README.hi.md) ｜ [Tiếng Việt](README.vi.md)

**老牌 vibe coding 工具。** [直播间](https://live.bilibili.com/23005203)

一个工具代替 [ Codex（Workbuddy）**+** VS Code ] 那类场景。一个 qd 就足够 <sup><a href="#user-content-fn1">[1]</a></sup>。

**下载：** <https://www.gh555.com/dl/qqqide> ｜ **官网：** <https://www.gh555.com/qd>

> **本仓库是什么。** qqqide 的客户端运行时源码：Electron 壳层、IDE 载荷、Rust 进程运行器源码、组件清单与构建脚本——公开出来以便阅读与审计（见 `LICENSE`；源码可见，非开源许可）。
>
> **欢迎贡献**——缺陷报告、修复、文档、测试、翻译。见 `CONTRIBUTING.md`；维护者及其负责范围列在 `TEAM.md`。
>
> **VS Code / Code-OSS / VSCodium 姊妹项目**——在 VS Code 家族里粘贴一切与富媒体，附带路线图讨论——位于 **[gh555com/qqq](https://github.com/gh555com/qqq)**。同一理念底座，两个不同的产品：一个给你正在用的编辑器做扩展，一个独立 IDE。

<h2 align="center">核心能力</h2>

试想一种场景：你今天用豆包、明天用 GPT、后天用千问。如果只是想从全部历史中找出一两个关键字，你怎样才能做到？做不到——因为没有原料。**qqqide 能做到。**

[qqqide 从设计之初就是为了解决这问题。](https://www.gh555.com/gaea/d/qqqide#docs/context-ownership) 它能接任意大模型，并依据已申请专利的 **project → quest → floor → house → room** 五级可寻址结构[（论文）](https://www.gh555.com/gaea/d/qqqide#docs/project--quest--floor--house--room)，为你留存一切历史原料：从 AI 的推理、你们的问答，到 AI 执行的每一条命令。你甚至能凭一两条命令参数，从海量历史中找回那个任务。

**真正终极的全历史检索。**

qqqide 的 AI 聊天面板宽度虽固定，但可以在编辑器里展开。仔细观察一切设计，你会发现：qqqide 的一切皆为检索。

**真正快速地找回一个任务！**

**「与 AI 协作的历史」就是当前时代的资产。**

<h2 align="center">真正保护你隐私安全的 IDE</h2>

1. **源码在本仓公开可审计。**
2. **[隐私条款](https://www.gh555.com/legal)：接受监督，厂牌「的梦」为公司而非个人，典型的，的梦不会保存用户聊天信息** <sup><a href="#user-content-fn2">[2]</a></sup>。
3. **对中国企业更友好。** qqqide 对应的 110 责任人是：郫都区公安局网安大队「 谢了然 」，有任何问题可直接拨打 110 转直接责任人。[川公网安备51012402001556号](https://beian.mps.gov.cn/#/query/webSearch?code=51012402001556) <sup><a href="#user-content-fn3">[3]</a></sup>
4. **qqqide 独有的 dsecret 体系**真正开始思考、保障用户的隐私安全：[链接一](server-app/goods/dsecret) · [链接二](https://www.gh555.com/gaea/d/qqqide#docs/secret-redaction)

<h2 align="center">真正顶级的模型能力</h2>

搭配顶级模型、自带多模态，开箱即用，完美解决网络（翻墙）、账号问题，全球联通，让你无论在何处都能享受顶级的模型能力尤其是上下文窗口。一个工具，开发银行级超大型项目也游刃有余（项目越大，qd 优势越明显）。

一切源于 qd 20 余件专利都专注于：1、（无齿感）只是最大化释放模型的原生能力。2、让你变得更快。3、让一切变得更便宜。

如果你在任何地方、对任何人说：qd 是我用过的最棒的 vibe coding 工具。我不会感到惊奇 <sup><a href="#user-content-fn4">[4]</a></sup>。

<h2 align="center">亮点</h2>

- **生而便携，官方只做便携版。** 不占 C 盘空间：解压即安装，删除即卸载。

- **极致轻量。** 你马上可以见证 1/10 的内存占用。

- **跨平台。** 版本覆盖：Windows 7 SP1 → 11、macOS（Intel 与 Apple Silicon）、Linux x64。

- **自带多模态。** 顶级上下文窗口、推理能力、多模态能力。开箱即用。

- **粘贴一切，所见即所得。** 截图、图片 / 视频 / 音频文件、文件夹、HTML 页面与剪贴板片段，可直接粘贴进任何文档——`.md`、`.txt`、自定义扩展名，甚至没有扩展名的文件——并原地渲染为可预览、可播放、可导出的实时画框。

  独一无二：那是一种全球独有的灵感编排方式。

- **漫游文件管理器（Roam）。** 跨整台机器的导航（不只当前项目）。

- **独创 AI 视口。** [一个窗口可以统筹开发多个项目（对前后端联合开发尤为有利）。](https://www.gh555.com/gaea/d/qqqide?lang=zh#docs/add-project)

- **接任意模型。** 可选择 BYOK —— 接任意自定义 API Key + 本地模型。

- **自研专利 timeline 核心壁垒。** [论文一](https://www.gh555.com/gaea/d/qqqide#docs/timeline-diff-ai-capability) · [论文二](https://www.gh555.com/gaea/d/qqqide#docs/timeline-diff)

- **三通。** 三面板原生一体，共享 AI 代理与记忆，多任务真并行，加上优雅的监控与引导（为 qqqide 配备 4K 显示器体验更佳）。

- **极致性价比。** 从资源的消耗、开发者时间的消耗、金钱的消耗。我们给你足够的免费期，让你来评估、和回答：[如何我能走得更远？](https://www.gh555.com/qd)

<h2 align="center">对比</h2>

| 对比维度 | 主流方案 | qd (qqqide) |
| --- | --- | --- |
| 出身 | 插件寄生 / fork VSCodium（动不了内核） | 自研内核，从 0 设计一切标准 |
| 上下文 | 黑箱，用户无治理权 | 透明、可参与治理 |
| 历史资产 | 没有「原料」 | 原料级资产 ＋ 离线全局检索，秒找回任意历史任务 |
| 多任务 | 一个对话一条线 | 三面板（3通）原生一体 · 真并行 |
| 形态 | 绑死原宿主，越来越重 | 独立应用 · 约 1/10 资源占用 · 便携 |
| 归属 | 数据跟账号走 | 资产跟人走，可离线 |

<h2 align="center">架构</h2>

qqqide 是四层桌面系统：

| 层 | 目录 | 职责 |
| --- | --- | --- |
| 启动器 | *（单独分发）* | 极小的原生启动器：分发、带校验的原子自更新 |
| 壳层 | `shell/` | Electron 主进程（TypeScript → esbuild）：窗口、IPC 桥、进程与组件管理 |
| 运行器 | `ghrun/` | Rust 进程运行器：一条命令一个进程、内核级资源限制、停滞看门狗 |
| 载荷 | `server-app/` | IDE 本体：UI、编辑器、AI 面板、内置组件（可热重载） |

Electron 特意锁定在 **22.3.27**——这是能在 Windows 7 SP1 上运行的最后一个版本线。由此带来的取舍与补偿性防线记录在 `SECURITY.md`。

<h2 align="center">仓库布局</h2>

```
shell/            Electron 主进程源码（TypeScript）
server-app/       IDE 载荷：core、AI 面板、编辑器、goods、locales（13 种语言）
ghrun/            Rust 进程运行器 + 看门狗源码
shell-build/      构建脚本：esbuild 打包、开发服务器、发版打包
engines/          组件清单 + 预编译二进制（进程运行器、ripgrep）+ Python 桥
assets/           应用本地 VC++ 运行库 DLL（Windows 7 兼容）
ci/               静态检查（node --check）与单元测试（node:test）
docs/             术语表、对外说明、papers/（设计与论文、专利、软件著作）、guides/（使用说明）
.github/          CI 工作流
```

<h2 align="center">构建与测试</h2>

要求：**Node.js ≥ 16**（CI 使用 Node 20）、npm。产品面向 Windows；构建脚本可在 Windows、Linux 与 macOS 上运行。

```bash
npm ci              # 安装开发工具链（esbuild、TypeScript……）
npm run build       # 打包 shell/*.ts → shell-out/（esbuild）
npm test            # 单元测试（node:test）— 编码机器、版本比较、cmd 分词……
npm run check       # 本地完整闸门：语法 + 类型 + 测试
npm run lint        # ESLint（三条规则，仅警告）扫描载荷
npm run smoke       # 端到端冒烟：启动 → 探测 → 退出（隔离的临时数据目录，失败非零退出）
npm run dev         # 开发循环：esbuild watch + 开发服务器 + Electron
```

`npm test` 覆盖的是那些一旦出错就会损坏数据（而不只是行为异常）的部分：文本编码机器（BOM / 严格 UTF-8 / GBK）、Windows 命令分词器（引号拆分 / 数组形式 spawn 路由）、语义化版本比较、`.gitignore` 探测解析器，以及多实例窗口编队的合并规则。CI（`.github/workflows/static-checks.yml`）在每次推送时运行语法闸门、`tsc --noEmit`、测试套件与仅警告的 lint。`npm run smoke` 会以隔离的临时数据目录启动真实壳层连到随包 webapp，等待渲染端就绪信号，经 IPC 探测 preload 桥，然后带状态码退出——CI（`.github/workflows/smoke.yml`）同样在每次推送时运行它。

<h2 align="center">有意不在此仓库中的部分</h2>

为了保持公开树可审阅，这些部分留在仓库之外：

| 部分 | 原因 |
| --- | --- |
| `launcher/` | 原生启动器以二进制分发；其源码另行维护 |
| `op/`、`tools/`、`proxy/` | 内部翻译流水线、发布工具、网络辅助 |
| `do/` | 内部工程文档 |
| 构建产物 | `shell-out/`、打包成品与发布产物从不提交 |

因此，本仓库不是一条命令即可复现发行产品的完整配方——它是可读、可审计的核心：壳层 + 载荷 + 运行器 + 构建脚本，更新完整性路径一览无余。

<h2 align="center">安全与隐私</h2>

- `SECURITY.md` —— 威胁模型、已部署的防线（签名更新、导航加固、原子写）以及已知取舍（为何对本地内容放宽 `webSecurity`/`sandbox`；为何是 Electron 22）。
- `PRIVACY.md` —— 遥测字段的精确类别（仅聚合计数与环境信息；绝不包含文件内容、提示词或按键），以及项目数据与剪贴板数据的纯本地性质。
- `secret-guard` —— 可选的本地扫描器，在凭据被提交前识别已知的凭据格式。

安全报告非常欢迎：私密渠道见 `SECURITY.md`。

<h2 align="center">贡献</h2>

**外部拉取请求是开放的。** 缺陷报告、修复、文档、测试与翻译修正都欢迎；针对 `qq` 的 PR 在 3 个工作日内评审。从 `CONTRIBUTING.md` 开始，`TEAM.md` 列出谁维护哪个范围。

安全报告请走 `SECURITY.md` 中的私密渠道——请不要为这类问题开公开 issue。

不熟悉术语（`floor`、`house`、`goods`、`qgs`……）？见 `docs/GLOSSARY.md`。载荷的模块级地图及其全局集成点见 `docs/MODULE-MAP.md`。

<h2 align="center">许可</h2>

**源码公开且可审计——但不是开源许可。** 你可以查看与克隆代码用于个人学习、研究与安全 / 审计审阅。商业使用、再分发、派生 / 镜像、衍生作品以及模仿本产品 UI / 商业外观均不被允许。完整条款：`LICENSE`。

<h2 align="center">联系</h2>

- 官网：<https://www.gh555.com/qd> · 下载：<https://www.gh555.com/dl/qqqide>
- 开发进度（2026.05.16 起）：<https://github.com/gh555com/qqq/discussions/7>
- 更新日志：<https://www.gh555.com/gaea/d/qqqide#changelog>
- 邮箱：**info@gh555.com**（综合） · **29492511@qq.com**（安全）

<p align="center">
四川的梦科技有限公司 · 中国成都
</p>

<sub id="fn1">[1] 少就是多，我们需要的其实只是一个最干净的、最能释放模型原生能力的基座。有那个基座，我们能做任何事。qqqide 自带编辑器、已申请专利的版本管理器等一切依赖，开箱即用。</sub>

<sub id="fn2">[2] 为方便查账，服务器仅留存用户的提问头。另一方面，如用户主动要求保存，如「分享」等场景服务器会依用户指令留存。</sub>

<sub id="fn3">[3] 本质上来讲，qqqide 可能是你能用到的唯一受中国公安管辖的集成开发环境。</sub>

<sub id="fn4">[4] 除非你为了错过而错过，你会很快在你自己的家对你自己那样做。</sub>

<sub>关键词：AI IDE、便携 IDE、所见即所得粘贴、粘贴图片、文件管理器、富媒体、Markdown 预览、媒体预览、时间线、diff、加密更新、Ed25519、编辑器、Windows 7、全历史检索、五级可寻址、粘贴图片, ファイルマネージャー, Bild einfügen, 이미지 붙여넣기, Вставить изображение, لصق الصورة, Pegar imagen, Coller une image, Colar imagem, छवि चिपकाएं, Dán hình ảnh</sub>
