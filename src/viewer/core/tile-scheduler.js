// 切片调度：任一时刻只按当前视窗及紧邻缓冲圈算片，绝不整幅取片。
// 两种策略：
//   immediate —— 紧盯视窗 + 1 圈缓冲，离屏即弃，内存水位最低；
//   pyramid   —— 多级分辨率底图兜底 + 邻域预载池，疾甩缩放由低清层无缝托底。

export const tileKey = (level, tx, ty) => `${level}:${tx}:${ty}`;

export function selectLevel(scale, maxLevel) {
  if (scale >= 1) return 0;
  return Math.max(0, Math.min(maxLevel, Math.round(-Math.log2(scale))));
}

export function tilesForViewport(viewport, level, cols, rows, tileSize, buffer) {
  const rect = viewport.visibleWorldRect();
  const worldPerTile = tileSize * 2 ** level;
  const tx0 = Math.max(0, Math.floor(rect.x / worldPerTile) - buffer);
  const ty0 = Math.max(0, Math.floor(rect.y / worldPerTile) - buffer);
  const tx1 = Math.min(cols - 1, Math.floor((rect.x + rect.w) / worldPerTile) + buffer);
  const ty1 = Math.min(rows - 1, Math.floor((rect.y + rect.h) / worldPerTile) + buffer);
  const tiles = [];
  for (let ty = ty0; ty <= ty1; ty++) {
    for (let tx = tx0; tx <= tx1; tx++) {
      tiles.push({ level, tx, ty, key: tileKey(level, tx, ty) });
    }
  }
  return tiles;
}

export class TileScheduler {
  constructor({ manifest, strategy = 'immediate', tileSize = 256 }) {
    this.manifest = manifest;
    this.strategy = strategy;
    this.tileSize = tileSize;
    this.stats = { planned: 0 };
  }

  setStrategy(strategy) {
    this.strategy = strategy;
  }

  // 产出一帧的取片计划：needed（视窗+紧邻缓冲）、prefetch（预载池）、backdropLevels（兜底层）。
  plan(viewport) {
    const m = this.manifest;
    const level = selectLevel(viewport.scale, m.maxLevel);
    const L = m.levels[level];
    const needed = tilesForViewport(viewport, level, L.cols, L.rows, this.tileSize, 1);
    let prefetch = [];
    let backdropLevels = [];
    if (this.strategy === 'pyramid') {
      const ring2 = tilesForViewport(viewport, level, L.cols, L.rows, this.tileSize, 2);
      const neededKeys = new Set(needed.map((t) => t.key));
      prefetch = ring2.filter((t) => !neededKeys.has(t.key));
      for (let bl = level + 1; bl <= Math.min(m.maxLevel, level + 2); bl++) {
        backdropLevels.push(bl);
        const B = m.levels[bl];
        // 兜底层按视窗+1圈预载：粗层单片覆盖幅面大，疾甩后仍能托底
        prefetch.push(...tilesForViewport(viewport, bl, B.cols, B.rows, this.tileSize, 1));
      }
    }
    this.stats.planned += needed.length;
    return { level, needed, prefetch, backdropLevels };
  }
}
