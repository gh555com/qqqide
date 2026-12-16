// ci/tests/copy-engine.test.js — 复制引擎「忠实复现 + 报数上屏」回归守卫（2026-12-09）
//
// 现场（用户实报）：在 Roam 里 Ctrl+C 一个 8.7 万文件的目录再 Ctrl+V，结果只落了 5.9 万个，
// 右下角任务卡只写「0 项成功，1 项失败」——没有文件、没有原因，磁盘上留下半成品。
// 读日志与 copy-tx.json 定位到四件事，本文件把它们逐条钉住：
//   ① 单文件失败不该中止整棵树（旧实现 Promise.all 首错即 reject：调用方看到「失败」时，
//      其余 7 路 worker 还在后台闷声复制十几分钟，界面说失败、磁盘在长，两边各说各话）
//   ② 跑不动的条目（readdir/stat 失败、符号链接/junction）禁静默丢——必须计入 skipped 并上报
//   ③ 目录复制内禁事后同目录指纹去重（那会把「同内容不同名」的另一份文件静默删掉 = 数据丢失）
//   ④ 结论必须能上屏：部分失败的「已复制/失败/跳过/首个文件」要编进 message 并由渲染层解析显示
// 附：复制事务必须能被终结（selfTx），否则 copy-tx.json 永远挂一条 pending（现场 6.7MB 台账）。
'use strict';
const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const { JSDOM } = require('jsdom');

const ROOT = path.resolve(__dirname, '..', '..');
const IPCFS = fs.readFileSync(path.join(ROOT, 'shell', 'ipc-fs.ts'), 'utf8');
const PRELOAD = fs.readFileSync(path.join(ROOT, 'shell', 'preload.ts'), 'utf8');
const ROAM_FAIL = fs.readFileSync(path.join(ROOT, 'server-app', 'goods', 'file-explorer', 'q2-roam-fail.js'), 'utf8');
const ROAM_BOOT = fs.readFileSync(path.join(ROOT, 'server-app', 'goods', 'file-explorer', 'q2-roam-boot.js'), 'utf8');
const ROAM_JS = fs.readFileSync(path.join(ROOT, 'server-app', 'goods', 'file-explorer', 'q2-roam.js'), 'utf8');
// 反斜杠（用码点构造：测试源码里一个反斜杠都不写，免得和转义打架）
const BS = String.fromCharCode(92);
const BS2 = BS + BS;
const IOAST = fs.readFileSync(path.join(ROOT, 'server-app', 'core', 'qqqide-ioast.js'), 'utf8');

// 按花括号配平抽函数本体（被删/改名 → 直接炸，测试不会静默通过）
function grab(src, header) {
  const start = src.indexOf(header);
  assert.notStrictEqual(start, -1, '未找到 ' + header + '（被删或改名 → 依赖它的调用面已断）');
  let depth = 0, opened = false;
  for (let i = start; i < src.length; i++) {
    const c = src[i];
    if (c === '{') { depth++; opened = true; }
    else if (c === '}') { depth--; if (opened && depth === 0) return src.slice(start, i + 1); }
  }
  throw new Error(header + ' 花括号不配平');
}

const DIRCOPY = grab(IPCFS, 'async function _copyDirRecursive(');

