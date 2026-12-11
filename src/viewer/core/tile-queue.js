// 异步取片队列：去重、限并发、可排空。浏览器与 Node 质检共用，
// 取片永远异步进行，主线程渲染不等解码，杜绝卡顿掉帧。

export class TileQueue {
  constructor(loadFn, { concurrency = 4 } = {}) {
    this.loadFn = loadFn;
    this.concurrency = concurrency;
    this.pending = [];
    this.inflight = new Map();
    this.onTile = null; // (key, tile) => void
    this.decodedCount = 0;
    this.decodedKeys = new Set(); // 质检观测用：累计解码过的不同切片
  }

  request(sectionId, refs) {
    for (const ref of refs) {
      if (this.inflight.has(ref.key)) continue;
      if (this.pending.some((p) => p.key === ref.key)) continue;
      this.pending.push({ ...ref, sectionId });
    }
    this.pump();
  }

  pump() {
    while (this.inflight.size < this.concurrency && this.pending.length > 0) {
      const job = this.pending.shift();
      const p = Promise.resolve()
        .then(() => this.loadFn(job.sectionId, job.level, job.tx, job.ty))
        .then((tile) => {
          this.inflight.delete(job.key);
          this.decodedCount++;
          this.decodedKeys.add(job.key);
          if (this.onTile) this.onTile(job.key, tile);
          this.pump();
        })
        .catch(() => {
          this.inflight.delete(job.key);
          this.pump();
        });
      this.inflight.set(job.key, p);
    }
  }

  get busy() {
    return this.inflight.size > 0 || this.pending.length > 0;
  }

  async settle() {
    while (this.busy) {
      await Promise.all([...this.inflight.values()]);
      this.pump();
    }
  }
}
