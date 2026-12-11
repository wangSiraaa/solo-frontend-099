// 浏览器端取片器：按需 fetch 单片 .rtile，DecompressionStream 解压。
// 绝不整幅拉取；取片异步进行，主线程渲染不等解码。

import { parseHeader, HEADER_BYTES } from '../../shared/tile-format.js';

async function inflate(bytes) {
  const stream = new Blob([bytes]).stream().pipeThrough(new DecompressionStream('deflate'));
  const buf = await new Response(stream).arrayBuffer();
  return new Uint8Array(buf);
}

export function createHttpLoader() {
  return async function loadTile(sectionId, level, tx, ty) {
    const res = await fetch(`/api/sections/${sectionId}/tiles/${level}/${tx}/${ty}`);
    if (!res.ok) throw new Error(`tile ${res.status}`);
    const bytes = new Uint8Array(await res.arrayBuffer());
    const header = parseHeader(bytes);
    const data = await inflate(bytes.subarray(HEADER_BYTES));
    return { ...header, data };
  };
}
