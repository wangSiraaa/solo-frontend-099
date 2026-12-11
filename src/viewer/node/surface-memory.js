// 内存画布：Node 端真机质检用的软渲染表面，与浏览器 Canvas 表面实现同一接口。
// 逐像素合成，帧耗是真实测量的；注记色为专用品红，便于残影与坐标断言。

export const MARKER_COLOR = [255, 32, 192];

export class MemorySurface {
  constructor(width, height) {
    this.w = width;
    this.h = height;
    this.buffer = new Uint8ClampedArray(width * height * 4);
    this.clearCount = 0;
    this.markerPixelsLastFrame = 0;
    this.clear();
  }

  clear() {
    this.buffer.fill(20); // 单条 memset，暗色基底
    this.clearCount++;
    this.markerPixelsLastFrame = 0;
  }

  drawTile(tile, dx, dy, dw, dh) {
    const x0 = Math.max(0, Math.round(dx));
    const y0 = Math.max(0, Math.round(dy));
    const x1 = Math.min(this.w, Math.round(dx + dw));
    const y1 = Math.min(this.h, Math.round(dy + dh));
    if (x1 <= x0 || y1 <= y0) return;
    const spanX = x1 - x0;
    const xmap = new Int32Array(spanX);
    for (let i = 0; i < spanX; i++) {
      const sx = Math.floor(((x0 + i - dx) / dw) * tile.w);
      xmap[i] = sx < 0 ? 0 : sx >= tile.w ? tile.w - 1 : sx;
    }
    const dst = this.buffer;
    const src = tile.data;
    for (let y = y0; y < y1; y++) {
      let sy = Math.floor(((y - dy) / dh) * tile.h);
      if (sy < 0) sy = 0; else if (sy >= tile.h) sy = tile.h - 1;
      const srcRow = sy * tile.w;
      let o = (y * this.w + x0) * 4;
      for (let i = 0; i < spanX; i++) {
        const s = (srcRow + xmap[i]) * 4;
        dst[o] = src[s];
        dst[o + 1] = src[s + 1];
        dst[o + 2] = src[s + 2];
        dst[o + 3] = 255;
        o += 4;
      }
    }
  }

  drawMarker(x, y, marker) {
    const cx = Math.round(x);
    const cy = Math.round(y);
    const [r, g, b] = MARKER_COLOR;
    for (let d = -5; d <= 5; d++) {
      this.putPixel(cx + d, cy, r, g, b);
      this.putPixel(cx, cy + d, r, g, b);
    }
    this.putPixel(cx - 1, cy - 1, r, g, b);
    this.putPixel(cx + 1, cy - 1, r, g, b);
    this.putPixel(cx - 1, cy + 1, r, g, b);
    this.putPixel(cx + 1, cy + 1, r, g, b);
  }

  putPixel(x, y, r, g, b) {
    if (x < 0 || y < 0 || x >= this.w || y >= this.h) return;
    const o = (y * this.w + x) * 4;
    this.buffer[o] = r;
    this.buffer[o + 1] = g;
    this.buffer[o + 2] = b;
    this.buffer[o + 3] = 255;
    this.markerPixelsLastFrame++;
  }

  getPixel(x, y) {
    const o = (y * this.w + x) * 4;
    return [this.buffer[o], this.buffer[o + 1], this.buffer[o + 2], this.buffer[o + 3]];
  }

  // 扫描整幅缓冲，数出注记色像素：残影检测用。
  countMarkerPixels() {
    const [r, g, b] = MARKER_COLOR;
    let n = 0;
    for (let i = 0; i < this.buffer.length; i += 4) {
      if (this.buffer[i] === r && this.buffer[i + 1] === g && this.buffer[i + 2] === b) n++;
    }
    return n;
  }
}
