// 真机端质检（第一段）：对照旧工具整图硬灌，实测改版后
//   · 连续十二轮拖屏缩放：帧渲染 90 分位 ≤16.7ms、内存增幅 ≤16MB、驻留切片 ≤ 预算；
//   · 任一时刻只按视窗+紧邻缓冲取片，整幅大图绝不一次解码驻留；
//   · 化石注记在任意缩放/平移下紧贴世界坐标，连步撤回后画布零残影。

import { test, before } from 'node:test';
import assert from 'node:assert/strict';
import os from 'node:os';
import path from 'node:path';
import fs from 'node:fs';
import { generateSection } from '../scripts/generate.js';
import { Viewport } from '../src/viewer/core/viewport.js';
import { TileScheduler, tilesForViewport } from '../src/viewer/core/tile-scheduler.js';
import { TileCache } from '../src/viewer/core/tile-cache.js';
import { Compositor } from '../src/viewer/core/compositor.js';
import { AnnotationStore } from '../src/viewer/core/annotations.js';
import { CommandStack, addMarkerCmd, moveMarkerCmd, removeMarkerCmd } from '../src/viewer/core/undo.js';
import { FrameStats } from '../src/viewer/core/frame-stats.js';
import { TileQueue } from '../src/viewer/core/tile-queue.js';
import { MemorySurface, MARKER_COLOR } from '../src/viewer/node/surface-memory.js';
import { createFsLoader } from '../src/viewer/node/loader-fs.js';
import { LegacyViewer } from '../src/legacy/legacy-viewer.js';
import { mulberry32 } from '../src/shared/rng.js';

const MB = 1024 * 1024;
const gc = globalThis.gc?.bind(globalThis) ?? (() => {});
const BUDGET_IMMEDIATE = 8 * MB;
const BUDGET_PYRAMID = 24 * MB;
const VIEW_W = 960;
const VIEW_H = 500;

const CFG = { id: 'sec-perf', name: '性能剖面', seed: 7, width: 16000, height: 512, layerCount: 6, fossilCount: 24 };

let tmp;
let manifest;
let loader;

before(() => {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'strata-perf-'));
  manifest = generateSection(CFG, tmp);
  loader = createFsLoader(tmp);
});

function makeRig(strategy, budgetBytes) {
  const viewport = new Viewport(manifest.width, manifest.height, VIEW_W, VIEW_H);
  viewport.scale = 1;
  viewport.offsetX = 0;
  viewport.offsetY = (VIEW_H - manifest.height) / 2;
  viewport.clamp();
  const cache = new TileCache({ budgetBytes });
  const scheduler = new TileScheduler({ manifest, strategy, tileSize: 256 });
  const compositor = new Compositor({ cache, manifest, tileSize: 256 });
  const surface = new MemorySurface(VIEW_W, VIEW_H);
  const store = new AnnotationStore();
  const stack = new CommandStack(store);
  const queue = new TileQueue(loader, { concurrency: 4 });
  queue.onTile = (k, t) => cache.set(k, t);
  const frameStats = new FrameStats(600);
  const rig = {
    viewport, cache, scheduler, compositor, surface, store, stack, queue, frameStats,
    maxCacheBytes: 0,
    async frame() {
      const t0 = performance.now();
      const plan = scheduler.plan(viewport);
      const stats = compositor.render(surface, viewport, store, plan);
      const neededKeys = new Set(plan.needed.map((t) => t.key));
      if (strategy === 'immediate') cache.evictOutside(neededKeys);
      else cache.evictToBudget(new Set([...neededKeys, ...plan.prefetch.map((t) => t.key)]));
      frameStats.record(performance.now() - t0);
      const want = strategy === 'immediate' ? plan.needed : [...plan.needed, ...plan.prefetch];
      queue.request(CFG.id, want.filter((t) => !cache.has(t.key)));
      await queue.settle();
      if (cache.bytes > rig.maxCacheBytes) rig.maxCacheBytes = cache.bytes;
      return { plan, stats };
    },
  };
  return rig;
}

// 独立几何校验：计划取片必须全部落在 视窗外扩1圈 之内
function assertPlanWithinViewport(plan, viewport) {
  const rect = viewport.visibleWorldRect();
  const pad = 256 * 2 ** plan.level;
  for (const t of plan.needed) {
    const wpt = 256 * 2 ** t.level;
    const tx0 = t.tx * wpt;
    const ty0 = t.ty * wpt;
    const inside = tx0 <= rect.x + rect.w + pad && tx0 + wpt >= rect.x - pad
      && ty0 <= rect.y + rect.h + pad && ty0 + wpt >= rect.y - pad;
    assert.ok(inside, `tile ${t.key} 超出视窗+紧邻缓冲范围`);
  }
}

