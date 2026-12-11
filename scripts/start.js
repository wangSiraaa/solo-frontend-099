#!/usr/bin/env node
// 启机脚本：运行期现算产出岩层分块切片与标本名录（仓库不夹带任何预制图像或构建输出），
// 随后拉起单机服务。重复启动时按指纹跳过已现算的切片。

import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { generateSection, generateCatalog } from './generate.js';
import { createServer } from '../src/server/server.js';
import { LendingService } from '../src/lending/service.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const RUNTIME = path.join(ROOT, '.runtime');
const TILES_DIR = path.join(RUNTIME, 'tiles');

const args = new Map(process.argv.slice(2).map((a) => {
  const [k, v] = a.replace(/^--/, '').split('=');
  return [k, v ?? true];
}));
const PORT = Number(args.get('port') ?? 4173);
const SMALL = args.has('small');
const REGEN = args.has('regen');

const DEMO_SECTIONS = [
  { id: 'sec-alpha', name: '甲区 · 河湖相沉积剖面', seed: 11, width: 24576, height: 1024, layerCount: 9, fossilCount: 160 },
  { id: 'sec-beta', name: '乙区 · 滨海碎屑岩剖面', seed: 23, width: 16384, height: 1536, layerCount: 12, fossilCount: 120 },
  { id: 'sec-gamma', name: '丙区 · 浅海碳酸盐岩剖面', seed: 37, width: 20480, height: 768, layerCount: 7, fossilCount: 90 },
];
const SMALL_SECTIONS = [
  { id: 'sec-alpha', name: '甲区 · 河湖相沉积剖面', seed: 11, width: 8192, height: 512, layerCount: 7, fossilCount: 48 },
  { id: 'sec-beta', name: '乙区 · 滨海碎屑岩剖面', seed: 23, width: 6144, height: 640, layerCount: 9, fossilCount: 36 },
];

const ZONES = [
  { id: 'zone-a', name: '甲展区（毗邻甲剖面）', approvalOpen: true, quota: 8 },
  { id: 'zone-b', name: '乙展区', approvalOpen: false, quota: 5 },
  { id: 'zone-c', name: '丙展区', approvalOpen: true, quota: 1 },
  { id: 'zone-d', name: '丁展区', approvalOpen: true, quota: 6 },
];

const configs = SMALL ? SMALL_SECTIONS : DEMO_SECTIONS;
const stamp = { version: 1, configs, zones: ZONES };
const stampPath = path.join(RUNTIME, 'stamp.json');
const fresh = existsSync(stampPath) && readFileSync(stampPath, 'utf8') === JSON.stringify(stamp);

if (REGEN || !fresh) {
  rmSync(TILES_DIR, { recursive: true, force: true });
  mkdirSync(TILES_DIR, { recursive: true });
  const t0 = performance.now();
  const manifests = configs.map((cfg) => generateSection(cfg, TILES_DIR));
  const catalog = generateCatalog(manifests);
  writeFileSync(path.join(RUNTIME, 'catalog.json'), JSON.stringify(catalog, null, 2));
  const sections = manifests.map((m) => ({
    id: m.id,
    name: m.name,
    width: m.width,
    height: m.height,
    layers: m.layers.length,
    fossilCount: m.fossils.length,
    maxLevel: m.maxLevel,
    summary: `${m.layers.length} 套岩层 · 幅宽 ${m.width}px · 化石锚点 ${m.fossils.length} 处 · ${m.tileCount} 片现算切片`,
  }));
  writeFileSync(path.join(RUNTIME, 'sections.json'), JSON.stringify(sections, null, 2));
  writeFileSync(path.join(RUNTIME, 'zones.json'), JSON.stringify(ZONES, null, 2));
  writeFileSync(stampPath, JSON.stringify(stamp));
  const tiles = manifests.reduce((n, m) => n + m.tileCount, 0);
  const mb = (manifests.reduce((n, m) => n + m.byteTotal, 0) / 1024 / 1024).toFixed(1);
  console.log(`[start] 现算完成：${manifests.length} 条剖面 · ${tiles} 片切片 · ${mb} MB · ${(performance.now() - t0).toFixed(0)} ms`);
} else {
  console.log('[start] 切片指纹未变，沿用运行期已现算产出');
}

const zones = JSON.parse(readFileSync(path.join(RUNTIME, 'zones.json'), 'utf8'))
  .map((z) => ({ ...z, quotaRemaining: z.quota }));
const lending = new LendingService({ zones });
const server = createServer({ rootDir: ROOT, runtimeDir: RUNTIME, lending });
server.listen(PORT, () => {
  console.log(`[start] 岩层剖面阅览器已就绪: http://localhost:${PORT}/`);
});
