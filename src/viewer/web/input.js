// 指针输入：拖屏、滚轮缩放（指针为锚）、点选/拖移注记。

export function attachInput(el, handlers) {
  let drag = null;

  const onPointerDown = (e) => {
    el.setPointerCapture(e.pointerId);
    const p = { x: e.offsetX, y: e.offsetY };
    const hit = handlers.hitMarker?.(p.x, p.y);
    drag = { start: p, last: p, marker: hit, moved: false };
  };

  const onPointerMove = (e) => {
    if (!drag) return;
    const p = { x: e.offsetX, y: e.offsetY };
    const dx = p.x - drag.last.x;
    const dy = p.y - drag.last.y;
    if (Math.abs(p.x - drag.start.x) + Math.abs(p.y - drag.start.y) > 3) drag.moved = true;
    if (drag.marker && drag.moved) {
      handlers.markerDrag?.(drag.marker, dx, dy);
    } else if (drag.moved) {
      handlers.pan?.(dx, dy);
    }
    drag.last = p;
  };

  const onPointerUp = (e) => {
    if (!drag) return;
    const p = { x: e.offsetX, y: e.offsetY };
    if (drag.marker && drag.moved) handlers.markerDrop?.(drag.marker);
    else if (!drag.moved) handlers.tap?.(p.x, p.y, drag.marker);
    drag = null;
  };

  const onWheel = (e) => {
    e.preventDefault();
    const factor = Math.exp(-e.deltaY * 0.0016);
    handlers.zoom?.(e.offsetX, e.offsetY, factor);
  };

  el.addEventListener('pointerdown', onPointerDown);
  el.addEventListener('pointermove', onPointerMove);
  el.addEventListener('pointerup', onPointerUp);
  el.addEventListener('wheel', onWheel, { passive: false });

  return () => {
    el.removeEventListener('pointerdown', onPointerDown);
    el.removeEventListener('pointermove', onPointerMove);
    el.removeEventListener('pointerup', onPointerUp);
    el.removeEventListener('wheel', onWheel);
  };
}