test('连续十二轮拖屏缩放：帧耗、内存、按需取片三项硬指标', async () => {
  const rig = makeRig('immediate', BUDGET_IMMEDIATE);
  const { viewport, store, stack } = rig;

  // 审阅途中钉上三枚化石注记
  stack.execute(addMarkerCmd({ id: store.nextId(), wx: 1200, wy: 260, specimenNo: 'FS-0001', layer: '细砂岩' }));
  stack.execute(addMarkerCmd({ id: store.nextId(), wx: 3200, wy: 300, specimenNo: 'FS-0002', layer: '页岩' }));
  stack.execute(addMarkerCmd({ id: store.nextId(), wx: 5100, wy: 240, specimenNo: 'FS-0003', layer: '灰岩' }));

  // 第 1 轮暖机后记录内存基线
  await runRound(rig, 1);
  gc();
  const heapBase = process.memoryUsage().heapUsed;

  for (let round = 2; round <= 12; round++) {
    await runRound(rig, round);
  }
  gc();
  const heapAfter = process.memoryUsage().heapUsed;
  const heapGrowth = heapAfter - heapBase;

  assert.ok(rig.frameStats.count >= 400, `应记录 400+ 帧，实际 ${rig.frameStats.count}`);
  assert.ok(rig.frameStats.p90 <= 16.7, `帧渲染 p90=${rig.frameStats.p90.toFixed(2)}ms 超 16.7ms`);
  assert.ok(heapGrowth <= 16 * MB, `十二轮后内存增幅 ${(heapGrowth / MB).toFixed(1)}MB 超 16MB`);
  assert.ok(rig.maxCacheBytes <= BUDGET_IMMEDIATE, `驻留切片峰值 ${(rig.maxCacheBytes / MB).toFixed(1)}MB 超预算`);

  // 按需取片：累计解码的不同切片必须远少于整幅（旧工具是全量 126 片第 0 级）
  const legacyL0Tiles = manifest.levels[0].cols * manifest.levels[0].rows;
  const totalTiles = manifest.levels.reduce((n, l) => n + l.cols * l.rows, 0);
  assert.ok(
    rig.queue.decodedKeys.size < legacyL0Tiles,
    `按需取片失效：解码 ${rig.queue.decodedKeys.size} 片 ≥ 旧工具全量 ${legacyL0Tiles} 片`,
  );
  assert.ok(rig.queue.decodedKeys.size < totalTiles * 0.8, '解码量应显著低于全图总量');

  async function runRound(r, round) {
    const dir = round <= 6 ? -1 : 1; // 前六轮向深部拖，后六轮拖回
    for (let f = 0; f < 16; f++) {
      viewport.panBy(dir * 48, 0);
      const { plan } = await r.frame();
      assertPlanWithinViewport(plan, viewport);
      assert.ok(r.cache.bytes <= BUDGET_IMMEDIATE, '驻留切片不得超预算');
    }
    for (let f = 0; f < 10; f++) {
      viewport.zoomAt(VIEW_W / 2, VIEW_H / 2, 1.08);
      await r.frame();
    }
    for (let f = 0; f < 10; f++) {
      viewport.zoomAt(VIEW_W / 2, VIEW_H / 2, 1 / 1.08);
      await r.frame();
    }
  }
});

