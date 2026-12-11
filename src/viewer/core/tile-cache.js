// 驻留切片池：LRU + 字节预算。预算之外的片立即回收，
// 保证超清长图永远不会被整幅解码驻留内存。

export class TileCache {
  constructor({ budgetBytes }) {
    this.budgetBytes = budgetBytes;
    this.map = new Map(); // key -> { tile, bytes, lastUsed }
    this.bytes = 0;
    this.tick = 0;
    this.maxBytesSeen = 0;
    this.evictedCount = 0;
  }

  get size() { return this.map.size; }

  has(key) { return this.map.has(key); }

  get(key) {
    const e = this.map.get(key);
    if (e) e.lastUsed = ++this.tick;
    return e ? e.tile : null;
  }

  peek(key) {
    const e = this.map.get(key);
    return e ? e.tile : null;
  }

  set(key, tile) {
    const bytes = tile.data.byteLength;
    const old = this.map.get(key);
    if (old) this.bytes -= old.bytes;
    this.map.set(key, { tile, bytes, lastUsed: ++this.tick });
    this.bytes += bytes;
    if (this.bytes > this.maxBytesSeen) this.maxBytesSeen = this.bytes;
  }

  delete(key) {
    const e = this.map.get(key);
    if (!e) return false;
    this.map.delete(key);
    this.bytes -= e.bytes;
    this.evictedCount++;
    return true;
  }

  // 硬清场：只保留 keep 集合内的片（即时裁片法用）。
  evictOutside(keepKeys) {
    for (const key of [...this.map.keys()]) {
      if (!keepKeys.has(key)) this.delete(key);
    }
  }

  // 预算内 LRU：优先淘汰不在 keep 集合里的最旧片（金字塔预取法用）。
  evictToBudget(keepKeys) {
    if (this.bytes <= this.budgetBytes) return;
    const candidates = [...this.map.entries()]
      .filter(([key]) => !keepKeys.has(key))
      .sort((a, b) => a[1].lastUsed - b[1].lastUsed);
    for (const [key] of candidates) {
      if (this.bytes <= this.budgetBytes) break;
      this.delete(key);
    }
  }

  stats() {
    return { tiles: this.map.size, bytes: this.bytes, maxBytesSeen: this.maxBytesSeen, evicted: this.evictedCount };
  }
}