test('① 单文件失败不中止整棵树：收集失败 + allSettled 等全部 worker 退出', () => {
  assert.ok(/failed\.push\(/.test(DIRCOPY), '失败文件必须被收集（禁 throw 掀桌）');
  assert.ok(/Promise\.allSettled\(/.test(DIRCOPY),
    '必须 allSettled：旧 Promise.all 首错即 reject → 后台 worker 继续复制，界面与磁盘分家');
  assert.ok(!/await Promise\.all\(Array\.from\(\{ length: Math\.min\(CONC/.test(IPCFS),
    '禁回潮：`Promise.all(Array.from(...))` 首错即 reject 的写法（会留下「假失败 + 真落盘」）');
  assert.ok(/if \(rejected\) throw rejected\.reason;/.test(DIRCOPY), '取消仍要整体中止（worker 退完再抛）');
  assert.ok(/if \(_copyCancelled\(streamId\)\) throw _cancelErr\(streamId\);/.test(DIRCOPY), '取消检查必须在循环里');
});

test('② 跑不动的条目不静默：readdir / stat / 非普通文件三处都记账', () => {
  assert.ok(/skipped\.push\(\{ rel: relBase \|\| '\.', why: 'readdir-failed' \}\)/.test(DIRCOPY), 'readdir 失败必须记账');
  assert.ok(/skipped\.push\(\{ rel: rel, why: 'not-regular' \}\)/.test(DIRCOPY), '特殊文件（非普通文件）必须记账');
  assert.ok(/why: 'stat-failed'/.test(DIRCOPY), 'stat 失败必须记账');
  assert.ok(!/catch \{ return; \}/.test(DIRCOPY), '禁回潮：readdir 失败直接 return（整棵子树静默消失）');
});

test('③ 目录复制内禁事后同目录去重：树必须被忠实复现', () => {
  assert.ok(!/_tryLocalDeduplicate\(/.test(DIRCOPY),
    '目录复制内不得做事后指纹去重（会把「同内容不同名」的文件静默删掉 = 数据丢失）');
  assert.ok(/_txMarkLanded\(streamId, out, out\)/.test(DIRCOPY), '落地登记必须是最终路径本身');
});

test('④ 单文件失败当场清理半成品（不留垃圾给下次启动）', () => {
  assert.ok(/try \{ _txUnregister\(streamId, out\); \} catch/.test(DIRCOPY), '必须注销事务登记');
  assert.ok(/try \{ fs\.unlinkSync\(out\); \}/.test(DIRCOPY), '必须删掉半截文件');
  assert.ok(/\[COPY_PARTIAL\] copied=' \+ res\.copied \+ ' failed=' \+ res\.failed\.length \+ ' skipped=' \+ res\.skipped\.length/.test(IPCFS),
    '部分失败结论必须编进 message（跨 IPC 只有 message 能活）');
});

test('⑤ 复制事务可终结：selfTx 自结算（否则 copy-tx.json 永远挂 pending）', () => {
  assert.ok(/const selfTx = !streamId;/.test(PRELOAD), 'preload 必须知道事务 id 是不是自己生成的');
  assert.ok(/if \(selfTx\) \{ try \{ ipcRenderer\.invoke\('qqqide:fs:copyTxEnd', sid\)/.test(PRELOAD),
    '自生成事务必须在 settle 时终结（现场：pending 卡片挂到 6.7MB 台账，无人回收）');
});

test('⑥ 解析器实测：壳层 message → 上屏所需的四个事实', () => {
  const dom = new JSDOM('<!doctype html><html><body></body></html>', { url: 'https://qqq.test/', runScripts: 'outside-only' });
  vm.runInContext(ROAM_FAIL, dom.getInternalVMContext());
  const F = dom.window.qqqRoamFail;
  assert.ok(F && typeof F.copyDetailOf === 'function', 'qqqRoamFail 必须暴露 copyDetailOf');
  assert.ok(typeof F.copyReasonOf === 'function', 'qqqRoamFail 必须暴露 copyReasonOf');

  const real = "Error invoking remote method 'qqqide:fs:copyFile': Error: [COPY_PARTIAL] copied=59286 failed=1 skipped=0;"
    + ' first="tmp/eflow-hardening/audit-fail/_qqq/alphal/rule/project.txt.ef2bak-202612091201" | ENOENT: ENOENT: no such file or directory, open \'E:\\x\'';
  const d = F.copyDetailOf({ message: real });
  assert.ok(d, '真实报错必须能解析出部分失败载荷');
  assert.strictEqual(d.copied, 59286);
  assert.strictEqual(d.failed, 1);
  assert.strictEqual(d.skipped, 0);
  assert.strictEqual(d.first, 'tmp/eflow-hardening/audit-fail/_qqq/alphal/rule/project.txt.ef2bak-202612091201');
  assert.strictEqual(d.code, 'ENOENT');

  const d2 = F.copyDetailOf({ message: '[COPY_PARTIAL] copied=5 failed=0 skipped=2; first-skip="node_modules/.bin/x" | symlink' });
  assert.ok(d2 && d2.skipped === 2 && d2.code === 'symlink', '只有跳过项（无失败）也必须能解析');
  assert.strictEqual(F.copyReasonOf('symlink'), '符号链接/特殊文件不支持复制');
  assert.strictEqual(F.copyReasonOf('readdir-failed'), '没有权限（拒绝访问）');

  assert.strictEqual(F.copyDetailOf({ message: 'plain EACCES error' }), null, '普通报错不得被误当部分失败');
  assert.strictEqual(F.copyDetailOf(null), null);

  assert.strictEqual(F.copyReasonOf('ENOENT'), '源文件在复制过程中消失或被改名', '源文件消失必须说人话');
  assert.strictEqual(F.copyReasonOf('readdir:EPERM'), '没有权限（拒绝访问）', '带前缀的错误码也要能被分类');
  assert.strictEqual(F.copyReasonOf(''), '操作失败', '空码兜底不得崩');
});

test('⑦ 卡片必须写清「复制了多少 / 哪个 / 为什么」（禁只写 N 项失败）', () => {
  const fn = grab(ROAM_BOOT, 'function _pasteFailSummary()');
  assert.ok(/goods\.roam\.copyPartial/.test(fn), '摘要必须用「未完整复制：已复制 {0} 个，{1} 个失败」');
  assert.ok(/goods\.roam\.copyFirst/.test(fn), '摘要必须带首个失败文件名');
  assert.ok(/copyReasonOf/.test(fn), '摘要必须带原因（禁只有红字）');
  assert.ok(/goods\.roam\.copySkipped/.test(fn), '有跳过项时必须报数');
  assert.ok(/_cd = qqqRoamFail\.copyDetailOf\(_f\)/.test(ROAM_BOOT), '失败分支必须解析详情');
  assert.ok(/firstDetail = _cd;/.test(ROAM_BOOT), '首个部分失败载荷必须被记住（供摘要使用）');
});

test('⑨ 目录联接 / 符号链接：默认保留为链接（不跟入），退路按内容复制且带循环守卫', () => {
  // 现场实测（本机，2026-12-09）：资源管理器的复制引擎是「跟入并复制内容」——同卷 E:→E:、跨卷 E:→F:
  // 两次都把 junction 复制成了真目录 + 内容。跟入 ⇒ 环路即无限递归、目标内容被复制成第二份（GB 级）。
  // 本引擎默认反过来：保留链接（结构忠实、零重复字节、结构上不可能成环）。
  assert.ok(/fs\.promises\.readlink\(full\)/.test(DIRCOPY), '必须读出链接指向（上屏要点名 rel → target）');
  assert.ok(/\{ type: 'junction', arg: absTarget, how: 'junction' \}/.test(DIRCOPY), 'Windows 目录符号链接要特权 → 必须退到 junction');
  assert.ok(/\{ type: 'file', arg: target, how: 'link' \}/.test(DIRCOPY), '文件链接先试保留');
  assert.ok(/how: 'materialized'/.test(DIRCOPY), '目标卷不支持链接时必须能退到「按内容复制」');
  assert.ok(/ancestors\.has\(key\)/.test(DIRCOPY) && /why: 'link-loop'/.test(DIRCOPY), '跟入必须带循环守卫（指回祖先 → 跳过，禁无限递归）');
  assert.ok(/depth >= 8/.test(DIRCOPY), '跟入必须有深度上限');
  assert.ok(!/if \(ent\.isSymbolicLink\(\)\) \{ await walk\(/.test(DIRCOPY), '禁把符号链接当目录递归（天真跟入 = 环路风险）');
  assert.ok(!/why: 'symlink'/.test(DIRCOPY), '禁回潮：!ent.isFile() 一律当 symlink 丢弃（junction 子树既不复制也不报数）');
});

test('⑩ 卡片必须写清链接去哪了（保留为链接 / 按内容复制）', () => {
  const fn = grab(ROAM_BOOT, 'function _pasteLinkSuffix()');
  assert.ok(/goods\.roam\.copyLinksKept/.test(fn), '保留为链接必须报数 + 点名（rel → target）');
  assert.ok(/goods\.roam\.copyLinksFollowed/.test(fn), '按内容复制必须报数');
  assert.ok(/_pasteBase\(l\.rel\) \+ ' → ' \+ _pasteBase\(l\.target\)/.test(grab(ROAM_BOOT, 'function _linkLabel(l)')), '点名必须带目标（只报名字看不出它指回哪儿）');
  const done = grab(ROAM_BOOT, 'function _ioastFinish()');
  assert.ok(/_pasteLinkSuffix\(\)/.test(done), '成功收尾也必须带链接处置（否则「复制完了」会掩盖「这几个目录不是真副本」）');
  assert.ok(/_pasteLinkSuffix\(\)/.test(grab(ROAM_BOOT, 'function _pasteFailSummary()')), '失败摘要也要带');
});

test('⑪ 链接统计走旁路通道：壳层暂存 → preload 暴露 → 渲染层在 copyTxEnd 之前取', () => {
  assert.ok(/_stashLinks\(streamId, res\.links\)/.test(IPCFS), '壳层必须把链接处置结果按 streamId 暂存');
  assert.ok(/ipcMain\.handle\('qqqide:fs:copyLinks'/.test(IPCFS), '必须有查询入口');
  assert.ok(/copyLinks: \(streamId: string\) => ipcRenderer\.invoke\('qqqide:fs:copyLinks'/.test(PRELOAD), 'preload 必须暴露 copyLinks');
  const i = ROAM_BOOT.indexOf('bridge.fs.copyLinks(streamId)');
  const j = ROAM_BOOT.indexOf('bridge.fs.copyTxEnd(streamId)');
  assert.ok(i > 0 && j > i, '必须先取链接统计再终结事务（copyTxEnd 是壳层收尾销毁点）');
});

test('⑧ ioast 耗时只印整数秒（旧实现每 0.5s 跳一次小数）', () => {
  assert.ok(/Math\.max\(0, Math\.floor\(opts\.elapsed\)\)/.test(IOAST), '耗时必须取整到秒');
  assert.ok(!/opts\.elapsed\.toFixed\(1\) \+ 's'/.test(IOAST), '禁回潮：小数秒（14.5s → 15.0s 半秒一跳）');
});

// ══════════════════════ 跨平台保真（macOS / Linux）══════════════════════
// 旧实现多处按「Windows 的实际情况」写，到了 POSIX 上是空转或净损害：
//   · 空目录从来不创建（只把目录当文件的父目录隐式 mkdir）
//   · 执行位/mtime 不保留（脚本复制完不能用、增量构建全量重建）
//   · fs:remove 的只读 chmod 没加平台守卫（POSIX 上改的是权限本身，对目录去掉 x 位 = 更坏）
//   · 分隔符「含反斜杠就是 Windows」（POSIX 上反斜杠是合法文件名字符）

test('⑫ 空目录必须落盘：目录单独记账 + 先铺骨架 + 时间戳最后回写', () => {
  assert.ok(/const dirs: Array<\{ rel: string/.test(DIRCOPY), '目录必须单独记账（只靠文件的父目录隐式 mkdir → 空目录全部静默消失）');
  assert.ok(/dirs\.push\(\{ rel: rel, mode: dst\.mode/.test(DIRCOPY), '逐目录记元数据');
  assert.ok(/dirs\.push\(\{ rel: '', mode: rootStat\.mode/.test(DIRCOPY), '根目录自身也要记（否则顶层目录带着「刚刚创建」的时间戳）');
  const skeleton = DIRCOPY.indexOf('for (const d of dirs)');
  const workers = DIRCOPY.indexOf('const worker = async');
  assert.ok(skeleton > 0 && skeleton < workers, '目录骨架必须在 worker 开工前铺完（空目录才一定存在）');
  assert.ok(/await fs\.promises\.mkdir\(path\.join\(dest, d\.rel\), \{ recursive: true \}\)/.test(DIRCOPY), '骨架必须真建目录');
  const tail = DIRCOPY.lastIndexOf('await _preserveMeta(abs, d)');
  assert.ok(tail > DIRCOPY.indexOf('Promise.allSettled'), '目录时间戳必须在 worker 全部退出后回写（孩子创建会顶掉父目录 mtime）');
});

test('⑬ 执行位与 mtime 保真：唯一机 _preserveMeta，两条复制路径都过它', () => {
  assert.ok(/async function _preserveMeta\(out: string, st: any\)/.test(IPCFS), '必须有唯一机');
  assert.ok(/const _POSIX_FS = process\.platform !== 'win32';/.test(IPCFS), 'POSIX 判定必须一处');
  assert.ok(/if \(_POSIX_FS && st && typeof st\.mode === 'number'\)/.test(IPCFS), 'mode 只在 POSIX 回写（Windows 的 chmod 只映射只读位）');
  assert.ok(/await fs\.promises\.chmod\(out, st\.mode & 0o777\)/.test(IPCFS), '必须按源 mode 回写');
  assert.ok(/await fs\.promises\.utimes\(out, st\.atime, st\.mtime\)/.test(IPCFS), 'mtime 两平台都必须回写（增量构建按它判新旧）');
  assert.ok(/await _preserveMeta\(dest, st\);/.test(IPCFS), '单文件路径必须调');
  assert.ok(/await _preserveMeta\(out, f\);/.test(DIRCOPY), '目录复制里的每个文件必须调');
  assert.ok(/fs\.createReadStream\(f\.abs/.test(DIRCOPY), '目录复制仍须流式（不吃内存），只在流式路径上加元数据回写');
});

test('⑭ fs:remove 的只读摘除只在 Windows；POSIX 禁改权限位', () => {
  assert.ok(/if \(process\.platform === 'win32' && \(code === 'EPERM' \|\| code === 'EACCES'\)\)/.test(IPCFS),
    'chmod 必须有 win32 守卫（POSIX 上删文件权限取决于父目录，改目标文件无效）');
  assert.ok(/chmod\(p, isDir \? 0o777 : 0o666\)/.test(IPCFS),
    '目录必须用 0o777——0o666 去掉 x 位会让整棵子树立刻不可进入（比删不掉更坏）');
  assert.ok(!/await fs\.promises\.chmod\(p, 0o666\)/.test(IPCFS), '禁回潮：无守卫的统一 chmod 0o666');
  assert.ok(/const transient = code === 'EBUSY'/.test(IPCFS), '退避重试本身保留（两平台都受益）');
});

test('⑮ 分隔符判定唯一机 sepOf：POSIX 上反斜杠是合法文件名字符', () => {
  const SEPOF = grab(ROAM_JS, 'function sepOf(p) {');
  const win = { navigator: { platform: 'Win32' } };
  vm.createContext(win);
  vm.runInContext(SEPOF, win);
  assert.strictEqual(win.sepOf('/Users/a' + BS + 'b/c'), '/', '起始 / → POSIX（父路径带反斜杠不得把子项拼错目录）');
  assert.strictEqual(win.sepOf('C:' + BS + 'x'), BS, '盘符 → Windows');
  assert.strictEqual(win.sepOf('C:/x'), BS, '盘符 + 正斜杠 → 仍按 Windows');
  assert.strictEqual(win.sepOf(BS2 + 'srv' + BS + 'share'), BS, 'UNC → Windows');
  assert.strictEqual(win.sepOf('/home/x'), '/', 'POSIX 绝对路径 → /');
  assert.strictEqual(win.sepOf('bare-name'), BS, '裸名 → 按平台（Win32）');
  const linux = { navigator: { platform: 'Linux x86_64' } };
  vm.createContext(linux);
  vm.runInContext(SEPOF, linux);
  assert.strictEqual(linux.sepOf('bare-name'), '/', '裸名 → 按平台（Linux）');
  // 全部拼路径处必须过它（禁第二套判定）
  const bad1 = 'indexOf(\'' + BS2 + '\') >= 0 ?';
  assert.ok(!ROAM_JS.includes(bad1), '禁回潮：q2-roam.js 里「含反斜杠就当 Windows」');
  assert.ok(!ROAM_BOOT.includes(bad1), '禁回潮：q2-roam-boot.js 里同上（3 处应全部改走 sepOf）');
  assert.ok(/var sep = sepOf\(dest\);/.test(ROAM_BOOT), '_uniqueDestPath 必须走 sepOf');
  assert.ok((ROAM_BOOT.match(/var sep = sepOf\(currentPath\);/g) || []).length === 2, '两处粘贴路径必须走 sepOf');
  assert.ok(/return a \+ sepOf\(a\) \+ b;/.test(ROAM_JS), 'pathJoin 必须走 sepOf');
});

test('⑯ 链接文案平台无关：POSIX 上不该叫「目录联接」', () => {
  const zh = JSON.parse(fs.readFileSync(path.join(ROOT, 'server-app', 'locales', 'zh.json'), 'utf8'));
  const g = zh.goods.roam;
  assert.ok(!/目录联接/.test(g.copyLinksKept), '卡片文案必须是平台无关的「链接」（目录联接是 Windows 术语）');
  assert.ok(!/目录联接/.test(g.copyLinksFollowed), '同上');
  assert.ok(/\{0\}/.test(g.copyLinksKept) && /\{1\}/.test(g.copyLinksKept), '占位符不得丢');
  assert.ok(!/目录联接/.test(ROAM_BOOT.slice(ROAM_BOOT.indexOf('function _pasteLinkSuffix'), ROAM_BOOT.indexOf('function _pasteFailSummary'))),
    '代码里的兜底中文也必须同步（否则缺键时又冒回旧术语）');
});