test('对照演示：旧工具整图硬灌 vs 新版按需取片（帧耗/内存/取片量）', async () => {
  const legacy = new LegacyViewer();
  await legacy.loadAll(loader, CFG.id, manifest);

  // 旧工具：启动即全量解码整幅大图并常驻
  const l0 = manifest.levels[0];
  assert.equal(legacy.decodedTiles, l0.cols * l0.rows, '旧工具应全量解码第 0 级全部切片');
  assert.ok(legacy.decodedBytes > manifest.width * manifest.height * 4 * 0.9, '旧工具解码量≈整幅');

  // 新版跑一段相同轨迹
  const rig = makeRig('immediate', BUDGET_IMMEDIATE);
  const legacyFrames = new FrameStats(120);
  const vp = rig.viewport;
  for (let i = 0; i < 60; i++) {
    vp.panBy(-48, 0);
    const t0 = performance.now();
    legacy.render(rig.surface, vp); // 旧工具每帧整幅硬灌
    legacyFrames.record(performance.now() - t0);
    legacy.dirty = true;
    await rig.frame();
  }

  // 内存：旧工具整幅常驻 vs 新版驻留切片池
  assert.ok(
    legacy.residentBytes() > rig.maxCacheBytes * 4,
    `旧工具常驻 ${(legacy.residentBytes() / MB).toFixed(0)}MB 应远高于新版 ${(rig.maxCacheBytes / MB).toFixed(1)}MB`,
  );
  // 帧耗：旧工具 p90 显著更高（整幅复制+全图重采 vs 视窗内按需合成）
  assert.ok(
    legacyFrames.p90 > rig.frameStats.p90,
    `旧工具帧耗 p90=${legacyFrames.p90.toFixed(2)}ms 应高于新版 ${rig.frameStats.p90.toFixed(2)}ms`,
  );
  // 每帧搬运字节：旧工具整幅硬灌 vs 新版视窗取片
  const newFrameBytes = 12 * 256 * 256 * 4 + VIEW_W * VIEW_H * 4;
  assert.ok(legacy.frameCostBytes > newFrameBytes * 5, '旧工具单帧搬运量应数倍于新版');
});

test('化石注记坐标咬死：任意缩放平移不飘移，旧式屏幕锚点对照漂移', async () => {
  const rig = makeRig('immediate', BUDGET_IMMEDIATE);
  const { viewport, store, stack, surface } = rig;
  const TARGET = { wx: 4000, wy: 300 };
  stack.execute(addMarkerCmd({ id: store.nextId(), ...TARGET, specimenNo: 'FS-0042', layer: '灰岩' }));

  // 旧式标点：记下此刻的屏幕落点
  const startScreen = viewport.worldToScreen(TARGET.wx, TARGET.wy);
  const legacy = new LegacyViewer();
  legacy.addMarkerScreen(startScreen.x, startScreen.y, 'FS-0042');

  const rng = mulberry32(99);
  for (let i = 0; i < 40; i++) {
    if (rng() < 0.5) viewport.panBy((rng() - 0.5) * 160, (rng() - 0.5) * 90);
    else {
      const sp = viewport.worldToScreen(TARGET.wx, TARGET.wy);
      viewport.zoomAt(sp.x + (rng() - 0.5) * 120, sp.y + (rng() - 0.5) * 120, 0.75 + rng() * 0.6);
    }
    if (i % 5 === 4) { // 每隔几步把注记重新纳入视野，模拟专家回看点位
      const sp = viewport.worldToScreen(TARGET.wx, TARGET.wy);
      viewport.panBy(VIEW_W / 2 - sp.x, VIEW_H / 2 - sp.y);
    }
    await rig.frame();
    // 新版：世界坐标不变，屏幕落点=视口现算，像素级咬死
    const m = store.list()[0];
    assert.equal(m.wx, TARGET.wx);
    assert.equal(m.wy, TARGET.wy);
    const sp = viewport.worldToScreen(m.wx, m.wy);
    if (sp.x >= 0 && sp.y >= 0 && sp.x < VIEW_W && sp.y < VIEW_H) {
      const px = surface.getPixel(Math.round(sp.x), Math.round(sp.y));
      assert.deepEqual(px.slice(0, 3), MARKER_COLOR, `第 ${i} 步注记像素未钉在换算坐标上`);
    }
  }

  // 旧式屏幕锚点：同一串变换后，反推的世界坐标已偏离原定岩层缝隙
  const implied = legacy.impliedWorld(viewport, legacy.markers[0]);
  const drift = Math.hypot(implied.x - TARGET.wx, implied.y - TARGET.wy);
  assert.ok(drift > 5, `旧式标点应出现可测漂移（实测 ${drift.toFixed(1)} 世界像素）`);
});

