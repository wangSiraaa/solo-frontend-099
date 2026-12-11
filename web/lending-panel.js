// 标本外借面板（动态载入）：提交定版标注单、查看借条与展区闸口状态。

export async function mountLendingPanel(root) {
  root.textContent = '';
  const [zonesRes, catalogRes, slipsRes] = await Promise.all([
    fetch('/api/zones'), fetch('/api/catalog'), fetch('/api/slips'),
  ]);
  const { zones } = await zonesRes.json();
  const catalog = await catalogRes.json();
  const { slips } = await slipsRes.json();

  const h2 = document.createElement('h2');
  h2.textContent = '标本外借';
  const zoneBox = document.createElement('div');
  zoneBox.className = 'zones';
  for (const z of zones) {
    const el = document.createElement('div');
    el.className = 'zone';
    el.innerHTML = `<b>${z.name}</b><br>${z.approvalOpen
      ? `<span class="open">审批开放</span> · 余额 ${z.quotaRemaining}`
      : '<span class="closed">审批关停</span>'}`;
    zoneBox.append(el);
  }

  const form = document.createElement('form');
  form.style.cssText = 'margin-top:16px;display:grid;gap:8px;max-width:520px';
  form.innerHTML = `
    <h2>提交定版标注单</h2>
    <label>标注单号 <input name="sheetId" required value="sheet-${Date.now() % 100000}"></label>
    <label>版次 <input name="version" type="number" min="1" value="1" required></label>
    <label>展区 <select name="zoneId">${zones.map((z) => `<option value="${z.id}">${z.name}</option>`).join('')}</select></label>
    <label>标本号（逗号分隔） <input name="specimens" required placeholder="FS-0001,FS-0002"></label>
    <button type="submit" style="background:#3a4a5e;color:#fff;border:0;border-radius:6px;padding:8px">提交核批</button>
    <div class="result" style="font-size:13px"></div>`;
  const result = form.querySelector('.result');
  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    const fd = new FormData(form);
    const items = String(fd.get('specimens')).split(',').map((s) => s.trim()).filter(Boolean)
      .map((no) => {
        const c = catalog.specimens.find((s) => s.specimenNo === no);
        return { specimenNo: no, layer: c ? c.layer : '未定层' };
      });
    const res = await fetch('/api/sheets', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        sheetId: String(fd.get('sheetId')),
        version: Number(fd.get('version')),
        zoneId: String(fd.get('zoneId')),
        items,
      }),
    });
    const body = await res.json();
    result.textContent = body.status === 'approved'
      ? `已签借条 ${body.slip.id}（冻结存档，hash ${body.hash.slice(0, 12)}…）`
      : `拒借：${body.reason}`;
    mountLendingPanel(root); // 刷新闸口与借条列表
  });

  const slipBox = document.createElement('div');
  slipBox.innerHTML = `<h2 style="margin-top:16px">已落库借条</h2>`;
  const list = document.createElement('div');
  list.className = 'zones';
  for (const s of slips) {
    const el = document.createElement('div');
    el.className = 'zone';
    el.innerHTML = `<b>${s.id}</b>（v${s.version} · ${s.zoneId}）<br>${s.items.map((i) => `${i.specimenNo}@${i.layer}`).join('，')}${s.supersedes ? `<br>取代 ${s.supersedes}` : ''}`;
    list.append(el);
  }
  slipBox.append(list);
  root.append(h2, zoneBox, form, slipBox);
}
