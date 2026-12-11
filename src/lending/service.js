// 标本外借服务：接住定版标注单（层位、标本号、版次），核验审批闸与外借额。
// 规则：
//   · 审批闸关停 → 立时拒借（GATE_CLOSED）；
//   · 外借额见底 → 立时拒借（QUOTA_EXHAUSTED），相邻开放且宽裕的展区照常出借；
//   · 标注单换版 → 按新条目另签新借条，过往落库借条终身冻结、勿许改写；
//   · 写模型（事件流）与读投影分离，投影按需冲灌，允许延迟读取比对。

import { createHash } from 'node:crypto';

export function stableStringify(value) {
  if (value === null || typeof value !== 'object') return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map(stableStringify).join(',')}]`;
  const keys = Object.keys(value).sort();
  return `{${keys.map((k) => `${JSON.stringify(k)}:${stableStringify(value[k])}`).join(',')}}`;
}

export function deepFreeze(value) {
  if (value && typeof value === 'object') {
    Object.freeze(value);
    for (const v of Object.values(value)) deepFreeze(v);
  }
  return value;
}

export class LendingService {
  constructor({ zones }) {
    this.zones = new Map(zones.map((z) => [z.id, { ...z, quotaRemaining: z.quotaRemaining ?? z.quota ?? 0 }]));
    this.events = [];        // 全量事件流（追加式，审计底账）
    this.pending = [];       // 尚未冲灌进读投影的事件
    this.writeModel = { slips: new Map(), sheets: new Map() };
    this.projection = { slips: new Map(), bySheet: new Map() };
    this.seq = 0;
  }

  zoneState(id) {
    const z = this.zones.get(id);
    if (!z) return null;
    return { id: z.id, name: z.name, approvalOpen: z.approvalOpen, quotaRemaining: z.quotaRemaining };
  }

  listZones() {
    return [...this.zones.keys()].map((id) => this.zoneState(id));
  }

  // 定版标注单进闸：{ sheetId, version, zoneId, items:[{specimenNo, layer}] }
  submitSheet(sheet) {
    const { sheetId, version, zoneId, items } = sheet;
    const reject = (reason) => {
      this.append({ type: 'SheetRejected', sheetId, version, zoneId, reason, seq: ++this.seq });
      return { status: 'rejected', reason };
    };
    const zone = this.zones.get(zoneId);
    if (!zone) return reject('UNKNOWN_ZONE');
    if (!Array.isArray(items) || items.length === 0) return reject('EMPTY_SHEET');
    if (!zone.approvalOpen) return reject('GATE_CLOSED');
    if (zone.quotaRemaining < items.length) return reject('QUOTA_EXHAUSTED');
    const prev = this.writeModel.sheets.get(sheetId);
    if (prev && version <= prev.version) return reject('STALE_VERSION');

    zone.quotaRemaining -= items.length;
    const slip = deepFreeze({
      id: `SLIP-${sheetId}-v${version}`,
      sheetId,
      version,
      zoneId,
      items: items.map((i) => ({ ...i })),
      issuedSeq: ++this.seq,
      supersedes: prev ? prev.slipId : null,
    });
    const hash = createHash('sha256').update(stableStringify(slip)).digest('hex');
    this.writeModel.slips.set(slip.id, slip);
    this.writeModel.sheets.set(sheetId, { sheetId, version, slipId: slip.id, hash });
    this.append({ type: 'SlipIssued', slip, hash, seq: this.seq });
    return { status: 'approved', slip, hash };
  }

  append(event) {
    this.events.push(event);
    this.pending.push(event);
  }

  // 冲灌：把积压事件投进读投影。不冲灌时，读投影停留在旧版次 —— 延迟读取比对即验此性。
  flush() {
    for (const e of this.pending) this.project(e);
    this.pending.length = 0;
  }

  project(event) {
    if (event.type !== 'SlipIssued') return;
    this.projection.slips.set(event.slip.id, event.slip);
    const list = this.projection.bySheet.get(event.slip.sheetId) ?? [];
    this.projection.bySheet.set(event.slip.sheetId, [...list, event.slip.id]);
  }

  // 读投影（可能滞后于写模型）
  readSlip(id) {
    return this.projection.slips.get(id) ?? null;
  }

  slipsOfSheet(sheetId) {
    return (this.projection.bySheet.get(sheetId) ?? []).map((id) => this.projection.slips.get(id));
  }

  // 写模型（权威态）
  authoritativeSlip(id) {
    return this.writeModel.slips.get(id) ?? null;
  }

  slipHash(id) {
    const slip = this.writeModel.slips.get(id);
    if (!slip) return null;
    return createHash('sha256').update(stableStringify(slip)).digest('hex');
  }
}
