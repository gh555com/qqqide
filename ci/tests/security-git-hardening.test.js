// ci/tests/security-git-hardening.test.js — git 调用与「路径进字符串」两处硬化的接线守卫（静态源级）
//
// 语义（禁回潮）：
//   · 所有 git 调用一律在命令行上钉死 `-c core.fsmonitor=false`。
//     仓库 .git/config 里的 core.fsmonitor 可以是任意程序，`git status` / `diff` 会去执行它 ——
//     克隆来的、解包来的、别人递来的目录都等于一条外部命令执行路径（PR#29 的规则，取规则不取补丁）。
//   · 终端入口的路径绝不再进「会被再解析一次」的字符串（PR#27 的规则）：
//     旧写法把路径塞进 PowerShell 的双引号字符串里 → 路径里的 `$` / 反引号被插值；
//     cmd 那一支更危险（`%VAR%` 会被展开）。现在路径只作为单引号字面量出现在 -WorkingDirectory 上。
//   · 状态栏版本号 = 发布清单编号（只在发版时变），「这次重启跑没跑上新代码」看构建戳。
'use strict';
const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');

const ROOT = path.resolve(__dirname, '..', '..');
const read = (p) => fs.readFileSync(path.join(ROOT, p), 'utf8');
test('① 自动 git 调用（含定时 status 轮询）经唯一出口 _gitAutoArgs，三件套一次钉死', () => {
    const js = read('server-app/core/ai-viewport.js');
    // 唯一硬化前缀：fsmonitor + hooksPath + pager 三件套
    assert.ok(/var _GIT_AUTO_HARDEN = \['-c', 'core\.fsmonitor=false', '-c', 'core\.hooksPath=', '-c', 'core\.pager=cat'\];/.test(js),
        '必须定义唯一硬化前缀（core.fsmonitor / core.hooksPath / core.pager 三件套）');
    assert.ok(/function _gitAutoArgs\(args\) \{ return _GIT_AUTO_HARDEN\.concat\(args \|\| \[\]\); \}/.test(js),
        '必须有唯一出口 _gitAutoArgs（禁每处各写一遍）');
    // 定时 status 轮询（唯一每轮都跑的 git 调用）
    assert.ok(js.includes("args: _gitAutoArgs(['-C', proj.path, 'status', '--porcelain'])"),
        'badge 轮询必须走 _gitAutoArgs');
    assert.ok(!/args:\s*\['status'/.test(js), '不得留下裸 status 调用');
    // 其他自动调用（untracked cache 探测/开启）也不得裸起头
    assert.ok(!/args:\s*\['-C',/.test(js), 'ai-viewport 里不得残留裸 [-C …] 的 git 调用（一律经 _gitAutoArgs）');
    assert.ok(!/args:\s*\[\s*'-c'/.test(js), '不得在调用点手写 -c 前缀（前缀只住 _GIT_AUTO_HARDEN）');
});

test('② git 面板：唯一出口 _gitCmd 统一前置，且活动踢仍用原始 args', () => {
    const html = read('server-app/goods/git/git-ui.html');
    assert.ok(/var _GIT_HARDEN = \['-c', 'core\.fsmonitor=false'\];/.test(html), '必须定义唯一硬化前缀');
    assert.ok(/_GIT_HARDEN\.concat\(args/.test(html), '_gitCmd 必须把前缀拼到 args 前面');
    assert.ok(/_gitBadgeKick\(args, result\)/.test(html), '活动踢必须仍拿原始 args 判子命令（-c 会顶掉 args[0]）');
    // 任何 spawn 都不许再直接吃原始 args（否则绕过前缀）
    assert.ok(!/args: args, cwd: opts\.cwd/.test(html), '不许残留 args: args 的 spawn');
});

test('③ diff 窗：_g 统一前置 core.fsmonitor=false', () => {
    const html = read('server-app/goods/git/git-diff-window.html');
    assert.ok(/args:\['-c','core\.fsmonitor=false'\]\.concat\(a\|\|\[\]\)/.test(html),
        'diff 窗的 git 调用必须带硬化前缀');
});

test('④ 时间线扫描：execSync git 带硬化前缀', () => {
    const ts = read('shell/ipc-timeline.ts');
    assert.ok(/const gitArgs = \['-c', 'core\.fsmonitor=false'\]\.concat\(gitSub\);/.test(ts),
        '时间线 git diff 必须带硬化前缀');
    assert.ok(!/execSync\('git', \['diff'/.test(ts), '不得残留裸 execSync(git, [diff...])');
});

test('⑤ 终端入口：Windows 分支不再把路径塞进双引号字符串', () => {
    const ts = read('shell/ipc-misc.ts');
    // 旧写法：外层双引号 + 内层单引号包路径（$ 与反引号会被 PowerShell 插值）
    assert.ok(!/Set-Location -LiteralPath '\$\{safePath\}'/.test(ts), '禁回 "Set-Location -LiteralPath \'${safePath}\'" 的双引号写法');
    assert.ok(!/cd \/d """\$\{safePath\}"""/.test(ts), '禁回 cmd 的 """${safePath}""" 写法');
    // 新写法：路径只出现在 -WorkingDirectory 的单引号字面量里
    assert.ok(/-WorkingDirectory '\$\{safePath\}' -Verb RunAs/.test(ts), '两个分支都必须用 -WorkingDirectory 传目录');
    assert.ok(/absPath\.replace\(\/'\/g, "''"\)/.test(ts), '单引号字面量必须按 PS 规则加倍转义');
});

test('⑥ 状态栏版本号不随重启递增；构建戳改为悬停可见', () => {
    const js = read('server-app/core/shell-statusbar.js');
    assert.ok(/\$ver\.textContent = 'v' \+ \(boot\.version \|\| '\?'\);/.test(js), '版本号仍取 boot.version（发布清单编号）');
    assert.ok(/_BUILD_STAMP\.json/.test(js), '构建戳必须来自磁盘（不过 SW 缓存），悬停看到的是本次真实构建');
    assert.ok(!/boot\.version\s*\+\s*1/.test(js), '禁把版本号当作每次重启递增的东西');
});
