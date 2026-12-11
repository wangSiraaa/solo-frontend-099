// 合成器：每帧全清后按 兜底层→当前层→注记 的顺序重绘。
// 因为每帧从规范状态完整重绘，撤回任何注记都不会留下残影。

import { tilesForViewport } from './tile-scheduler.js';

export class Compositor {
  constructor({ cache, manifest, tileSize = 256 }) {
    this.cache = cache;
    this.manifest = manifest;
    this.tileSize = tileSize;
  }

  render(surface, viewport, annotations, plan) {
    surface.clear();
    const stats = {
      level: plan.level,
      backdropDrawn: 0,
      tilesDrawn: 0,
      missing: [],
      markersDrawn: 0,
    };

    // 金字塔兜底：先铺粗层级缓存片，疾甩时新片未就位也不露白。
    for (const bl of plan.backdropLevels) {
      const L = this.manifest.levels[bl];
      for (const t of tilesForViewport(viewport, bl, L.cols, L.rows, this.tileSize, 0)) {
        const tile = this.cache.get(t.key);
        if (tile) {
          this.drawTile(surface, viewport, tile);
          stats.backdropDrawn++;
        }
      }
    }

    // 当前层：只画视窗+紧邻缓冲圈内的片，缺片登记由加载队列补齐。
    for (const t of plan.needed) {
      const tile = this.cache.get(t.key);
      if (tile) {
        this.drawTile(surface, viewport, tile);
        stats.tilesDrawn++;
      } else {
        stats.missing.push(t.key);
      }
    }

    // 注记：世界坐标 → 屏幕坐标现算，随帧钉在岩层上。
    for (const m of annotations.list()) {
      const p = viewport.worldToScreen(m.wx, m.wy);
      if (p.x < -24 || p.y < -24 || p.x > viewport.viewW + 24 || p.y > viewport.viewH + 24) continue;
      surface.drawMarker(p.x, p.y, m);
      stats.markersDrawn++;
    }
    return stats;
  }

  drawTile(surface, viewport, tile) {
    const levelScale = 2 ** tile.level;
    const sx = tile.tx * this.tileSize * levelScale * viewport.scale + viewport.offsetX;
    const sy = tile.ty * this.tileSize * levelScale * viewport.scale + viewport.offsetY;
    const dw = tile.w * levelScale * viewport.scale;
    const dh = tile.h * levelScale * viewport.scale;
    surface.drawTile(tile, sx, sy, dw, dh);
  }
}
