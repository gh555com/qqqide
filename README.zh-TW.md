<p align="center">
  <img src="https://cdn.gh555.com/u/01KK1SAAR5B53SJXGNVQWP5EB6/FPXKHX4NKOZJ6.gif" width="100%" alt="qd (qqqide)">
  © 2005 <a href="https://www.gh555.com">gh555.com</a> All Rights Reserved.
</p>

# qd (qqqide)

[English](README.md) ｜ [简体中文](README.zh-CN.md) ｜ **繁體中文** ｜ [日本語](README.ja.md) ｜ [한국어](README.ko.md) ｜ [Deutsch](README.de.md) ｜ [Français](README.fr.md) ｜ [Español](README.es.md) ｜ [Português](README.pt-BR.md) ｜ [Русский](README.ru.md) ｜ [العربية](README.ar.md) ｜ [हिन्दी](README.hi.md) ｜ [Tiếng Việt](README.vi.md)

**老牌的 vibe coding 工具。** [直播間](https://live.bilibili.com/23005203)

一個工具取代 [ Codex（Workbuddy）**+** VS Code ] 那類場景。一個 qd 就足夠 <sup><a href="#user-content-fn1">[1]</a></sup>。

**下載：** <https://www.gh555.com/dl/qqqide> ｜ **官網：** <https://www.gh555.com/qd>

> **本倉庫是什麼。** qqqide 的用戶端執行時原始碼：Electron 殼層、IDE 載荷、Rust 行程執行器原始碼、元件清單與建置腳本——公開出來以便閱讀與稽核（見 `LICENSE`；原始碼可見，非開源授權）。
>
> **歡迎貢獻**——缺陷回報、修正、文件、測試、翻譯。見 `CONTRIBUTING.md`；維護者及其負責範圍列於 `TEAM.md`。
>
> **VS Code / Code-OSS / VSCodium 姊妹專案**——在 VS Code 家族裡貼上一切與富媒體，附路線圖討論——位於 **[gh555com/qqq](https://github.com/gh555com/qqq)**。同一理念底座，兩個不同的產品：一個給你正在用的編輯器做擴充，一個獨立 IDE。

<h2 align="center">核心能力</h2>

試想一種情境：你今天用豆包、明天用 GPT、後天用千問。如果只是想從全部歷史中找出一兩個關鍵字，你要怎樣才能做到？做不到——因為沒有原料。**qqqide 能做到。**

[qqqide 從設計之初就是為了解決這問題。](https://www.gh555.com/gaea/d/qqqide#docs/context-ownership) 它能接任意大模型，並依據已申請專利的 **project → quest → floor → house → room** 五級可定址結構[（論文）](https://www.gh555.com/gaea/d/qqqide#docs/project--quest--floor--house--room)，為你留存一切歷史原料：從 AI 的推理、你們的問答，到 AI 執行的每一條命令。你甚至能憑一兩條命令參數，從海量歷史中找回那個任務。

**真正終極的全歷史檢索。**

qqqide 的 AI 聊天面板寬度雖固定，但可以在編輯器裡展開。仔細觀察一切設計，你會發現：qqqide 的一切皆為檢索。

**真正快速地找回一個任務！**

**「與 AI 協作的歷史」就是當前時代的資產。**

<h2 align="center">真正保護你隱私安全的 IDE</h2>

1. **原始碼在本倉公開可審計。**
2. **[隱私條款](https://www.gh555.com/legal)：接受監督，廠牌「的夢」為公司而非個人，典型的，的夢不會儲存使用者聊天訊息** <sup><a href="#user-content-fn2">[2]</a></sup>。
3. **對中國企業更友善。** qqqide 對應的 110 責任人是：郫都區公安局網安大隊「 謝了然 」，有任何問題可直接撥打 110 轉直接責任人。[川公网安备51012402001556号](https://beian.mps.gov.cn/#/query/webSearch?code=51012402001556) <sup><a href="#user-content-fn3">[3]</a></sup>
4. **qqqide 獨有的 dsecret 體系**真正開始思考、保障使用者的隱私安全：[連結一](server-app/goods/dsecret) · [連結二](https://www.gh555.com/gaea/d/qqqide#docs/secret-redaction)

<h2 align="center">真正頂級的模型能力</h2>

搭配頂級模型、自帶多模態，開箱即用，完美解決網路（翻牆）、帳號問題，全球聯通，讓你無論在何處都能享受頂級的模型能力尤其是上下文窗口。一個工具，開發銀行級超大型專案也游刃有餘（專案越大，qd 優勢越明顯）。

一切源於 qd 20 餘件專利都專注於：1、（無齒感）只是最大化釋放模型的原生能力。2、讓你變得更快。3、讓一切變得更便宜。

如果你在任何地方、對任何人說：qd 是我用過最棒的 vibe coding 工具。我不會感到驚奇 <sup><a href="#user-content-fn4">[4]</a></sup>。

<h2 align="center">亮點</h2>

- **生而可攜，官方只做可攜版。** 不佔 C 槽空間：解壓即安裝，刪除即卸載。

- **極致輕量。** 你馬上可以見證 1/10 的記憶體佔用。

- **跨平台。** 版本覆蓋：Windows 7 SP1 → 11、macOS（Intel 與 Apple Silicon）、Linux x64。

- **內建多模態。** 頂級上下文視窗、推理能力、多模態能力。開箱即用。

- **貼上一切，所見即所得。** 截圖、圖片 / 影片 / 音訊檔案、資料夾、HTML 頁面與剪貼簿片段，可直接貼上進任何文件——`.md`、`.txt`、自訂副檔名，甚至沒有副檔名的檔案——並原地算繪為可預覽、可播放、可匯出的即時畫框。

  獨一無二：那是一種全球獨有的靈感編排方式。

- **漫遊檔案管理器（Roam）。** 跨整台機器的導覽（不只目前專案）。

- **獨創 AI 視口。** [一個視窗可以統籌開發多個專案（對前後端聯合開發尤為有利）。](https://www.gh555.com/gaea/d/qqqide?lang=zh-tw#docs/add-project)

- **接任意模型。** 可選擇 BYOK —— 接任意自訂 API Key + 本地模型。

- **自研專利 timeline 核心壁壘。** [論文一](https://www.gh555.com/gaea/d/qqqide#docs/timeline-diff-ai-capability) · [論文二](https://www.gh555.com/gaea/d/qqqide#docs/timeline-diff)

- **三通。** 三面板原生一體，共享 AI 代理與記憶，多任務真並行，加上優雅的監控與引導（為 qqqide 配備 4K 顯示器體驗更佳）。

- **極致性價比。** 從資源的消耗、開發者時間的消耗、金錢的消耗。我們給你足夠的免費期，讓你來評估、並回答：[我能走得多遠？](https://www.gh555.com/qd)

<h2 align="center">對比</h2>

| 對比維度 | 主流方案 | qd (qqqide) |
| --- | --- | --- |
| 出身 | 外掛寄生 / fork VSCodium（動不了內核） | 自研內核，從 0 設計一切標準 |
| 上下文 | 黑箱，使用者無治理權 | 透明、可參與治理 |
| 歷史資產 | 沒有「原料」 | 原料級資產 ＋ 離線全域檢索，秒找回任意歷史任務 |
| 多任務 | 一個對話一條線 | 三面板（3通）原生一體 · 真並行 |
| 形態 | 綁死原宿主，越來越重 | 獨立應用 · 約 1/10 資源佔用 · 可攜 |
| 歸屬 | 資料跟帳號走 | 資產跟人走，可離線 |

<h2 align="center">架構</h2>

qqqide 是四層桌面系統：

| 層 | 目錄 | 職責 |
| --- | --- | --- |
| 啟動器 | *（單獨分發）* | 極小的原生啟動器：分發、帶驗證的原子自更新 |
| 殼層 | `shell/` | Electron 主行程（TypeScript → esbuild）：視窗、IPC 橋、行程與元件管理 |
| 執行器 | `ghrun/` | Rust 行程執行器：一條命令一個行程、核心級資源限制、停滯看門狗 |
| 載荷 | `server-app/` | IDE 本體：UI、編輯器、AI 面板、內建元件（可熱重載） |

Electron 特意鎖定在 **22.3.27**——這是能在 Windows 7 SP1 上執行的最後一個版本線。由此帶來的取捨與補償性防線記錄於 `SECURITY.md`。

<h2 align="center">倉庫佈局</h2>

```
shell/            Electron 主行程原始碼（TypeScript）
server-app/       IDE 載荷：core、AI 面板、編輯器、goods、locales（13 種語言）
ghrun/            Rust 行程執行器 + 看門狗原始碼
shell-build/      建置腳本：esbuild 打包、開發伺服器、發版打包
engines/          元件清單 + 預編譯二進位（行程執行器、ripgrep）+ Python 橋
assets/           應用程式本地 VC++ 執行階段 DLL（Windows 7 相容）
ci/               靜態檢查（node --check）與單元測試（node:test）
docs/             術語表、對外說明、papers/（設計與論文、專利、軟體著作）、guides/（使用說明）
.github/          CI 工作流程
```

<h2 align="center">建置與測試</h2>

要求：**Node.js ≥ 16**（CI 使用 Node 20）、npm。產品以 Windows 為目標；建置腳本可在 Windows、Linux 與 macOS 上執行。

```bash
npm ci              # 安裝開發工具鏈（esbuild、TypeScript……）
npm run build       # 打包 shell/*.ts → shell-out/（esbuild）
npm test            # 單元測試（node:test）— 編碼機器、版本比較、cmd 斷詞……
npm run check       # 本地完整閘門：語法 + 型別 + 測試
npm run lint        # ESLint（三條規則，僅警告）掃描載荷
npm run smoke       # 端對端冒煙：啟動 → 探測 → 結束（隔離的暫存資料目錄，失敗非零結束）
npm run dev         # 開發循環：esbuild watch + 開發伺服器 + Electron
```

`npm test` 涵蓋的是那些一旦出錯就會損壞資料（而不只是行為異常）的部分：文字編碼機器（BOM / 嚴格 UTF-8 / GBK）、Windows 命令斷詞器（引號拆分 / 陣列形式 spawn 路由）、語意化版本比較、`.gitignore` 探測解析器，以及多實例視窗編隊的合併規則。CI（`.github/workflows/static-checks.yml`）在每次推送時執行語法閘門、`tsc --noEmit`、測試套件與僅警告的 lint。`npm run smoke` 會以隔離的暫存資料目錄啟動真實殼層連到隨包 webapp，等待算繪端就緒訊號，經 IPC 探測 preload 橋，然後帶狀態碼結束——CI（`.github/workflows/smoke.yml`）同樣在每次推送時執行它。

<h2 align="center">有意不在此倉庫中的部分</h2>

為了保持公開樹可審閱，這些部分留在倉庫之外：

| 部分 | 原因 |
| --- | --- |
| `launcher/` | 原生啟動器以二進位分發；其原始碼另行維護 |
| `op/`、`tools/`、`proxy/` | 內部翻譯流水線、發佈工具、網路輔助 |
| `do/` | 內部工程文件 |
| 建置產物 | `shell-out/`、打包成品與發佈產物從不提交 |

因此，本倉庫不是一條命令即可重現發行產品的完整配方——它是可讀、可稽核的核心：殼層 + 載荷 + 執行器 + 建置腳本，更新完整性路徑一覽無遺。

<h2 align="center">安全與隱私</h2>

- `SECURITY.md` —— 威脅模型、已部署的防線（簽章更新、導覽強化、原子寫入）以及已知取捨（為何對本地內容放寬 `webSecurity`/`sandbox`；為何是 Electron 22）。
- `PRIVACY.md` —— 遙測欄位的精確類別（僅彙總計數與環境資訊；絕不包含檔案內容、提示詞或按鍵），以及專案資料與剪貼簿資料的純本地性質。
- `secret-guard` —— 可選的本地掃描器，在憑據被提交前識別已知的憑據格式。

安全回報非常歡迎：私密管道見 `SECURITY.md`。

<h2 align="center">貢獻</h2>

**外部拉取請求是開放的。** 缺陷回報、修正、文件、測試與翻譯修正都歡迎；針對 `qq` 的 PR 在 3 個工作日內審查。從 `CONTRIBUTING.md` 開始，`TEAM.md` 列出誰維護哪個範圍。

安全回報請走 `SECURITY.md` 中的私密管道——請不要為這類問題開公開 issue。

不熟悉術語（`floor`、`house`、`goods`、`qgs`……）？見 `docs/GLOSSARY.md`。載荷的模組級地圖及其全域整合點見 `docs/MODULE-MAP.md`。

<h2 align="center">授權</h2>

**原始碼公開且可稽核——但不是開源授權。** 你可以檢視與複製程式碼用於個人學習、研究與安全 / 稽核審閱。商業使用、再散布、派生 / 鏡像、衍生作品以及模仿本產品 UI / 商業外觀均不被允許。完整條款：`LICENSE`。

<h2 align="center">聯絡</h2>

- 官網：<https://www.gh555.com/qd> · 下載：<https://www.gh555.com/dl/qqqide>
- 開發進度（2026.05.16 起）：<https://github.com/gh555com/qqq/discussions/7>
- 更新日誌：<https://www.gh555.com/gaea/d/qqqide#changelog>
- 信箱：**info@gh555.com**（綜合） · **29492511@qq.com**（安全）

<p align="center">
四川的夢科技有限公司 · 中國成都
</p>

<sub id="fn1">[1] 少就是多，我們需要的其實只是一個最乾淨的、最能釋放模型原生能力的基座。有那個基座，我們能做任何事。qqqide 自帶編輯器、已申請專利的版本管理器等一切依賴，開箱即用。</sub>

<sub id="fn2">[2] 為方便查帳，伺服器僅留存使用者的提問頭。另一方面，如使用者主動要求保存，如「分享」等場景伺服器會依使用者指令留存。</sub>

<sub id="fn3">[3] 本質上來講，qqqide 可能是你能用到的唯一受中國公安管轄的整合開發環境。</sub>

<sub id="fn4">[4] 除非你為了錯過而錯過，你會很快在你自己的家對你自己那樣做。</sub>

<sub>關鍵詞：AI IDE、可攜式 IDE、所見即所得貼上、貼上圖片、檔案管理員、富媒體、Markdown 預覽、媒體預覽、時間軸、diff、加密更新、Ed25519、編輯器、Windows 7、全歷史檢索、五級可定址、貼上圖片, ファイルマネージャー, Bild einfügen, 이미지 붙여넣기, Вставить изображение, لصق الصورة, Pegar imagen, Coller une image, Colar imagem, छवि चिपकाएं, Dán hình ảnh</sub>
