// Canvas 表面：与 Node 内存表面同一接口，浏览器端真实上屏。

import { MARKER_COLOR } from '../node/surface-memory.js';

export class CanvasSurface {
  constructor(canvas) {
    this.canvas = canvas;
    this.ctx = canvas.getContext('2d');
    this.scratch = document.createElement('canvas');
    this.scratchCtx = this.scratch.getContext('2d');
    this.w = canvas.width;
    this.h = canvas.height;
  }

  resize(w, h) {
    this.canvas.width = w;
    this.canvas.height = h;
    this.w = w;
    this.h = h;
  }

  clear() {
    this.ctx.fillStyle = '#121216';
    this.ctx.fillRect(0, 0, this.w, this.h);
  }

  drawTile(tile, dx, dy, dw, dh) {
    if (this.scratch.width !== tile.w || this.scratch.height !== tile.h) {
      this.scratch.width = tile.w;
      this.scratch.height = tile.h;
    }
    const img = new ImageData(new Uint8ClampedArray(tile.data.buffer, tile.data.byteOffset, tile.w * tile.h * 4), tile.w, tile.h);
    this.scratchCtx.putImageData(img, 0, 0);
    this.ctx.imageSmoothingEnabled = true;
    this.ctx.drawImage(this.scratch, dx, dy, dw, dh);
  }

  drawMarker(x, y, marker) {
    const ctx = this.ctx;
    const [r, g, b] = MARKER_COLOR;
    ctx.strokeStyle = `rgb(${r},${g},${b})`;
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.moveTo(x - 6, y); ctx.lineTo(x + 6, y);
    ctx.moveTo(x, y - 6); ctx.lineTo(x, y + 6);
    ctx.stroke();
    ctx.beginPath();
    ctx.arc(x, y, 4, 0, Math.PI * 2);
    ctx.stroke();
    const label = `${marker.specimenNo ?? marker.id} · ${marker.layer ?? ''}`;
    ctx.font = '11px sans-serif';
    const w = ctx.measureText(label).width;
    ctx.fillStyle = 'rgba(20,20,24,0.82)';
    ctx.fillRect(x + 8, y - 18, w + 8, 15);
    ctx.fillStyle = '#ffd7ef';
    ctx.fillText(label, x + 12, y - 7);
  }
}
