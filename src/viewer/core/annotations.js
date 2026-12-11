// 注记仓库：化石编号与层位注记只存世界坐标（wx, wy）。
// 任何缩放比与平移偏移下，屏幕位置都由视口现算，坐标咬死岩层、绝不飘移。

export class AnnotationStore {
  constructor() {
    this.markers = new Map();
    this.seq = 0;
  }

  nextId() {
    return `mk-${++this.seq}`;
  }

  get count() { return this.markers.size; }

  list() { return [...this.markers.values()]; }

  get(id) { return this.markers.get(id) ?? null; }

  // —— 以下是被命令层调用的原语，保证 do/undo 严格互逆 ——

  put(marker) {
    this.markers.set(marker.id, { ...marker });
    const n = Number(marker.id.split('-')[1]);
    if (Number.isFinite(n) && n > this.seq) this.seq = n;
  }

  setPosition(id, wx, wy) {
    const m = this.markers.get(id);
    if (m) { m.wx = wx; m.wy = wy; }
  }

  delete(id) {
    this.markers.delete(id);
  }

  snapshot() {
    return this.list().map((m) => ({ ...m }));
  }
}
