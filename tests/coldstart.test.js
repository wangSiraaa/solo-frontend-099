// 冷开进页质检（第三段）：
//   · 首发体量 ≤132KB，仅岩层索引与展区摘要，切片/标注引擎一律动态载入；
//   · 服务端首屏 API 只露索引与摘要，不夹带切片数据；
//   · 点开具体剖面后清单与切片才可按需取到。

import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import os from 'node:os';
import path from 'node:path';
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';
import { generateSection, generateCatalog } from '../scripts/generate.js';
import { createServer } from '../src/server/server.js';
import { LendingService } from '../src/lending/service.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const COLD_BUDGET = 132 * 1024;

let server;
let base;
let tmp;

// 递归收集静态 import（动态 import() 不计入首发）
function staticImportsOf(file, seen = new Set()) {
  if (seen.has(file)) return [];
  seen.add(file);
  const src = fs.readFileSync(file, 'utf8');
  const out = [file];
  const re = /^\s*import\s+(?:[\w*{}\s,]+\s+from\s+)?['"]([^'"]+)['"]/gm;
  let m;
  while ((m = re.exec(src)) !== null) {
    const spec = m[1];
    if (!spec.startsWith('.')) continue;
    const resolved = path.resolve(path.dirname(file), spec);
    out.push(...staticImportsOf(resolved, seen));
  }
  return out;
}

before(async () => {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'strata-cold-'));
  const cfg = { id: 'sec-cold', name: '冷开剖面', seed: 3, width: 4096, height: 384, layerCount: 5, fossilCount: 12 };
  const manifest = generateSection(cfg, path.join(tmp, 'tiles'));
  fs.writeFileSync(path.join(tmp, 'catalog.json'), JSON.stringify(generateCatalog([manifest])));
  fs.writeFileSync(path.join(tmp, 'sections.json'), JSON.stringify([{
    id: manifest.id, name: manifest.name, width: manifest.width, height: manifest.height,
    layers: manifest.layers.length, fossilCount: manifest.fossils.length, maxLevel: manifest.maxLevel,
    summary: `${manifest.layers.length} 套岩层 · 化石锚点 ${manifest.fossils.length} 处`,
  }]));
  const zones = [{ id: 'zone-a', name: '甲展区', approvalOpen: true, quota: 4 }];
  fs.writeFileSync(path.join(tmp, 'zones.json'), JSON.stringify(zones));
  const lending = new LendingService({ zones });
  server = createServer({ rootDir: ROOT, runtimeDir: tmp, lending });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  base = `http://127.0.0.1:${server.address().port}`;
});

after(() => server?.close());

test('首发体量封顶 132KB：仅入口页与引导脚本，引擎全部动态导入', () => {
  const html = fs.readFileSync(path.join(ROOT, 'web', 'index.html'), 'utf8');
  const mainJs = path.join(ROOT, 'web', 'main.js');

  // 页面只许引一个引导脚本
  const scripts = [...html.matchAll(/<script[^>]+src="([^"]+)"/g)].map((m) => m[1]);
  assert.deepEqual(scripts, ['/web/main.js'], '冷开页面只应加载引导脚本');

  // 引导脚本不得静态引入查看器/外借引擎（动态 import() 允许）
  const mainSrc = fs.readFileSync(mainJs, 'utf8');
  const statics = staticImportsOf(mainJs);
  assert.deepEqual(statics, [mainJs], '引导脚本不应有任何静态依赖');
  assert.ok(!/^\s*import\s+[^(']/m.test(mainSrc), '引导脚本只许动态 import()');
  assert.ok(mainSrc.includes("import('/src/viewer/web/viewer-app.js')"), '查看器引擎须动态载入');
  assert.ok(mainSrc.includes("import('/web/lending-panel.js')"), '外借面板须动态载入');

  // 首发字节 = 入口页 + 引导脚本（及其静态闭包）
  const coldBytes = Buffer.byteLength(html)
    + statics.reduce((n, f) => n + fs.statSync(f).size, 0);
  assert.ok(
    coldBytes <= COLD_BUDGET,
    `首发体量 ${(coldBytes / 1024).toFixed(1)}KB 超 132KB 预算`,
  );
});

test('冷开首屏 API 只露岩层索引与展区摘要，不夹带切片', async () => {
  const res = await fetch(`${base}/api/index`);
  assert.equal(res.status, 200);
  const body = await res.json();
  assert.ok(Array.isArray(body.sections) && body.sections.length === 1);
  assert.ok(body.sections[0].summary, '索引须带展区摘要');
  assert.ok(Array.isArray(body.zones));
  const raw = JSON.stringify(body);
  assert.ok(!raw.includes('tiles') && !raw.includes('RTIL'), '索引不得夹带切片数据');
  assert.ok(Buffer.byteLength(raw) < 8 * 1024, '索引载荷应保持轻小');

  // 静态入口可达
  const home = await fetch(`${base}/`);
  assert.equal(home.status, 200);
  assert.match(await home.text(), /岩层剖面阅览器/);
  const main = await fetch(`${base}/web/main.js`);
  assert.equal(main.status, 200);
});

test('点开剖面后：清单与切片按需可取，切片为运行期现算格式', async () => {
  const mf = await (await fetch(`${base}/api/sections/sec-cold/manifest`)).json();
  assert.equal(mf.width, 4096);
  assert.ok(mf.levels.length >= 3, '应含多级金字塔');
  assert.ok(Array.isArray(mf.fossils) && mf.fossils.length === 12, '清单须带化石锚点名录');

  const tileRes = await fetch(`${base}/api/sections/sec-cold/tiles/0/0/0`);
  assert.equal(tileRes.status, 200);
  const bytes = new Uint8Array(await tileRes.arrayBuffer());
  assert.deepEqual([...bytes.subarray(0, 4)], [0x52, 0x54, 0x49, 0x4c], '切片应为 RTIL 现算格式');

  const miss = await fetch(`${base}/api/sections/sec-cold/tiles/9/0/0`);
  assert.equal(miss.status, 404);
});

test('外借 API 走通：提交定版标注单→签借条→投影可读', async () => {
  const res = await fetch(`${base}/api/sheets`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      sheetId: 'sheet-api-1', version: 1, zoneId: 'zone-a',
      items: [{ specimenNo: 'FS-0001', layer: '粉砂岩' }],
    }),
  });
  assert.equal(res.status, 201);
  const body = await res.json();
  assert.equal(body.status, 'approved');
  assert.equal(body.slip.id, 'SLIP-sheet-api-1-v1');

  const slips = await (await fetch(`${base}/api/slips`)).json();
  assert.ok(slips.slips.some((s) => s.id === 'SLIP-sheet-api-1-v1'));

  // 换版另签，旧借条仍在且未改
  const res2 = await fetch(`${base}/api/sheets`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      sheetId: 'sheet-api-1', version: 2, zoneId: 'zone-a',
      items: [{ specimenNo: 'FS-0001', layer: '粉砂岩' }, { specimenNo: 'FS-0002', layer: '页岩' }],
    }),
  });
  assert.equal(res2.status, 201);
  const slips2 = await (await fetch(`${base}/api/slips`)).json();
  const v1 = slips2.slips.find((s) => s.id === 'SLIP-sheet-api-1-v1');
  assert.equal(v1.items.length, 1, '旧借条终身冻结，不得被新版改写');
});
