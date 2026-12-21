// ci/tests/paste-anchor.test.js — 粘贴锚点协议唯一真理（core/paste-anchor.js）+ AI 素材清单投影回归守卫
// 钉四件事：
//   ① 令牌格式/解析（引号式 | 裸名式 | 空 sha 旧式）与渲染层同语法；
//   ② 候选根顺序 = {文档目录}/_qqqvault → {文档目录} → {工作空间根}/_qqqvault → {工作空间根}；
//   ③ projectForAI：只增不改 / 幂等 / 绝对路径 + 类型 + sha 校验 / 无解如实 UNRESOLVED / 旧式截断名前缀补偿；
//   ④ 消费方零协议副本（载入页都引 core/paste-anchor.js；渲染层消费 QQQPasteAnchor；AI 层 gateForAI 接投影）。
'use strict';
const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const ROOT = path.join(__dirname, '..', '..');
const TMP = path.join(ROOT, '_qqq', 'tmp', 'pa-test-' + process.pid);

global.window = global;
global.qqqMediaKinds = require(path.join(ROOT, 'server-app', 'core', 'media-kinds.js'));
const PA = require(path.join(ROOT, 'server-app', 'core', 'paste-anchor.js'));

test('令牌：format ↔ parse 往返（裸名式 / 引号式 / 空 sha 旧式）', () => {
  const t = PA.format('6189A29F86E1', 'beian-badge.png');
  assert.strictEqual(t, '\u{1F4CE}6189a29f86e1:beian-badge.png');
  const q = PA.format('abcdef123456', '松尾早人 - x.mp3');
  assert.strictEqual(q, '\u{1F4CE}abcdef123456:"松尾早人 - x.mp3"');

  const refs = PA.parse('x ' + t + ' y ' + q + ' z');
  assert.strictEqual(refs.length, 2);
  assert.strictEqual(refs[0].sha, '6189a29f86e1');
  assert.strictEqual(refs[0].name, 'beian-badge.png');
  assert.strictEqual(refs[0].quoted, false);
  assert.strictEqual(refs[1].name, '松尾早人 - x.mp3');
  assert.strictEqual(refs[1].quoted, true);

  const old = PA.parse('\u{1F4CE}:plain.txt');
  assert.strictEqual(old.length, 1);
  assert.strictEqual(old[0].sha, '');
  assert.strictEqual(old[0].name, 'plain.txt');

  assert.strictEqual(PA.parse('plain text no tokens').length, 0);
  assert.notStrictEqual(PA.regex(), PA.regex(), 'regex() 每次新实例（lastIndex 不跨视口共享）');
});

test('候选根：文档目录 _qqqvault → 文档目录 → 工作空间根 _qqqvault → 工作空间根', () => {
  assert.deepStrictEqual(
    PA.baseDirs('E:\\proj\\docs\\a.md', { wsRoot: 'E:/proj' }),
    ['E:\\proj\\docs\\_qqqvault', 'E:\\proj\\docs', 'E:/proj/_qqqvault', 'E:/proj']
  );
  assert.deepStrictEqual(
    PA.baseDirs('/home/q/docs/a.md', { wsRoot: '' }),
    ['/home/q/docs/_qqqvault', '/home/q/docs']
  );
  assert.deepStrictEqual(
    PA.baseDirs('E:\\proj\\docs', { wsRoot: '', sourceIsDir: true }),
    ['E:\\proj\\docs\\_qqqvault', 'E:\\proj\\docs']
  );
  assert.deepStrictEqual(PA.baseDirs('', { wsRoot: '' }), []);
});

