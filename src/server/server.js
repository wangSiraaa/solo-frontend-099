// 单机 HTTP 服务：静态页 + 岩层索引/清单/切片 API + 标本外借 API。
// 冷开进页只露岩层索引与展区摘要，切片与标注引擎皆按需动态载入。

import http from 'node:http';
import { readFile } from 'node:fs/promises';
import path from 'node:path';

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.rtile': 'application/octet-stream',
  '.css': 'text/css; charset=utf-8',
};

function sendJson(res, status, body) {
  const payload = JSON.stringify(body);
  res.writeHead(status, { 'content-type': 'application/json; charset=utf-8' });
  res.end(payload);
}

async function sendFile(res, file) {
  try {
    const data = await readFile(file);
    const ext = path.extname(file);
    res.writeHead(200, {
      'content-type': MIME[ext] ?? 'application/octet-stream',
      ...(ext === '.rtile' ? { 'cache-control': 'public, max-age=31536000, immutable' } : {}),
    });
    res.end(data);
  } catch {
    sendJson(res, 404, { error: 'not_found' });
  }
}

async function readBody(req) {
  const chunks = [];
  for await (const c of req) chunks.push(c);
  return Buffer.concat(chunks).toString('utf8');
}

export function createServer({ rootDir, runtimeDir, lending }) {
  const tilesDir = path.join(runtimeDir, 'tiles');

  return http.createServer(async (req, res) => {
    const url = new URL(req.url, 'http://localhost');
    const p = url.pathname;

    try {
      // —— 岩层索引与展区摘要（冷开首屏唯一必需的数据） ——
      if (p === '/api/index') {
        const sections = JSON.parse(await readFile(path.join(runtimeDir, 'sections.json'), 'utf8'));
        return sendJson(res, 200, { sections, zones: lending.listZones() });
      }
      if (p === '/api/catalog') {
        return sendFile(res, path.join(runtimeDir, 'catalog.json'));
      }
      // —— 剖面清单 / 切片（点开具体剖面后才会被请求） ——
      let m = p.match(/^\/api\/sections\/([\w-]+)\/manifest$/);
      if (m) return sendFile(res, path.join(tilesDir, m[1], 'manifest.json'));
      m = p.match(/^\/api\/sections\/([\w-]+)\/tiles\/(\d+)\/(\d+)\/(\d+)$/);
      if (m) return sendFile(res, path.join(tilesDir, m[1], `l${m[2]}`, `t${m[3]}_${m[4]}.rtile`));

      // —— 标本外借 ——
      if (p === '/api/zones') return sendJson(res, 200, { zones: lending.listZones() });
      if (p === '/api/sheets' && req.method === 'POST') {
        const sheet = JSON.parse(await readBody(req));
        const result = lending.submitSheet(sheet);
        lending.flush(); // 服务端即写即读，读投影随请求冲灌
        return sendJson(res, result.status === 'approved' ? 201 : 409, result);
      }
      if (p === '/api/slips') {
        lending.flush();
        const slips = [...lending.projection.slips.values()];
        return sendJson(res, 200, { slips });
      }

      // —— 静态资源 ——
      if (p === '/' || p === '/index.html') return sendFile(res, path.join(rootDir, 'web', 'index.html'));
      if (p.startsWith('/web/')) return sendFile(res, path.join(rootDir, p));
      if (p.startsWith('/src/')) return sendFile(res, path.join(rootDir, p));

      return sendJson(res, 404, { error: 'not_found' });
    } catch (err) {
      return sendJson(res, 500, { error: 'internal', message: String(err?.message ?? err) });
    }
  });
}
