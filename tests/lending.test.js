// 标本外借端质检（第二段）：
//   · 版次升迁：标注单换版另签新借条，过往借条终身冻结；
//   · 旧投影延迟读取比对：未冲灌时读投影停在旧版次，冲灌后新旧并见，旧借条丝毫未改；
//   · 审批闸关停立时拒借、外借额见底立时拒借，相邻开放且宽裕的展区照常出借。

import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { LendingService } from '../src/lending/service.js';

const ZONES = [
  { id: 'zone-a', name: '甲展区', approvalOpen: true, quota: 8 },
  { id: 'zone-b', name: '乙展区', approvalOpen: false, quota: 5 },
  { id: 'zone-c', name: '丙展区', approvalOpen: true, quota: 1 },
  { id: 'zone-d', name: '丁展区', approvalOpen: true, quota: 6 },
];

let svc;
beforeEach(() => {
  svc = new LendingService({ zones: ZONES });
});

test('版次升迁：换版另签新借条，旧投影延迟读取，最初借条终身冻结', () => {
  // v1 进闸
  const r1 = svc.submitSheet({ sheetId: 'sheet-1', version: 1, zoneId: 'zone-a', items: [{ specimenNo: 'FS-0001', layer: '粉砂岩' }] });
  assert.equal(r1.status, 'approved');
  const H1 = r1.hash;
  svc.flush();
  const S1 = structuredClone(svc.readSlip('SLIP-sheet-1-v1'));
  assert.equal(S1.version, 1);
  assert.equal(S1.items.length, 1);

  // 升迁 v2：条目变化
  const r2 = svc.submitSheet({
    sheetId: 'sheet-1', version: 2, zoneId: 'zone-a',
    items: [{ specimenNo: 'FS-0001', layer: '粉砂岩' }, { specimenNo: 'FS-0002', layer: '页岩' }],
  });
  assert.equal(r2.status, 'approved');
  assert.equal(r2.slip.id, 'SLIP-sheet-1-v2');
  assert.equal(r2.slip.supersedes, 'SLIP-sheet-1-v1', '新借条应标明取代关系');

  // 旧投影延迟读取：未冲灌时，读投影仍停在 v1，且与快照一致
  assert.equal(svc.readSlip('SLIP-sheet-1-v2'), null, '未冲灌时新借条不应出现在读投影');
  assert.deepEqual(svc.readSlip('SLIP-sheet-1-v1'), S1, '旧投影中的 v1 应与定版快照一致');
  assert.ok(svc.authoritativeSlip('SLIP-sheet-1-v2'), '写模型应已持有新借条（读写分离）');

  // 冲灌后：新旧并见，旧借条逐字节未改
  svc.flush();
  assert.equal(svc.readSlip('SLIP-sheet-1-v2').version, 2);
  assert.deepEqual(svc.readSlip('SLIP-sheet-1-v1'), S1, '冲灌后旧借条仍须与定版快照一致');
  assert.equal(svc.slipHash('SLIP-sheet-1-v1'), H1, '最初那张借条的哈希丝毫未改');

  // 冻结：借条对象不可改写
  const slip1 = svc.readSlip('SLIP-sheet-1-v1');
  assert.ok(Object.isFrozen(slip1));
  assert.ok(Object.isFrozen(slip1.items));
  assert.throws(() => { slip1.items.push({ specimenNo: 'FS-9999' }); }, TypeError);
  assert.throws(() => { slip1.version = 99; }, TypeError);
  assert.deepEqual(svc.readSlip('SLIP-sheet-1-v1'), S1, '篡改尝试后旧借条保持原样');

  // 版次回退/重复拒绝
  assert.equal(svc.submitSheet({ sheetId: 'sheet-1', version: 2, zoneId: 'zone-a', items: [{ specimenNo: 'FS-0003' }] }).reason, 'STALE_VERSION');
  assert.equal(svc.submitSheet({ sheetId: 'sheet-1', version: 1, zoneId: 'zone-a', items: [{ specimenNo: 'FS-0003' }] }).reason, 'STALE_VERSION');

  // 事件流底账完整可审计
  const issued = svc.events.filter((e) => e.type === 'SlipIssued');
  assert.equal(issued.length, 2);
  assert.deepEqual(svc.slipsOfSheet('sheet-1').map((s) => s.id), ['SLIP-sheet-1-v1', 'SLIP-sheet-1-v2']);
});

test('审批闸关停立时拒借，额度不扣，邻展区不受影响', () => {
  const before = svc.zoneState('zone-b').quotaRemaining;
  const r = svc.submitSheet({ sheetId: 'sheet-2', version: 1, zoneId: 'zone-b', items: [{ specimenNo: 'FS-0010', layer: '灰岩' }] });
  assert.equal(r.status, 'rejected');
  assert.equal(r.reason, 'GATE_CLOSED');
  assert.equal(svc.zoneState('zone-b').quotaRemaining, before, '闸关停拒借不得扣额度');
  assert.ok(svc.events.some((e) => e.type === 'SheetRejected' && e.reason === 'GATE_CLOSED'), '拒借须落审计底账');

  // 相邻审批开放且余额宽裕的展区照常出借
  const ok = svc.submitSheet({ sheetId: 'sheet-3', version: 1, zoneId: 'zone-a', items: [{ specimenNo: 'FS-0010', layer: '灰岩' }] });
  assert.equal(ok.status, 'approved');
});

test('外借额见底立时拒借，邻展区照常放行', () => {
  // 丙展区额度仅 1：两张条目直接顶爆
  const over = svc.submitSheet({
    sheetId: 'sheet-4', version: 1, zoneId: 'zone-c',
    items: [{ specimenNo: 'FS-0020' }, { specimenNo: 'FS-0021' }],
  });
  assert.equal(over.status, 'rejected');
  assert.equal(over.reason, 'QUOTA_EXHAUSTED');
  assert.equal(svc.zoneState('zone-c').quotaRemaining, 1, '拒借不得扣额度');

  // 一张可批，额度归零；再来一张立时拒借
  const ok = svc.submitSheet({ sheetId: 'sheet-4', version: 1, zoneId: 'zone-c', items: [{ specimenNo: 'FS-0020' }] });
  assert.equal(ok.status, 'approved', '同一标注单按可纳条目重提应放行');
  assert.equal(svc.zoneState('zone-c').quotaRemaining, 0);
  const dry = svc.submitSheet({ sheetId: 'sheet-5', version: 1, zoneId: 'zone-c', items: [{ specimenNo: 'FS-0021' }] });
  assert.equal(dry.reason, 'QUOTA_EXHAUSTED');

  // 邻展區丁额度宽裕，照常出借
  const neighbor = svc.submitSheet({
    sheetId: 'sheet-6', version: 1, zoneId: 'zone-d',
    items: [{ specimenNo: 'FS-0021' }, { specimenNo: 'FS-0022' }],
  });
  assert.equal(neighbor.status, 'approved');
  assert.equal(svc.zoneState('zone-d').quotaRemaining, 4);
});

test('非法输入与未知展区一律拒绝且不留借条', () => {
  assert.equal(svc.submitSheet({ sheetId: 'sheet-x', version: 1, zoneId: 'zone-zzz', items: [{ specimenNo: 'FS-1' }] }).reason, 'UNKNOWN_ZONE');
  assert.equal(svc.submitSheet({ sheetId: 'sheet-y', version: 1, zoneId: 'zone-a', items: [] }).reason, 'EMPTY_SHEET');
  svc.flush();
  assert.equal(svc.slipsOfSheet('sheet-x').length, 0);
  assert.equal(svc.slipsOfSheet('sheet-y').length, 0);
});
