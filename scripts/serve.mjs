// Local preview: node scripts/serve.mjs [port]
// Serves site/ at /scriptcheck/ (the path it has on michael-han.com) and forwards
// /scriptcheck/api/* to the live API, so checks run against real data (and use real Pangram credits).
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { getscriptPage } from './getscript-page.mjs';
const site = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', 'site');
const port = Number(process.argv[2] || process.env.PORT || 8655);
const LIVE = 'https://www.michael-han.com';
const types = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.json': 'application/json', '.svg': 'image/svg+xml', '.png': 'image/png', '.jpg': 'image/jpeg' };

http.createServer(async (req, res) => {
  const url = new URL(req.url, 'http://x');
  let p = decodeURIComponent(url.pathname);
  if (p.startsWith('/scriptcheck/api/')) {
    const body = ['GET', 'HEAD'].includes(req.method) ? undefined : await new Promise(r => { const c = []; req.on('data', d => c.push(d)); req.on('end', () => r(Buffer.concat(c))); });
    const headers = { 'content-type': req.headers['content-type'] || '' };
    if (req.headers.authorization) headers.authorization = req.headers.authorization;
    if (req.headers['x-admin-token']) headers['x-admin-token'] = req.headers['x-admin-token'];
    try {
      const up = await fetch(LIVE + url.pathname + url.search, { method: req.method, headers, body });
      res.writeHead(up.status, { 'Content-Type': up.headers.get('content-type') || 'application/json' });
      return res.end(Buffer.from(await up.arrayBuffer()));
    } catch (e) { res.writeHead(502); return res.end(String(e)); }
  }
  if (p === '/getscript' || p === '/getscript/' || p === '/getscript/index.html') {
    res.writeHead(200, { 'Content-Type': types['.html'], 'Cache-Control': 'no-store' });
    return res.end(getscriptPage(fs.readFileSync(path.join(site, 'index.html'), 'utf8')));
  }
  if (p === '/' || p === '/scriptcheck') { res.writeHead(302, { Location: '/scriptcheck/' }); return res.end(); }
  if (!p.startsWith('/scriptcheck/')) { res.writeHead(404); return res.end('Not found'); }
  p = p.slice('/scriptcheck'.length);
  if (p.endsWith('/')) p += 'index.html';
  const file = path.normalize(path.join(site, p));
  if (!file.startsWith(site)) { res.writeHead(403); return res.end(); }
  fs.readFile(file, (err, data) => {
    if (err) { res.writeHead(404); return res.end('Not found'); }
    res.writeHead(200, { 'Content-Type': types[path.extname(file)] || 'application/octet-stream', 'Cache-Control': 'no-store' });
    res.end(data);
  });
}).listen(port, '127.0.0.1', () => console.log('scriptcheck at http://localhost:' + port + '/scriptcheck/ and /getscript/'));
