// 自定义切片线格式（.rtile）：14 字节头 + zlib 压缩的 RGBA 像素。
// 仓库内不存放任何预制图像，切片全部由启机脚本在运行期现算产出；
// 浏览器端用 DecompressionStream 解压，Node 端用 zlib，两端走同一字节布局。

export const TILE_MAGIC = 0x5254494c; // 'RTIL'
export const MAGIC_BYTES = [0x52, 0x54, 0x49, 0x4c]; // 文件头即 ASCII 'RTIL'
export const HEADER_BYTES = 14;

// 头部布局（除魔数外小端）：
//   0-3  ASCII 'RTIL'
//   4    version
//   5    level
//   6-7  tx (u16)
//   8-9  ty (u16)
//   10-11 w (u16)
//   12-13 h (u16)
export function encodeTile(tile, deflate) {
  const payload = deflate(tile.data);
  const out = new Uint8Array(HEADER_BYTES + payload.byteLength);
  const view = new DataView(out.buffer);
  out.set(MAGIC_BYTES, 0);
  view.setUint8(4, 1);
  view.setUint8(5, tile.level);
  view.setUint16(6, tile.tx, true);
  view.setUint16(8, tile.ty, true);
  view.setUint16(10, tile.w, true);
  view.setUint16(12, tile.h, true);
  out.set(payload, HEADER_BYTES);
  return out;
}

export function parseHeader(bytes) {
  for (let i = 0; i < 4; i++) {
    if (bytes[i] !== MAGIC_BYTES[i]) throw new Error('bad tile magic');
  }
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  return {
    level: view.getUint8(5),
    tx: view.getUint16(6, true),
    ty: view.getUint16(8, true),
    w: view.getUint16(10, true),
    h: view.getUint16(12, true),
  };
}

export function parseTile(bytes, inflate) {
  const header = parseHeader(bytes);
  const data = inflate(bytes.subarray(HEADER_BYTES));
  if (data.byteLength !== header.w * header.h * 4) {
    throw new Error(`tile payload mismatch: ${data.byteLength}`);
  }
  return { ...header, data };
}
