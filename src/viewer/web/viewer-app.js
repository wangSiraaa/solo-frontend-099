// 查看器装配：切片调度 + 合成渲染 + 世界坐标注记 + 可逆命令栈。
// 本模块只在点开具体剖面后被动态导入，不进冷开首发包。

import { Viewport } from '../core/viewport.js';
import { TileScheduler } from '../core/tile-scheduler.js';
import { TileCache } from '../core/tile-cache.js';
import { Compositor } from '../core/compositor.js';
import { AnnotationStore } from '../core/annotations.js';
import { CommandStack, addMarkerCmd, moveMarkerCmd, removeMarkerCmd } from '../core/undo.js';
import { FrameStats } from '../core/frame-stats.js';
import { TileQueue } from '../core/tile-queue.js';
import { CanvasSurface } from './surface-canvas.js';
import { createHttpLoader } from './loader-web.js';
import { attachInput } from './input.js';

const STRATEGIES = {
  immediate: { budget: 8 * 1024 * 1024, label: '即时裁片（低内存）' },
  pyramid: { budget: 24 * 1024 * 1024, label: '金字塔预取（顺滑）' },
};

let active = null;

export async function mountViewer(root, section, { onClose }) {
  unmountViewer();
  const manifest = await (await fetch(`/api/sections/${section.id}/manifest`)).json();
  const catalog = await (await fetch('/api/catalog')).json();
  const layerNames = manifest.layers;

  root.textContent = '';
  root.innerHTML = `
    <div class="vwrap" style="position:absolute;inset:0;overflow:hidden;background:#121216">
      <canvas style="position:absolute;inset:0;width:100%;height:100%;touch-action:none;cursor:grab"></canvas>
      <div class="hud" style="position:absolute;top:10px;left:10px;background:rgba(18,20,24,.86);border:1px solid #333a44;border-radius:8px;padding:8px 12px;font-size:12px;color:#cfc9ba;pointer-events:none;white-space:pre"></div>
      <div class="bar" style="position:absolute;top:10px;right:10px;display:flex;gap:6px">
        <button data-act="strategy" title="切换取片策略"></button>
        <button data-act="undo" title="撤销 (Ctrl+Z)">↶ 撤回</button>
        <button data-act="redo" title="重做 (Ctrl+Shift+Z)">↷ 重做</button>
        <button data-act="fit">全幅</button>
        <button data-act="close">关闭</button>
      </div>
      <form class="mform" style="position:absolute;display:none;background:#1d2026;border:1px solid #3a4150;border-radius:8px;padding:10px;gap:6px;flex-direction:column;font-size:12px;z-index:5">
        <b style="color:#ecdfc0">钉注化石编号</b>
        <input name="specimenNo" list="spec-list" placeholder="标本号 FS-…" required style="width:170px">
        <datalist id="spec-list"></datalist>
        <select name="layer">${layerNames.map((l) => `<option>${l}</option>`).join('')}</select>
        <div style="display:flex;gap:6px">
          <button type="submit">钉上</button>
          <button type="button" data-act="cancel">取消</button>
        </div>
      </form>
      <div class="mtip" style="position:absolute;display:none;background:#1d2026;border:1px solid #3a4150;border-radius:8px;padding:8px;font-size:12px;z-index:5"></div>
    </div>`;
  const wrap = root.querySelector('.vwrap');
  const canvas = root.querySelector('canvas');
  const hud = root.querySelector('.hud');
  const form = root.querySelector('.mform');
  const mtip = root.querySelector('.mtip');
  const specList = root.querySelector('#spec-list');
  for (const s of catalog.specimens.filter((s) => s.sectionId === section.id)) {
    const opt = document.createElement('option');
    opt.value = s.specimenNo;
    specList.append(opt);
  }
  for (const b of root.querySelectorAll('.bar button')) {
    b.style.cssText = 'background:#262b33;color:#cfc9ba;border:1px solid #343a44;border-radius:6px;padding:5px 10px;cursor:pointer;font-size:12px';
  }

  // —— 引擎装配 ——
  const viewport = new Viewport(manifest.width, manifest.height, 8, 8);
  const cache = new TileCache({ budgetBytes: STRATEGIES.immediate.budget });
  const scheduler = new TileScheduler({ manifest, strategy: 'immediate', tileSize: manifest.tileSize });
  const compositor = new Compositor({ cache, manifest, tileSize: manifest.tileSize });
  const surface = new CanvasSurface(canvas);
  const store = new AnnotationStore();
  const stack = new CommandStack(store);
  const frameStats = new FrameStats(240);
  const queue = new TileQueue(createHttpLoader(), { concurrency: 4 });
  let strategy = 'immediate';
  let dirty = true;
  let destroyed = false;
  let raf = 0;
  let lastFrame = performance.now();
  let fps = 0;

  // 注记持久化（本机终端）
  const storeKey = `annotations:${section.id}`;
  for (const m of JSON.parse(localStorage.getItem(storeKey) ?? '[]')) store.put(m);
  const persist = () => localStorage.setItem(storeKey, JSON.stringify(store.snapshot()));

  queue.onTile = (key, tile) => { cache.set(key, tile); dirty = true; };

  function resize() {
    const r = wrap.getBoundingClientRect();
    const w = Math.max(64, Math.floor(r.width));
    const h = Math.max(64, Math.floor(r.height));
    if (canvas.width !== w || canvas.height !== h) {
      surface.resize(w, h);
      viewport.resize(w, h);
      dirty = true;
    }
  }
  const ro = new ResizeObserver(resize);
  ro.observe(wrap);
  resize();
  viewport.fit();

  function maintainCache(plan) {
    const neededKeys = new Set(plan.needed.map((t) => t.key));
    if (strategy === 'immediate') {
      cache.evictOutside(neededKeys); // 离屏即弃，内存水位最低
    } else {
      const keep = new Set([...neededKeys, ...plan.prefetch.map((t) => t.key)]);
      cache.evictToBudget(keep); // 预算内 LRU，预载池托底
    }
  }

  function frame(now) {
    if (destroyed) return;
    raf = requestAnimationFrame(frame);
    if (!dirty && !queue.busy) return;
    const t0 = performance.now();
    const plan = scheduler.plan(viewport);
    const stats = compositor.render(surface, viewport, store, plan);
    maintainCache(plan);
    frameStats.record(performance.now() - t0);
    fps = 1000 / Math.max(1, now - lastFrame);
    lastFrame = now;
    // 缺片与预载片统一入队，异步解码，绝不阻塞本帧
    queue.request(section.id, plan.needed.filter((t) => !cache.has(t.key)));
    queue.request(section.id, plan.prefetch.filter((t) => !cache.has(t.key)));
    dirty = false;
    hud.textContent =
      `${section.name}\n` +
      `策略 ${STRATEGIES[strategy].label} · 层级 L${stats.level}\n` +
      `帧 ${fps.toFixed(0)} fps · 渲染 p90 ${frameStats.p90.toFixed(1)} ms\n` +
      `驻留切片 ${cache.size} 片 ${(cache.bytes / 1048576).toFixed(1)} MB · 注记 ${store.count} 个`;
  }

  // —— 交互 ——
  let dragMarker = null;
  let dragFrom = null;
  const detach = attachInput(canvas, {
    pan: (dx, dy) => { viewport.panBy(dx, dy); dirty = true; },
    zoom: (x, y, f) => { viewport.zoomAt(x, y, f); dirty = true; },
    hitMarker: (x, y) => {
      for (const m of store.list()) {
        const p = viewport.worldToScreen(m.wx, m.wy);
        if (Math.abs(p.x - x) <= 8 && Math.abs(p.y - y) <= 8) return m;
      }
      return null;
    },
    markerDrag: (m, dx, dy) => {
      if (dragMarker !== m.id) { dragMarker = m.id; dragFrom = { x: m.wx, y: m.wy }; }
      const w = viewport.screenToWorld(
        viewport.worldToScreen(m.wx, m.wy).x + dx,
        viewport.worldToScreen(m.wx, m.wy).y + dy,
      );
      store.setPosition(m.id, w.x, w.y);
      dirty = true;
    },
    markerDrop: (m) => {
      if (dragMarker && dragFrom) {
        const to = { x: m.wx, y: m.wy };
        store.setPosition(m.id, dragFrom.x, dragFrom.y);
        stack.execute(moveMarkerCmd(m.id, dragFrom, to));
        persist();
      }
      dragMarker = null; dragFrom = null; dirty = true;
    },
    tap: (x, y, marker) => {
      if (marker) return showMarkerTip(marker, x, y);
      const w = viewport.screenToWorld(x, y);
      form.style.display = 'flex';
      form.style.left = `${Math.min(x + 8, canvas.width - 200)}px`;
      form.style.top = `${Math.min(y + 8, canvas.height - 150)}px`;
      form.dataset.wx = w.x;
      form.dataset.wy = w.y;
      form.specimenNo.focus();
    },
  });

  function showMarkerTip(m, x, y) {
    mtip.style.display = 'block';
    mtip.style.left = `${Math.min(x + 10, canvas.width - 240)}px`;
    mtip.style.top = `${Math.min(y + 10, canvas.height - 110)}px`;
    mtip.innerHTML = `<b style="color:#ecdfc0">${m.specimenNo}</b> · ${m.layer}<br>世界坐标 (${m.wx.toFixed(1)}, ${m.wy.toFixed(1)})<br><button data-act="del" style="margin-top:6px">删除注记</button>`;
    mtip.querySelector('[data-act=del]').onclick = () => {
      stack.execute(removeMarkerCmd(m));
      mtip.style.display = 'none';
      persist();
      dirty = true;
    };
    setTimeout(() => { mtip.style.display = 'none'; }, 6000);
  }

  form.addEventListener('submit', (e) => {
    e.preventDefault();
    const marker = {
      id: store.nextId(),
      wx: Number(form.dataset.wx),
      wy: Number(form.dataset.wy),
      specimenNo: form.specimenNo.value.trim(),
      layer: form.layer.value,
    };
    stack.execute(addMarkerCmd(marker));
    form.reset();
    form.style.display = 'none';
    persist();
    dirty = true;
  });
  form.querySelector('[data-act=cancel]').onclick = () => { form.style.display = 'none'; };

  const bar = root.querySelector('.bar');
  const stratBtn = bar.querySelector('[data-act=strategy]');
  const syncBar = () => {
    stratBtn.textContent = STRATEGIES[strategy].label;
    bar.querySelector('[data-act=undo]').disabled = !stack.canUndo;
    bar.querySelector('[data-act=redo]').disabled = !stack.canRedo;
  };
  stratBtn.onclick = () => {
    strategy = strategy === 'immediate' ? 'pyramid' : 'immediate';
    scheduler.setStrategy(strategy);
    cache.budgetBytes = STRATEGIES[strategy].budget;
    dirty = true;
    syncBar();
  };
  bar.querySelector('[data-act=undo]').onclick = () => { stack.undo(); persist(); dirty = true; syncBar(); };
  bar.querySelector('[data-act=redo]').onclick = () => { stack.redo(); persist(); dirty = true; syncBar(); };
  bar.querySelector('[data-act=fit]').onclick = () => { viewport.fit(); dirty = true; };
  bar.querySelector('[data-act=close]').onclick = () => onClose?.();
  const onKey = (e) => {
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'z') {
      e.preventDefault();
      if (e.shiftKey) stack.redo(); else stack.undo();
      persist(); dirty = true; syncBar();
    }
  };
  window.addEventListener('keydown', onKey);

  const hudTimer = setInterval(() => { syncBar(); }, 400);
  syncBar();
  raf = requestAnimationFrame(frame);

  active = {
    destroy() {
      destroyed = true;
      cancelAnimationFrame(raf);
      clearInterval(hudTimer);
      ro.disconnect();
      detach();
      window.removeEventListener('keydown', onKey);
      root.textContent = '';
    },
  };
}

export function unmountViewer() {
  if (active) {
    active.destroy();
    active = null;
  }
}