test('projectForAI：只增不改 + 绝对路径/类型/sha 校验 + UNRESOLVED + 前缀补偿 + 幂等', async () => {
  fs.rmSync(TMP, { recursive: true, force: true });
  const docs = path.join(TMP, 'docs');
  const vault = path.join(docs, '_qqqvault');
  fs.mkdirSync(vault, { recursive: true });
  const png = Buffer.from([0x89, 0x50, 0x4e, 0x47, 1, 2, 3, 4]);
  const picPath = path.join(vault, 'pic.png');
  const binPath = path.join(vault, 'other.bin');
  fs.writeFileSync(picPath, png);
  fs.writeFileSync(binPath, Buffer.from('bin'));
  const docPath = path.join(docs, 'note.md');
  const sha12 = crypto.createHash('sha256').update(png).digest('hex').slice(0, 12);

  const bridge = {
    fs: {
      list: async (p) => {
        const ents = fs.readdirSync(p, { withFileTypes: true });
        return ents.map((e) => {
          const full = path.join(p, e.name);
          let size = 0;
          try { size = fs.statSync(full).size; } catch { size = 0; }
          return { name: e.name, isDir: e.isDirectory(), size: size };
        });
      },
      stat: async (p) => {
        const s = fs.statSync(p);
        return { isDir: s.isDirectory(), size: s.size };
      }
    },
    hash: {
      file: async (p) => ({ sha256: crypto.createHash('sha256').update(fs.readFileSync(p)).digest('hex') })
    }
  };

  const docText = '看这个：\n\n\u{1F4CE}' + sha12 + ':pic.png\n还有个 \u{1F4CE}deadbeef1234:missing.png\n旧式 \u{1F4CE}:other\n';
  try {
    const out = await PA.projectForAI(docText, { sourcePath: docPath, wsRoot: TMP, bridge });
    assert.ok(out.startsWith(docText), '正文必须逐字保留（只增不改）');
    assert.ok(out.includes('═══ PASTED MATERIALS'));
    assert.ok(out.includes(picPath), '应给出解析后的绝对路径');
    assert.ok(out.includes('image'), '类型 = image');
    assert.ok(out.includes('sha256 ✓'), 'sha 校验通过');
    assert.ok(out.includes('analyze_image'), '图片给 analyze_image 提示');
    assert.ok(out.includes('UNRESOLVED') && out.includes('missing.png'), '无解必须如实报');
    assert.ok(out.includes('name prefix → other.bin'), '旧式截断名按唯一前缀补偿');

    const again = await PA.projectForAI(out, { sourcePath: docPath, wsRoot: TMP, bridge });
    assert.strictEqual(again, out, '幂等：已带清单不再追加');

    const bad = await PA.projectForAI('\u{1F4CE}ffffffffffff:pic.png', { sourcePath: docPath, wsRoot: TMP, bridge });
    assert.ok(bad.includes('MISMATCH'), 'sha 不符必须标 MISMATCH');

    const noop = 'no anchors here';
    assert.strictEqual(await PA.projectForAI(noop, { sourcePath: docPath, bridge }), noop);
  } finally {
    fs.rmSync(TMP, { recursive: true, force: true });
  }
});

test('消费方零副本：载入页都引 core/paste-anchor.js；渲染层 / AI 层共消费同一模块', () => {
  const html = fs.readFileSync(path.join(ROOT, 'server-app', 'index.html'), 'utf8');
  assert.ok(/core\/paste-anchor\.js/.test(html), 'index.html 未载入 core/paste-anchor.js');
  const aiHtml = fs.readFileSync(path.join(ROOT, 'server-app', 'ai-panel', 'index.html'), 'utf8');
  assert.ok(/core\/paste-anchor\.js/.test(aiHtml), 'ai-panel/index.html 未载入 core/paste-anchor.js');
  assert.ok(/core\/media-kinds\.js/.test(aiHtml), 'ai-panel/index.html 未载入 core/media-kinds.js（投影按它列类型）');
  const sw = fs.readFileSync(path.join(ROOT, 'server-app', 'service-worker.js'), 'utf8');
  assert.ok(sw.includes("'./core/paste-anchor.js'"), 'SW 预缓存缺 core/paste-anchor.js');

  for (const rel of ['core/viewport-machine.js', 'core/paste-router.js', 'core/qqq-codelens.js']) {
    const src = fs.readFileSync(path.join(ROOT, 'server-app', rel), 'utf8');
    assert.ok(src.includes('QQQPasteAnchor'), rel + ' 应消费 QQQPasteAnchor（唯一真理）');
    assert.ok(src.indexOf('[a-fA-F0-9]{0,64}') === -1, rel + ' 仍有令牌正则副本');
  }
  const cg = fs.readFileSync(path.join(ROOT, 'server-app', 'ai-panel', 'content-gateway.js'), 'utf8');
  assert.ok(cg.includes('gateForAI') && cg.includes('projectForAI'), '内容门应导出 gateForAI 并接投影');
  const ae = fs.readFileSync(path.join(ROOT, 'server-app', 'ai-panel', 'agent-exec.js'), 'utf8');
  assert.ok(ae.includes('gateForAI') && ae.includes('sourcePath'), '工具结果应带 sourcePath 过 gateForAI');
  const pp = fs.readFileSync(path.join(ROOT, 'server-app', 'ai-panel', 'panel-pipeline.js'), 'utf8');
  assert.ok(pp.includes('gateForAI'), '附件读取应过 gateForAI');
  const sp = fs.readFileSync(path.join(ROOT, 'server-app', 'ai-panel', 'system-prompt.js'), 'utf8');
  assert.ok(sp.includes('projectForAI'), 'rule 预加载文档应投影');
});
