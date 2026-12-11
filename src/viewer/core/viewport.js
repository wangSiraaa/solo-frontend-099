// 视口：世界坐标（剖面基准层像素）↔ 屏幕坐标的唯一换算口。
// 所有注记只存世界坐标，屏幕位置每帧由这里现算，从根上杜绝缩放/平移后的标点漂移。

export class Viewport {
  constructor(worldW, worldH, viewW, viewH) {
    this.worldW = worldW;
    this.worldH = worldH;
    this.viewW = viewW;
    this.viewH = viewH;
    this.minScale = Math.min(viewW / worldW, viewH / worldH) * 0.5;
    this.maxScale = 8;
    this.scale = 1;
    this.offsetX = 0;
    this.offsetY = 0;
    this.fit();
  }

  fit() {
    this.scale = Math.min(this.viewW / this.worldW, this.viewH / this.worldH);
    this.scale = Math.min(Math.max(this.scale, this.minScale), this.maxScale);
    this.offsetX = (this.viewW - this.worldW * this.scale) / 2;
    this.offsetY = (this.viewH - this.worldH * this.scale) / 2;
    this.clamp();
  }

  resize(viewW, viewH) {
    this.viewW = viewW;
    this.viewH = viewH;
    this.minScale = Math.min(viewW / this.worldW, viewH / this.worldH) * 0.5;
    this.clamp();
  }

  screenToWorld(sx, sy) {
    return { x: (sx - this.offsetX) / this.scale, y: (sy - this.offsetY) / this.scale };
  }

  worldToScreen(wx, wy) {
    return { x: wx * this.scale + this.offsetX, y: wy * this.scale + this.offsetY };
  }

  panBy(dx, dy) {
    this.offsetX += dx;
    this.offsetY += dy;
    this.clamp();
  }

  // 以屏幕点 (sx,sy) 为锚缩放：锚点下的世界坐标在缩放前后严格不变。
  zoomAt(sx, sy, factor) {
    const next = Math.min(this.maxScale, Math.max(this.minScale, this.scale * factor));
    const k = next / this.scale;
    if (k === 1) return;
    this.offsetX = sx - (sx - this.offsetX) * k;
    this.offsetY = sy - (sy - this.offsetY) * k;
    this.scale = next;
    this.clamp();
  }

  visibleWorldRect() {
    const a = this.screenToWorld(0, 0);
    const b = this.screenToWorld(this.viewW, this.viewH);
    return { x: a.x, y: a.y, w: b.x - a.x, h: b.y - a.y };
  }

  clamp() {
    const wsW = this.worldW * this.scale;
    const wsH = this.worldH * this.scale;
    const mx = this.viewW * 0.5;
    const my = this.viewH * 0.5;
    this.offsetX = Math.min(this.viewW - mx, Math.max(mx - wsW, this.offsetX));
    this.offsetY = Math.min(this.viewH - my, Math.max(my - wsH, this.offsetY));
  }
}
