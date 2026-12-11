// 帧耗统计：滚动窗口记录每帧主线程渲染耗时，供 90 分位体检。

export class FrameStats {
  constructor(capacity = 600) {
    this.capacity = capacity;
    this.samples = [];
  }

  record(ms) {
    this.samples.push(ms);
    if (this.samples.length > this.capacity) this.samples.shift();
  }

  percentile(p) {
    if (this.samples.length === 0) return 0;
    const sorted = [...this.samples].sort((a, b) => a - b);
    return sorted[Math.min(sorted.length - 1, Math.ceil((p / 100) * sorted.length) - 1)];
  }

  get p50() { return this.percentile(50); }
  get p90() { return this.percentile(90); }
  get max() { return this.samples.length ? Math.max(...this.samples) : 0; }
  get count() { return this.samples.length; }

  reset() { this.samples.length = 0; }
}