test('连步撤销重做严格可逆，回退后画布不留任何幽灵标记', async () => {
  const rig = makeRig('immediate', BUDGET_IMMEDIATE);
  const { store, stack, surface } = rig;
  const initial = store.snapshot();

  const ids = [];
  for (let i = 0; i < 5; i++) {
    const id = store.nextId();
    ids.push(id);
    stack.execute(addMarkerCmd({ id, wx: 120 + i * 150, wy: 200 + i * 20, specimenNo: `FS-000${i + 1}`, layer: '页岩' }));
  }
  stack.execute(moveMarkerCmd(ids[0], { x: 120, y: 200 }, { x: 150, y: 210 }));
  stack.execute(moveMarkerCmd(ids[1], { x: 270, y: 220 }, { x: 300, y: 230 }));
  stack.execute(removeMarkerCmd(store.get(ids[2])));
  assert.equal(store.count, 4);
  const finalSnap = store.snapshot();

  await rig.frame();
  assert.ok(surface.countMarkerPixels() > 0, '渲染后应见注记像素');

  // 连撤 8 步：添→挪→删全部逆序回放
  for (let i = 0; i < 8; i++) {
    assert.ok(stack.canUndo, `第 ${i} 步应可撤`);
    stack.undo();
  }
  assert.equal(store.count, 0, '连撤 8 步后注记仓库应清空');
  assert.deepEqual(store.snapshot(), initial, '回退后仓库应与最初逐字节一致');
  assert.ok(!stack.canUndo);
  assert.ok(stack.canRedo);

  await rig.frame();
  await rig.frame(); // 连续两帧，排除单帧未刷新的假象
  assert.equal(surface.countMarkerPixels(), 0, '撤回后画布不得残留任何幽灵标记');
  assert.equal(surface.markerPixelsLastFrame, 0);

  // 重做 8 步：状态精确回到终点
  for (let i = 0; i < 8; i++) stack.redo();
  assert.deepEqual(store.snapshot(), finalSnap, '重做后应与终点状态一致');
  await rig.frame();
  assert.ok(surface.countMarkerPixels() > 0, '重做后注记应精确复原');

  // 再次连撤到底，依旧无残影
  for (let i = 0; i < 8; i++) stack.undo();
  await rig.frame();
  assert.equal(surface.countMarkerPixels(), 0, '再次连撤后仍不得有残影');
});

test('旧工具撤回留残影对照：删标后旧像素擦不掉', async () => {
  const legacy = new LegacyViewer();
  await legacy.loadAll(loader, CFG.id, manifest);
  const surface = new MemorySurface(VIEW_W, VIEW_H);
  const viewport = new Viewport(manifest.width, manifest.height, VIEW_W, VIEW_H);
  viewport.scale = 1;
  viewport.offsetX = -1000;
  viewport.offsetY = -6;

  legacy.addMarkerScreen(500, 250, 'FS-0099');
  legacy.render(surface, viewport);
  assert.ok(surface.countMarkerPixels() > 0, '旧工具应先画出标点');

  legacy.removeMarker('FS-0099');
  legacy.render(surface, viewport); // 旧工具不清屏、不重灌底图
  legacy.render(surface, viewport);
  assert.ok(surface.countMarkerPixels() > 0, '旧工具删标后应留下擦不掉的残影（对照成立）');
});

test('大幅疾甩：金字塔预取低清托底不露白，即时裁片短暂补片后补齐', async () => {
  // 金字塔策略：先正常渲染让预载池就位
  const rigP = makeRig('pyramid', BUDGET_PYRAMID);
  await rigP.frame();
  assert.ok(rigP.cache.size > 0);

  // 疾甩 1200px：当层新片尚未就位，但粗层兜底应已覆盖
  rigP.viewport.offsetX -= 1200;
  rigP.viewport.clamp();
  const planP = rigP.scheduler.plan(rigP.viewport);
  const statsP = rigP.compositor.render(rigP.surface, rigP.viewport, rigP.store, planP);
  assert.ok(statsP.backdropDrawn >= 1, '金字塔策略疾甩后应由低清底层无缝兜底');

  // 即时裁片：同一记疾甩，未缓存区短暂缺片，取片后补齐
  const rigI = makeRig('immediate', BUDGET_IMMEDIATE);
  await rigI.frame();
  rigI.viewport.offsetX -= 6000;
  rigI.viewport.clamp();
  const planI = rigI.scheduler.plan(rigI.viewport);
  const statsI = rigI.compositor.render(rigI.surface, rigI.viewport, rigI.store, planI);
  assert.ok(statsI.missing.length >= 1, '即时裁片疾甩后应如实报告缺片（短暂补片）');
  await rigI.frame(); // 取片归位后再渲染
  const planI2 = rigI.scheduler.plan(rigI.viewport);
  const statsI2 = rigI.compositor.render(rigI.surface, rigI.viewport, rigI.store, planI2);
  assert.equal(statsI2.missing.length, 0, '补片完成后画面应完整');

  // 金字塔驻留池也不得越过自己的预算
  assert.ok(rigP.maxCacheBytes <= BUDGET_PYRAMID || rigP.cache.bytes <= BUDGET_PYRAMID);
});
