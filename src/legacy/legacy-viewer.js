// 旧式阅图工具对照实现：复刻老工具的三宗罪——
//   1) 整幅超清大图连同全量标点一次解码、常驻内存；
//   2) 标点记屏幕坐标，缩放平移后偏离原定岩层缝隙；
//   3) 重绘不清屏，连撤几步就在空白画面留下删不掉的残影。
// 仅供质检对照演示，不参与新版阅览器。

export class LegacyViewer {
  constructor() {
    this.image = null;      // 整幅解码位图（常驻）
    this.frameCopy = null;  // 每帧整幅硬灌的提交副本
    this.w = 0;
    this.h = 0;
    this.decodedTiles = 0;
    this.decodedBytes = 0;
    this.markers = [];      // { sx, sy, label } 屏幕坐标锚定 —— 漂移根源
    this.dirty = true;
    this.frameCostBytes = 0;
  }

  // 启动即全量解码：所有层级第 0 级切片全部读入并拼成整幅大图。
  async loadAll(loadTile, sectionId, manifest) {
    this.w = manifest.width;
    this.h = manifest.height;
    this.image = new Uint8ClampedArray(this.w * this.h * 4);
    this.frameCopy = new Uint8ClampedArray(this.w * this.h * 4);
    const L = manifest.levels[0];
    for (let ty = 0; ty < L.rows; ty++) {
      for (let tx = 0; tx < L.cols; tx++) {
        const tile = await loadTile(sectionId, 0, tx, ty);
        this.decodedTiles++;
        this.decodedBytes += tile.data.byteLength;
        for (let row = 0; row < tile.h; row++) {
          const src = tile.data.subarray(row * tile.w * 4, (row + 1) * tile.w * 4);
          this.image.set(src, ((ty * 256 + row) * this.w + tx * 256) * 4);
        }
      }
    }
  }

  residentBytes() {
    return (this.image ? this.image.byteLength : 0) + (this.frameCopy ? this.frameCopy.byteLength : 0);
  }

  // 标点记的是落点那一刻的屏幕坐标 —— 一旦缩放平移，世界位置即刻漂移。
  addMarkerScreen(sx, sy, label) {
    this.markers.push({ sx, sy, label });
  }

  removeMarker(label) {
    const i = this.markers.findIndex((m) => m.label === label);
    if (i >= 0) this.markers.splice(i, 1);
  }

  // 旧式标点换算：屏幕坐标按"当前"视口反推世界坐标，缩放后必然错位。
  impliedWorld(viewport, marker) {
    return viewport.screenToWorld(marker.sx, marker.sy);
  }

  render(surface, viewport) {
    // 省事的旧优化：画面没变就不重灌底图 —— 这正是撤标后残影擦不掉的根源。
    if (this.dirty) {
      this.frameCopy.set(this.image); // 整幅硬灌：每帧全量复制，无视视窗
      const scale = viewport.scale;
      const ox = viewport.offsetX;
      const oy = viewport.offsetY;
      const vw = surface.w;
      const vh = surface.h;
      const dst = surface.buffer;
      for (let y = 0; y < vh; y++) {
        let sy = Math.floor((y - oy) / scale);
        if (sy < 0) sy = 0; else if (sy >= this.h) sy = this.h - 1;
        const srcRow = sy * this.w;
        let o = (y * vw) * 4;
        for (let x = 0; x < vw; x++) {
          let sx = Math.floor((x - ox) / scale);
          if (sx < 0) sx = 0; else if (sx >= this.w) sx = this.w - 1;
          const s = (srcRow + sx) * 4;
          dst[o] = this.frameCopy[s];
          dst[o + 1] = this.frameCopy[s + 1];
          dst[o + 2] = this.frameCopy[s + 2];
          dst[o + 3] = 255;
          o += 4;
        }
      }
      this.frameCostBytes = this.frameCopy.byteLength + vw * vh * 4;
      this.dirty = false;
    }
    // 不重绘底图时直接叠标点；删掉标点后没有任何东西把旧像素盖回去 —— 残影。
    for (const m of this.markers) {
      surface.drawMarker(m.sx, m.sy, m);
    }
  }
}
