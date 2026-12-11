// 岩层剖面现算生成器：由种子确定性地铺出沉积层序、波状层界与化石点位，
// 再按多级金字塔切出 .rtile 切片。仓库不夹带任何预制图像，全部运行期产出。

import { deflateSync } from 'node:zlib';
import { mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { mulberry32, hash2, pick } from '../src/shared/rng.js';
import { encodeTile } from '../src/shared/tile-format.js';

export const TILE_SIZE = 256;

const LAYER_PALETTES = [
  { name: '细砂岩', base: [196, 178, 128], grain: 14, lamPeriod: 9, lamAmp: 7 },
  { name: '粉砂岩', base: [172, 150, 118], grain: 12, lamPeriod: 6, lamAmp: 6 },
  { name: '页岩', base: [118, 112, 106], grain: 9, lamPeriod: 4, lamAmp: 5 },
  { name: '灰岩', base: [176, 168, 152], grain: 10, lamPeriod: 12, lamAmp: 4 },
  { name: '泥岩', base: [139, 119, 101], grain: 11, lamPeriod: 7, lamAmp: 6 },
  { name: '白云岩', base: [152, 152, 160], grain: 9, lamPeriod: 10, lamAmp: 4 },
  { name: '砾岩', base: [158, 132, 96], grain: 20, lamPeriod: 14, lamAmp: 5 },
  { name: '煤线', base: [52, 46, 44], grain: 7, lamPeriod: 5, lamAmp: 4 },
];

// 规划层序：layerCount 套岩层，layerCount-1 条波状层界。
// 每条层界 = 基线 + 三组正弦（长波起伏 / 中波褶皱 / 短波细纹），
// 振幅之和压在平均层厚的 0.4 以内，保证层界互不相交。
export function planStrata(seed, width, height, layerCount) {
  const rng = mulberry32(seed);
  const top = 40;
  const bottom = height - 40;
  const avg = (bottom - top) / layerCount;
  const layers = [];
  for (let i = 0; i < layerCount; i++) {
    const p = pick(rng, LAYER_PALETTES);
    layers.push({
      name: p.name,
      base: p.base,
      grain: p.grain,
      lamPeriod: p.lamPeriod,
      lamAmp: p.lamAmp,
    });
  }
  const boundaries = [];
  for (let i = 0; i < layerCount - 1; i++) {
    const base = top + (i + 1) * avg + (rng() - 0.5) * avg * 0.3;
    boundaries.push({
      base,
      a1: avg * (0.16 + rng() * 0.1), f1: (Math.PI * 2 * (2 + Math.floor(rng() * 4))) / width, p1: rng() * Math.PI * 2,
      a2: avg * (0.05 + rng() * 0.06), f2: (Math.PI * 2 * (7 + Math.floor(rng() * 9))) / width, p2: rng() * Math.PI * 2,
      a3: avg * (0.015 + rng() * 0.02), f3: (Math.PI * 2 * (23 + Math.floor(rng() * 26))) / width, p3: rng() * Math.PI * 2,
    });
  }
  return { layers, boundaries, top, bottom };
}

export function boundaryY(b, x) {
  return b.base
    + b.a1 * Math.sin(x * b.f1 + b.p1)
    + b.a2 * Math.sin(x * b.f2 + b.p2)
    + b.a3 * Math.sin(x * b.f3 + b.p3);
}

// 化石点位钉在层界附近（岩层交界处），编号与层位随名录一起产出。
export function planFossils(seed, plan, width, count) {
  const rng = mulberry32(seed ^ 0x9e3779b9);
  const fossils = [];
  for (let k = 0; k < count; k++) {
    const b = 1 + Math.floor(rng() * (plan.boundaries.length - 1));
    const wx = Math.floor(200 + rng() * (width - 400));
    const wy = Math.floor(boundaryY(plan.boundaries[b], wx) + (rng() - 0.5) * 8);
    const rx = 9 + rng() * 9;
    fossils.push({
      id: `fossil-${k + 1}`,
      specimenNo: `FS-${String(k + 1).padStart(4, '0')}`,
      layer: plan.layers[b].name,
      boundary: b,
      wx, wy,
      rx, ry: rx * (0.45 + rng() * 0.2),
      angle: (rng() - 0.5) * 0.6,
    });
  }
  return fossils;
}

function clamp235(v) {
  return v < 0 ? 0 : v > 235 ? 235 : v;
}

// 逐列预算层界高度，逐像素上色：基色 + 岩粒噪声 + 层理纹。
// 任意层级 (level) 直接按世界坐标采样，互不依赖，因此各级切片可独立现算。
export function renderTile(plan, fossils, seed, level, tx, ty, levelWidth, levelHeight) {
  const scale = 2 ** level;
  const x0 = tx * TILE_SIZE;
  const y0 = ty * TILE_SIZE;
  const w = Math.min(TILE_SIZE, levelWidth - x0);
  const h = Math.min(TILE_SIZE, levelHeight - y0);
  const data = new Uint8Array(w * h * 4);
  const { layers, boundaries, top, bottom } = plan;

  // 本块世界范围（用于化石相交测试）
  const wx0 = x0 * scale;
  const wy0 = y0 * scale;
  const wx1 = wx0 + w * scale;
  const wy1 = wy0 + h * scale;

  const colBoundary = new Float64Array(boundaries.length);
  for (let px = 0; px < w; px++) {
    const wx = wx0 + (px + 0.5) * scale;
    for (let i = 0; i < boundaries.length; i++) colBoundary[i] = boundaryY(boundaries[i], wx);
    for (let py = 0; py < h; py++) {
      const wy = wy0 + (py + 0.5) * scale;
      let li = 0;
      while (li < boundaries.length && wy > colBoundary[li]) li++;
      let r = 30, g = 28, b = 26; // 围岩底色（剖面之外的基底）
      if (wy >= top && wy <= bottom) {
        const layer = layers[li];
        const n = (hash2(Math.floor(wx), Math.floor(wy), seed) - 0.5) * 2 * layer.grain;
        const layerTop = li === 0 ? top : colBoundary[li - 1];
        const lam = Math.sin(((wy - layerTop) / layer.lamPeriod) * Math.PI * 2) * layer.lamAmp;
        const shade = n + lam;
        r = clamp235(layer.base[0] + shade);
        g = clamp235(layer.base[1] + shade);
        b = clamp235(layer.base[2] + shade);
      }
      const o = (py * w + px) * 4;
      data[o] = r; data[o + 1] = g; data[o + 2] = b; data[o + 3] = 255;
    }
  }

  // 叠绘化石（椭圆结核，深芯浅缘）
  for (const f of fossils) {
    if (f.wx + f.rx < wx0 || f.wx - f.rx > wx1 || f.wy + f.ry < wy0 || f.wy - f.ry > wy1) continue;
    const cx = (f.wx - wx0) / scale;
    const cy = (f.wy - wy0) / scale;
    const rx = Math.max(1.5, f.rx / scale);
    const ry = Math.max(1, f.ry / scale);
    const cos = Math.cos(f.angle), sin = Math.sin(f.angle);
    const xA = Math.max(0, Math.floor(cx - rx - 1));
    const xB = Math.min(w - 1, Math.ceil(cx + rx + 1));
    const yA = Math.max(0, Math.floor(cy - ry - 1));
    const yB = Math.min(h - 1, Math.ceil(cy + ry + 1));
    for (let py = yA; py <= yB; py++) {
      for (let px = xA; px <= xB; px++) {
        const dx = px + 0.5 - cx, dy = py + 0.5 - cy;
        const u = (dx * cos + dy * sin) / rx;
        const v = (-dx * sin + dy * cos) / ry;
        const d = u * u + v * v;
        if (d > 1) continue;
        const o = (py * w + px) * 4;
        const core = d < 0.45;
        data[o] = core ? 58 : 96;
        data[o + 1] = core ? 48 : 82;
        data[o + 2] = core ? 44 : 74;
      }
    }
  }
  return { level, tx, ty, w, h, data };
}

export function maxLevelFor(width, height) {
  let level = 0;
  while (Math.ceil(width / 2 ** level) > TILE_SIZE * 2 || Math.ceil(height / 2 ** level) > TILE_SIZE * 2) {
    level++;
  }
  return level;
}

// 现算整条剖面：全部层级切片落盘 + 清单（含化石锚点名录）。
export function generateSection(cfg, outDir) {
  const { id, name, seed, width, height, layerCount, fossilCount } = cfg;
  const plan = planStrata(seed, width, height, layerCount);
  const fossils = planFossils(seed, plan, width, fossilCount);
  const maxLevel = maxLevelFor(width, height);
  const dir = path.join(outDir, id);
  const levels = [];
  let tileCount = 0;
  let byteTotal = 0;

  for (let level = 0; level <= maxLevel; level++) {
    const lw = Math.ceil(width / 2 ** level);
    const lh = Math.ceil(height / 2 ** level);
    const cols = Math.ceil(lw / TILE_SIZE);
    const rows = Math.ceil(lh / TILE_SIZE);
    const levelDir = path.join(dir, `l${level}`);
    mkdirSync(levelDir, { recursive: true });
    for (let ty = 0; ty < rows; ty++) {
      for (let tx = 0; tx < cols; tx++) {
        const tile = renderTile(plan, fossils, seed, level, tx, ty, lw, lh);
        const bytes = encodeTile(tile, (d) => deflateSync(Buffer.from(d.buffer, d.byteOffset, d.byteLength)));
        writeFileSync(path.join(levelDir, `t${tx}_${ty}.rtile`), bytes);
        tileCount++;
        byteTotal += bytes.byteLength;
      }
    }
    levels.push({ level, width: lw, height: lh, cols, rows });
  }

  const manifest = {
    id, name, seed, width, height,
    tileSize: TILE_SIZE, maxLevel, levels,
    layers: plan.layers.map((l) => l.name),
    fossils,
    tileCount, byteTotal,
  };
  writeFileSync(path.join(dir, 'manifest.json'), JSON.stringify(manifest));
  return manifest;
}

export function generateCatalog(manifests) {
  const specimens = [];
  for (const m of manifests) {
    for (const f of m.fossils) {
      specimens.push({
        specimenNo: f.specimenNo,
        sectionId: m.id,
        layer: f.layer,
        wx: f.wx, wy: f.wy,
      });
    }
  }
  return { generatedAt: new Date().toISOString(), specimens };
}
