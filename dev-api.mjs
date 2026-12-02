// 本地开发用的 /api/ai 模拟入口。
// 用法：node dev-api.mjs（另开一个终端），再 npm run dev；vite 会把 /api 转发到这里。
// 需要根目录 .env.local 里有 AI_API_KEY（和 Vercel 上配的是同一个）。
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

// 读取 .env.local / .env（只取 AI_ 开头的键）
for (const name of ['.env.local', '.env']) {
  const p = path.join(__dirname, name);
  if (!fs.existsSync(p)) continue;
  for (const line of fs.readFileSync(p, 'utf8').split(/\r?\n/)) {
    const m = line.match(/^([A-Z0-9_]+)\s*=\s*(.*)$/);
    if (m && !process.env[m[1]]) {
      process.env[m[1]] = m[2].replace(/^["']|["']$/g, '');
    }
  }
}

const { default: handler } = await import(pathToFileURL(path.join(__dirname, 'api', 'ai.ts')).href);

const PORT = 5174;

http.createServer(async (req, res) => {
  const chunks = [];
  for await (const c of req) chunks.push(c);
  const raw = Buffer.concat(chunks).toString('utf8');

  let body = raw;
  try { body = raw ? JSON.parse(raw) : {}; } catch { /* 保留原始字符串 */ }

  // 适配 Vercel 的 (req, res) 约定
  let statusCode = 200;
  const adapter = {
    get statusCode() { return statusCode; },
    set statusCode(v) { statusCode = v; },
    setHeader: (k, v) => res.setHeader(k, v),
    status(code) { statusCode = code; return adapter; },
    json(obj) {
      res.writeHead(statusCode, { 'Content-Type': 'application/json; charset=utf-8' });
      res.end(JSON.stringify(obj));
    },
    write(chunk) { if (!res.headersSent) res.writeHead(statusCode); res.write(chunk); },
    end(chunk) { res.end(chunk); },
  };

  const adapted = {
    method: req.method,
    headers: req.headers,
    body,
  };

  try {
    await handler(adapted, adapter);
  } catch (e) {
    console.error('[dev-api]', e);
    if (!res.headersSent) res.writeHead(500, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ code: 'DEV_ERROR', message: String(e?.message || e) }));
  }
}).listen(PORT, () => {
  console.log(`[dev-api] /api/ai 已就绪 → http://localhost:${PORT}/api/ai`);
  if (!process.env.AI_API_KEY) console.log('[dev-api] 警告：AI_API_KEY 未设置，接口会返回 503');
});
