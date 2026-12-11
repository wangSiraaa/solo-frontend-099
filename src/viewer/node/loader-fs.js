// Node 端取片器：从运行期现算的 .rtile 文件按需读取并解压（真机质检用）。

import { readFile } from 'node:fs/promises';
import { inflateSync } from 'node:zlib';
import path from 'node:path';
import { parseTile } from '../../shared/tile-format.js';

export function createFsLoader(tilesDir) {
  return async function loadTile(sectionId, level, tx, ty) {
    const file = path.join(tilesDir, sectionId, `l${level}`, `t${tx}_${ty}.rtile`);
    const bytes = await readFile(file);
    return parseTile(bytes, (d) => inflateSync(Buffer.from(d.buffer, d.byteOffset, d.byteLength)));
  };
}
