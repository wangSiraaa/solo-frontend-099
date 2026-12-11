// 冷开入口：只拉岩层索引与展区摘要，不静态引入任何查看器/外借引擎模块。
// 点开具体剖面才动态载入切片引擎与标注引擎；点开外借页才动态载入外借面板。

const $ = (sel) => document.querySelector(sel);

async function boot() {
  const res = await fetch('/api/index');
  const { sections, zones } = await res.json();
  renderSections(sections);
  renderZones(zones);
}

function renderSections(sections) {
  const box = $('#section-cards');
  box.textContent = '';
  for (const s of sections) {
    const card = document.createElement('div');
    card.className = 'card';
    const h = document.createElement('h3');
    h.textContent = s.name;
    const p = document.createElement('p');
    p.textContent = s.summary;
    const btn = document.createElement('button');
    btn.textContent = '打开剖面';
    btn.addEventListener('click', () => openSection(s));
    card.append(h, p, btn);
    box.append(card);
  }
}

function renderZones(zones) {
  const box = $('#zone-list');
  box.textContent = '';
  for (const z of zones) {
    const el = document.createElement('div');
    el.className = 'zone';
    const state = z.approvalOpen
      ? `<span class="open">审批开放</span> · 余额 ${z.quotaRemaining}`
      : '<span class="closed">审批关停</span>';
    el.innerHTML = `<b>${z.name}</b><br>${state}`;
    box.append(el);
  }
}

let viewerApp = null;
async function openSection(section) {
  $('#index-view').style.display = 'none';
  $('#lending-view').style.display = 'none';
  $('#stage').style.display = 'block';
  setActiveTab(null);
  if (!viewerApp) {
    // 动态载入：切片调度器、合成器、标注引擎此刻才进内存
    const mod = await import('/src/viewer/web/viewer-app.js');
    viewerApp = mod;
  }
  viewerApp.mountViewer(document.querySelector('#viewer-root'), section, {
    onClose: () => {
      viewerApp.unmountViewer();
      $('#stage').style.display = 'none';
      $('#index-view').style.display = 'block';
      setActiveTab($('#tab-index'));
    },
  });
}

async function openLending() {
  $('#index-view').style.display = 'none';
  $('#stage').style.display = 'none';
  if (viewerApp) viewerApp.unmountViewer();
  const view = $('#lending-view');
  view.style.display = 'block';
  const mod = await import('/web/lending-panel.js');
  mod.mountLendingPanel(view);
}

function setActiveTab(btn) {
  for (const b of document.querySelectorAll('nav button')) b.classList.remove('active');
  if (btn) btn.classList.add('active');
}

$('#tab-index').addEventListener('click', () => {
  if (viewerApp) viewerApp.unmountViewer();
  $('#stage').style.display = 'none';
  $('#lending-view').style.display = 'none';
  $('#index-view').style.display = 'block';
  setActiveTab($('#tab-index'));
  boot();
});
$('#tab-lending').addEventListener('click', () => {
  setActiveTab($('#tab-lending'));
  openLending();
});

boot();
