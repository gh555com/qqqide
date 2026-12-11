// Copyright (C) 2025-2026 Sichuan Dream Technology Co., Ltd. All Rights Reserved.

// ============================================================================
// md-render.js — Markdown 渲染机（唯一真理源，2026-09-20）
// 抽取自 ai-panel/panel-render.js（原样搬运，行为零改动）：
//   · AI 面板（ai-panel/index.html）与 md 预览（goods/mdview/mdview.html）共享这一实现
//   · 依赖 katex 全局（可选——未加载/解析失败回退字面文本）
//   · 修改 md 渲染行为只改本文件（两处消费端同时生效）；禁在别处再定义第二套
//   ★ 客户端之外的同语义消费面：网页文档中心（gaea 仓库 web/static/docs-md-render.js，
//     移植自本文件 + 网页扩展：宝箱/标题锚点/站内链接/View 悬浮结构/表头行尾空白归一/h1-h6）——
//     改渲染语义时两侧同步（同一渲染语义两个消费面，禁漂移）
// ============================================================================

// Markdown renderer (lightweight)
// opt.streamTail：流式未完成段落的预览模式（见 core/md-mark.css 同批改动）——只影响「打字期尾巴」，
//   把尚未闭合的最后一个 == 先藏起来，避免半截标记闪成裸符号；终稿调用不带该参数 → 字面保真。
function renderMarkdown(src, opt) {
    if (!src) return '';
    // 规范化：3+ 连续换行 → 2 换行（消除多余空行）
    // ★ 换行归一（2026-09-07 q242 f148 事故防御）：上游偶发把换行输出成 \r 或 \r\r\n 时，
    //   标题/表格/列表正则全部失明（. 吞 \r、$ 失效）→ 先统一为 \n 再走其余规则
    var _src = src.replace(/\r\n?/g, '\n').replace(/\n{3,}/g, '\n\n');
    // ★ 流式尾巴净化：== 计数为奇数 = 最后一个开标记还没闭合 → 连同可能的 [n] 一起摘掉
    //   （只服务打字期预览；终稿不给 streamTail，未闭合的 == 按字面原样显示，零信息丢失）
    if (opt && opt.streamTail) {
        if ((_src.split('==').length - 1) % 2 === 1) {
            var _mp = _src.lastIndexOf('==');
            _src = _src.slice(0, _mp) + _src.slice(_mp + 2).replace(/^\[\d\]/, '');
        }
    }
    const codeBlocks = [];
    let s = _src.replace(/```(\w*)\n?([\s\S]*?)```/g, function (_, lang, code) {
        const idx = codeBlocks.length;
        // ★ 代码块保护（2026-08-21 底层 bug 修复）：escHtml 只转义 &<>"，markdown 链接语法
        //   [文字](URL) 转义后原样保留；若代码块立即恢复进 s，后续 Links 规则会把代码块内
        //   的 [文字](URL) 误转成真实 <a>（悬浮预览层里代码块文本变蓝色链接实锤）。
        //   故：代码块延迟到最后恢复（占位符 \x00CBn\x00 不含任何正则匹配字符，全程安全），
        //   同时换行用 \x00N 占位保护，避免经过 \n→<br> 规则破坏 <pre> 语义。
        var rawCode = escHtml(code).replace(/\n/g, '\x00N');
        var codeHtml = '<pre><code class="lang-' + (lang || '') + '">' + rawCode + '</code></pre>';
        codeBlocks.push(
            '<div class="table-wrap">' +
            '<span class="table-view-btn">View</span>' +
            codeHtml + '</div>'
        );
        return '\x00CB' + idx + '\x00';
    });
    // ★ 块级 HTML 登记表（2026-11-29）：标题 / 分隔线 / 图片 / 表格 / 引用一律登记成占位符，
    //   在段落装配处「块裸放、文本各自成段」——块级元素绝不进 <p>（旧写法每个块后面多一个空段落，
    //   一篇 6 段分享实测 48 个空 <p>）。占位符只含 \x00 + 大写字母 + 数字，不参与任何行内规则。
    const blocks = [];
    function _blk(html) { blocks.push(html); return '\x00BLK' + (blocks.length - 1) + '\x00'; }
    // ★ 代码块恢复延后：必须等全部行内规则（inline code/headers/hr/bold/italic/images/links/tables/lists/blockquote）
    //   处理完再恢复，杜绝代码块内文本被行内规则误转（Links 误转实锤）
    // Inline code（同样延迟恢复 + escHtml：`[文字](URL)` 防被 Links 误转，<script> 防 XSS）
    // ★ 2026-08-25 扫描器重写（q229 表格截断事故根治，q181 f87 实锤）：
    //   旧正则 /`([^`]+)`/g 两大缺陷：① 只认单反引号定界符——`` ` ``（双反引号定界包裹字面
    //   反引号，标准 GFM 写法）被错配拆碎；② [^`]+ 跨换行贪婪——错配后一路吞到全文下一个
    //   反引号（PowerShell 行尾 `` ` `` 第三游程吞掉整段：剩余表格行+段落 → 表格截断成 3 行+
    //   后续文本变无格式干打印）。新实现：反引号游程等长配对（GFM 严格语义，开闭定界符必须
    //   等长）+ 无闭合 → 字面输出零吞噬。
    function _scanInlineCodes(src) {
        var codes = [];
        var out = '', i = 0, n = src.length;
        while (i < n) {
            var ch = src.charAt(i);
            if (ch !== '`') { out += ch; i++; continue; }
            var j = i;
            while (j < n && src.charAt(j) === '`') j++;
            var len = j - i;
            // 快速路径：后面无任何反引号 → 剩余全部字面输出
            if (src.indexOf('`', j) === -1) { out += src.slice(i); break; }
            // 向前找等长游程作为闭合定界符（GFM：开闭必须等长，异长游程只算内容）
            var k = j, close = -1;
            while (k < n) {
                // ★ 行内代码不跨行（与 _scanMath「行内公式不跨行」同款守卫）：缺闭合反引号时，
                //   向后跨行找等长游程会把表格行的 | 一并吞进 <code> —— 表格在中途截断，
                //   其后整段正文被一正一反的 code 交替吞掉（一张 7 行表只剩 2 个 tbody 行实锤）。
                //   不跨行 ⇒ 无闭合走下方字面路径（零吞噬），损坏范围收敛到那一行。
                //   ★ 这是有意偏离 CommonMark（规范允许 code span 跨行）：写作场景几乎无人写多行
                //   行内代码，而漏写一个闭合的代价是整段/整表被吞 —— 取「坏一行」不取「坏全篇」。
                //   ★ 网页镜像 gaea/web/static/docs-md-render.js 同款守卫，改这里必须同改那侧。
                if (src.charAt(k) === '\n') break;
                if (src.charAt(k) === '`') {
                    var k2 = k;
                    while (k2 < n && src.charAt(k2) === '`') k2++;
                    if (k2 - k === len) { close = k; break; }
                    k = k2;
                } else { k++; }
            }
            if (close !== -1) {
                var idx = codes.length;
                var content = src.slice(j, close);
                // GFM 归一：内容首尾均为空格且非全空格 → 各剥一个
                if (content.length > 1 && content.charAt(0) === ' ' && content.charAt(content.length - 1) === ' ' && /[^ ]/.test(content)) {
                    content = content.slice(1, -1);
                }
                codes.push('<code>' + escHtml(content) + '</code>');
                out += '\x00IC' + idx + '\x00';
                i = close + len;
            } else {
                out += src.slice(i, j); // 无闭合：反引号按字面输出，绝不吞后续内容
                i = j;
            }
        }
        return { text: out, codes: codes };
    }
    var _ic = _scanInlineCodes(s);
    s = _ic.text;
    var inlineCodes = _ic.codes;
    // ★ 数学公式 KaTeX 渲染（2026-08-29）：行内 $...$ / 独立 $$...$$
    //   扫描器位置铁律：行内代码占位之后（代码内 $ 已保护）→ 表格之前（$P(A|B)$ 的 | 不破表）
    //   守卫（remark-math 同款）：开 $ 前非字母数字 / 后非空白数字；闭 $ 前非空白 / 后非数字；\\$ 字面
    //   KaTeX 未加载/解析失败 → 原样回退字面文本，零渲染中断
    function _renderMath(body, displayMode) {
        try {
            if (typeof katex === 'undefined' || !katex || !katex.renderToString) return '$' + body + '$';
            return katex.renderToString(body, { displayMode: !!displayMode, throwOnError: false });
        } catch (_) { return '$' + body + '$'; }
    }
    function _scanMath(src) {
        var maths = [], out = '', i = 0, n = src.length;
        while (i < n) {
            var ch = src.charAt(i);
            if (ch === '\\' && i + 1 < n && src.charAt(i + 1) === '$') { out += '$'; i += 2; continue; }  // \\$ → 字面 $
            if (ch !== '$') { out += ch; i++; continue; }
            var prev = i > 0 ? src.charAt(i - 1) : '';
            if (/[A-Za-z0-9]/.test(prev)) { out += '$'; i++; continue; }  // 5$ / abc$ 不触发
            if (i + 1 < n && src.charAt(i + 1) === '$') {
                // 独立公式 $$...$$
                var close = src.indexOf('$$', i + 2);
                if (close !== -1 && close > i + 2) {
                    var body = src.slice(i + 2, close);
                    if (body.charAt(0) !== ' ' && body.charAt(body.length - 1) !== ' ') {
                        var idx = maths.length;
                        maths.push(_renderMath(body, true));
                        out += '\x00MK' + idx + '\x00';
                        i = close + 2; continue;
                    }
                }
                out += '$'; i += 1; continue;  // 无闭合/空体 → 字面
            }
            var nx = src.charAt(i + 1);
            if (!nx || /\s/.test(nx) || /\d/.test(nx)) { out += '$'; i++; continue; }  // $ 5 / $5 不触发
            var k = src.indexOf('$', i + 1), matched = false;
            while (k !== -1) {
                if (src.slice(i + 1, k).indexOf('\n') !== -1) break;  // 行内公式不跨行
                var pv = src.charAt(k - 1), nn = src.charAt(k + 1);
                if (pv !== ' ' && pv !== '\t' && !(nn && /\d/.test(nn))) {
                    var b2 = src.slice(i + 1, k);
                    if (b2.charAt(0) !== ' ' && b2.charAt(b2.length - 1) !== ' ') {
                        var idx2 = maths.length;
                        maths.push(_renderMath(b2, false));
                        out += '\x00MK' + idx2 + '\x00';
                        i = k + 1; matched = true; break;
                    }
                }
                k = src.indexOf('$', k + 1);
            }
            if (!matched) { out += '$'; i++; }
        }
        return { text: out, maths: maths };
    }
    var _mk = _scanMath(s);
    s = _mk.text;
    var mathBlocks = _mk.maths;
    // ★ 2026-08-29 顺序定案：行内代码 + 数学公式扫描在 escHtml 之前——
    //   数学 body 保持原始字符（$a<b$ 的 < 原样进 KaTeX；实体转义版 &lt; 在 KaTeX 中渲染错误实锤），
    //   行内代码内容单次转义（旧顺序双重转义：`<b>` 显示成 &lt;b&gt; 的老 bug 顺带根治）
    s = escHtml(s);
    // Headers — ★ 标题行内容上限守卫（2026-09-07 q242 f148 巨字事故根治）：
    //   上游丢换行 → 全文挤一行，/^## (.+)$/ 的 (.+) 从 "## " 吞到文末 → 整篇变 <h2> 巨字
    //   （f148 2617 字符零换行实锤：ai_html 整段 <h2>…</h2>）。行首标记后内容超限 →
    //   不视为标题，原样回落正文渲染（字号正常，巨字 100% 杜绝）。
    var _HEAD_TITLE_MAX = 80;
    function _hWrap(m, tag, t) { return t.length > _HEAD_TITLE_MAX ? m : _blk('<' + tag + '>' + t + '</' + tag + '>'); }
    s = s.replace(/^### (.+)$/gm, function (m, t) { return _hWrap(m, 'h3', t); });
    s = s.replace(/^## (.+)$/gm, function (m, t) { return _hWrap(m, 'h2', t); });
    s = s.replace(/^# (.+)$/gm, function (m, t) { return _hWrap(m, 'h1', t); });
    // HR
    s = s.replace(/^---+$/gm, function () { return _blk('<hr>'); });
    // ★ 动作标（2026-12-10）：==…== → 「你要做的事」标红（==文字== 缺省 1 级 / ==[2]文字== / ==[3]文字==）
    //   位置铁律：必须在本行之后（代码块 / 行内代码 / 公式此前已抽成 \x00??n\x00 占位符 → 天然免疫，
    //   == 永不误伤代码与公式）；必须在 Bold 之前（标记内允许 **粗体**）；必须在表格 / 列表扫描之前
    //   （标记产物不含竖线，不破表）。
    //   守卫：① 开闭两侧边界（前非 \w 非 = / 后非 \w 非 =）——散文里的 a == b 不误触发；
    //         ② 内容首尾恒非空白、禁含 = 、禁跨行——未闭合 / 跨行一律字面输出（坏一行，不坏全篇）；
    //         ③ 定级只认 2/3，缺省与越界一律 1 级（模型漏写编号 → 退化成最要紧，绝不静默降级）。
    //   样式唯一源：core/md-mark.css（禁在此写颜色、禁在别处再定义第二套）。
    s = s.replace(/(^|[^=\w])==(?:\[(\d)\])?([^\s=](?:[^\n=]*[^\s=])?)==(?=[^=\w]|$)/g, function (m, pre, lv, body) {
        var _lv = (lv === '2' || lv === '3') ? lv : '1';
        return pre + '<mark class="md-task md-task-' + _lv + '">' + body + '</mark>';
    });
    // Bold, italic
    s = s.replace(/\*\*(.+?)\*\*/g, '<strong>$1</strong>');
    s = s.replace(/\*(.+?)\*/g, '<em>$1</em>');
    // Images — must run BEFORE links to prevent ![alt](url) being caught as [alt](url)
    // ★ 目标 URL 归一（2026-10-04）：剥离 CommonMark 尖括号包裹 <url>——带空格/中文路径的合法写法；
    //   本函数在 escHtml 之后执行 → 实际捕获为实体形 &lt;…&gt;（HTML 解析回退 <> → 按相对地址解析；
    //   qqqide-webapp://…/%3Cfile:///… 裂图实锤）——raw / 实体两种形态都剥
    function _mdDest(u) {
        u = String(u).trim();
        if (u.charAt(0) === '<' && u.charAt(u.length - 1) === '>') { u = u.slice(1, -1).trim(); }
        else if (u.slice(0, 4) === '&lt;' && u.slice(-4) === '&gt;') { u = u.slice(4, -4).trim(); }
        return u;
    }
    // ★ 过滤明显占位/截断路径（含 ... 的 file:/// URL），避免浏览器 404
    s = s.replace(/!\[([^\]]*)\]\(([^)]+)\)/g, function (m, alt, url) {
        url = _mdDest(url);
        if (/^file:\/\/\/.*\.\.\./.test(url)) { return '<em>[' + (alt || 'image') + ']</em>'; }
        if (!_mdUrlAllowed(url)) { return '<em>[' + (alt || 'image') + ']</em>'; }
        // ★ 本地图片（file:///）额外挂 Roam 按钮：hover 定位到文件所在目录并选中
        var _roamBtn = /^file:\/\//i.test(url) ? '<span class="table-roam-btn">Roam</span>' : '';
        // ★ 性能（2026-10-03）：loading=lazy（视口外不加载）+ decoding=async（解码不阻塞主线程）
        return _blk('<div class="table-wrap img-wrap"><span class="table-view-btn">View</span>' + _roamBtn + '<span class="img-info"></span><img src="' + url + '" alt="' + alt + '" loading="lazy" decoding="async" style="max-width:100%;display:block;" onerror="this.style.display=\'none\'"></div>');
    });
    // Links
    s = s.replace(/\[([^\]]+)\]\(([^)]+)\)/g, function (m, text, url) {
        var _dest = _mdDest(url);
        // ★ scheme 白名单：javascript:/data: 等可执行 scheme 不进入 DOM（HTML 转义不拦 scheme）
        if (!_mdUrlAllowed(_dest)) { return text; }
        return '<a href="' + _dest + '" target="_blank">' + text + '</a>';
    });
    // Tables (must run before lists to avoid confusing | with list markers)
    // ★ 防护：用 \x0a 代替 \n，防止 search_replace 工具将正则中的 \n 断裂成真换行
    // ★ 转义管道符（2026-08-21 二次根治，逐字符扫描）：\| → 字面 |（不拆列）；
    //   \\ → 字面 \；\\| → 字面 \ + 列分隔符（GFM 严格语义）。
    //   split('|') 占位符版无法区分 \\| 与 \|（占位法把 \\| 误当 \| 不拆列）
    function _splitRowCells(row) {
        var cells = [], cur = '', i = 0;
        while (i < row.length) {
            var ch = row.charAt(i);
            if (ch === '\\' && i + 1 < row.length) {
                var nx = row.charAt(i + 1);
                if (nx === '|') { cur += '|'; i += 2; continue; }
                if (nx === '\\') { cur += '\\'; i += 2; continue; }
                cur += ch; i++; continue;
            }
            if (ch === '|') { cells.push(cur.trim()); cur = ''; i++; continue; }
            cur += ch; i++;
        }
        cells.push(cur.trim());
        // 剥首尾语法管道产生的空单元格（表格行以 | 开头/结尾）
        if (cells.length && cells[0] === '' && row.charAt(0) === '|') cells.shift();
        if (cells.length && cells[cells.length - 1] === '' && row.charAt(row.length - 1) === '|') cells.pop();
        return cells;
    }
    // ★ 表格识别改为逐行扫描器（GFM 宽松行语义，2026-12-09 q517 实锤）：
    //   旧实现是单条大正则 /(?:\x0a|^)(\|.+\|)\x0a\|[-:\s|]+\|\x0a((?:\|.+\|\x0a?)*)/g ——
    //   要求表头行 / 分隔行 / 每一行 body **都以 | 开头且以 | 结尾**；而 GFM 明文规定
    //   leading/trailing pipe 可选（`文件 | 改动` 是合法表格行）。AI 常写「只有内部竖线」的行
    //   → body 一条都不匹配（`(?:...)*` 零次重复）→ 渲染出只有表头的空表格、正文被甩成
    //   表格下方的普通段落（实测 th=2 td=0）。扫描器语义（与 GFM 对齐）：
    //   ① 分隔行：整行含未转义 |，且每列都匹配 :?-+:? —— 纯 --- / :---: 分隔线永不吞成表格
    //   ② 表头行 = 分隔行的上一行，必须含未转义 |
    //   ③ body = 其后连续、含未转义 | 的非空行（遇空行或零竖线行即收）
    //   ④ 未转义判定与 _splitRowCells 同一套转义语义（\| 不算分隔符，\\| 算）
    function _hasCellPipe(row) {
        for (var _pi = 0; _pi < row.length; _pi++) {
            var _pc = row.charAt(_pi);
            if (_pc === '\\') { _pi++; continue; }
            if (_pc === '|') return true;
        }
        return false;
    }
    function _isDelimRow(row) {
        var _dt = row.trim();
        if (!_dt || _dt.indexOf('-') === -1 || !_hasCellPipe(_dt)) return false;
        var _dc = _splitRowCells(_dt);
        if (!_dc.length) return false;
        for (var _dk = 0; _dk < _dc.length; _dk++) {
            if (!/^:?-+:?$/.test(_dc[_dk])) return false;
        }
        return true;
    }
    (function _mdTables() {
        var _lines = s.split('\n');
        var _out = [];
        var _li = 0, _ln = _lines.length;
        while (_li < _ln) {
            var _hr = _lines[_li];
            if (_li + 1 < _ln && _hasCellPipe(_hr) && _isDelimRow(_lines[_li + 1])) {
                var _bj = _li + 2;
                var _body = [];
                while (_bj < _ln && _lines[_bj].trim() && _hasCellPipe(_lines[_bj])) { _body.push(_lines[_bj]); _bj++; }
                var _hCells = _splitRowCells(_hr);
                var ths = _hCells.map(function (c) { return '<th>' + c + '</th>'; }).join('');
                var trs = _body.map(function (r) {
                    var tds = _splitRowCells(r).map(function (c) { return '<td>' + c + '</td>'; }).join('');
                    return '<tr>' + tds + '</tr>';
                }).join('');
                // ★ 表格宽度上限（2026-12-10 定案）：列数内联成 --md-cols，由两处 CSS 镜像
                //   （ai-panel/index.html + goods/mdview/mdview.html）算「整表宽 = min(容器宽, 列数 × 30em)」。
                //   30em ≈ 60 半角字符 / 30 汉字——即单列排版宽度的上限；单元格恒换行（CSS 侧 white-space:normal），
                //   于是长散文列只在本列内折行，绝不把整表撑出面板（面板宽 420~480px，本上限在面板里永不生效，只作用于宽容器）。
                var rawTable = '<table style="--md-cols:' + Math.max(1, _hCells.length) + '"><thead><tr>' + ths + '</tr></thead><tbody>' + trs + '</tbody></table>';
                _out.push(_blk('<div class="table-wrap">' +
                    '<span class="table-view-btn">View</span>' +
                    '<div class="table-inner">' + rawTable + '</div></div>'));
                _li = _bj;
                continue;
            }
            _out.push(_hr);
            _li++;
        }
        s = _out.join('\n');
    })();
    // Lists: 先转 <li>，再用占位符保护整个 <ul>/<ol> 块，防止后续 <br> 和 <p> 破坏列表间距
    // 有序列表（1. 2. 3.）→ <ol>；无序列表（* - +）→ <ul>
    // ★ 用 data-list 属性标记有序/无序（嵌在 <li> 内部），杜绝 \x00 孤儿前缀泄露
    // ★ 列表行同款长度守卫（同巨字事故形态：无换行全文被行首 "1. " 吞成整段 <li> 列表块）
    var _LINE_MARK_MAX = 200;
    s = s.replace(/^\d+\. (.+)$/gm, function (m, t) { return t.length > _LINE_MARK_MAX ? m : '<li data-list="ol">' + t + '</li>'; });
    s = s.replace(/^[*\-+] (.+)$/gm, function (m, t) { return t.length > _LINE_MARK_MAX ? m : '<li data-list="ul">' + t + '</li>'; });
    var listBlocks = [];
    s = s.replace(/((?:<li[^>]*>.*<\/li>\n?)+)/g, function (_, block) {
        var idx = listBlocks.length;
        var isOrdered = /^<li data-list="ol">/.test(block);
        block = block.replace(/ data-list="(?:ol|ul)"/g, '');
        var tag = isOrdered ? 'ol' : 'ul';
        listBlocks.push('<' + tag + '>' + block.replace(/\n/g, '') + '</' + tag + '>');
        return '\x00UL' + idx + '\x00';
    });
    // Blockquote
    s = s.replace(/^&gt; (.+)$/gm, function (m, t) { return t.length > _LINE_MARK_MAX ? m : _blk('<blockquote>' + t + '</blockquote>'); });
    // ★ 段落装配（2026-11-29）：块级元素禁包 <p>
    //   旧写法 '<p>' + s + '</p>' 把标题/表格/代码/引用/图片/分隔线全塞进段落：浏览器解析
    //   <p><h2>…</h2></p> 时先隐式闭合 <p>，再遇到那个孤立 </p> 就地生成一个空段落 ——
    //   每出现一个块级元素就凭空多一段空白（一篇 6 段分享实测 48 个空 <p>）。
    //   现在：按块占位符（\x00BLK 标题/表/图/引用/线、\x00UL 列表、\x00CB 代码块）切段，
    //   块裸放、文本各自成段 —— 结构上不可能再出现「块在 <p> 里」。
    var _TOKEN = /^\x00(?:BLK|UL|CB)\d+\x00$/;
    var _pieces = s.split(/(\x00(?:BLK|UL|CB)\d+\x00)/);
    var _asm = '';
    for (var _i = 0; _i < _pieces.length; _i++) {
        var _pc = _pieces[_i];
        if (!_pc) continue;
        if (_TOKEN.test(_pc)) { _asm += _pc; continue; }
        var _segs = _pc.split('\n\n');
        for (var _j = 0; _j < _segs.length; _j++) {
            if (!_segs[_j] || !_segs[_j].trim()) continue;
            _asm += '<p>' + _segs[_j].replace(/\n/g, '<br>') + '</p>';
        }
    }
    s = _asm;
    // Restore blocks（块已在 <p> 之外；代码块/行内代码/公式最后恢复）
    s = s.replace(/\x00BLK(\d+)\x00/g, function (_, i) { return blocks[+i]; });
    s = s.replace(/\x00UL(\d+)\x00/g, function (_, i) { return listBlocks[+i]; });
    // ★ 最后恢复代码块 + 行内代码（所有行内规则已处理完；\x00N 还原为 \n）
    s = s.replace(/\x00CB(\d+)\x00/g, function (_, i) { return codeBlocks[+i]; });
    s = s.replace(/\x00IC(\d+)\x00/g, function (_, i) { return inlineCodes[+i]; });
    // ★ 数学公式最后恢复（KaTeX 成品 HTML 不再经过任何行内规则）
    s = s.replace(/\x00MK(\d+)\x00/g, function (_, i) { return mathBlocks[+i]; });
    s = s.replace(/\x00N/g, '\n');
    return s;
}
function escHtml(s) {
    return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}
// Markdown 链接/图片目标 URL 的 scheme 白名单（escHtml 只转义 HTML，不拦 protocol）
function _mdUrlAllowed(u) {
    var raw = String(u || '').trim();
    if (!raw) return false;
    if (/^[a-zA-Z]:[\\/]/.test(raw)) return true; // Windows 绝对路径（D:\...）
    var s = raw.toLowerCase();
    var m = s.match(/^([a-z][a-z0-9+.\-]*):/);
    if (!m) return true; // 相对路径 / 锚点
    switch (m[1]) {
        case 'http': case 'https': case 'mailto': case 'file':
        case 'qqqide-asset': case 'qqqide-webapp':
            return true;
        default:
            return false;
    }
}
