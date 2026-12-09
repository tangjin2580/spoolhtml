#!/usr/bin/env node
/* ===========================================================
   本���开发服务器
   —— 静态文件来自 web/，API 请求转发到 NAS 上的网关（192.168.31.5:8088）
   用法：node tools/serve.js [端口]
   =========================================================== */
'use strict';

const http = require('http');
const fs = require('fs');
const path = require('path');

const ROOT = path.resolve(__dirname, '..');
const WEB = path.join(ROOT, 'web');
const PORT = parseInt(process.argv[2], 10) || 8097;
const UPSTREAM = 'http://192.168.31.5:8088';

// 需要转发到上游的 API 前缀
const API_PREFIX = ['/spools', '/trays', '/ha-api', '/history', '/spool-use'];

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.woff2': 'font/woff2',
  '.woff': 'font/woff',
  '.ttf': 'font/ttf',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.ico': 'image/x-icon'
};

function serveStatic(req, res) {
  let urlPath = decodeURIComponent(req.url.split('?')[0]);
  if (urlPath === '/') urlPath = '/index.html';
  const file = path.join(WEB, urlPath);
  if (!file.startsWith(WEB)) { res.writeHead(403); res.end('forbidden'); return; }
  fs.readFile(file, (err, buf) => {
    if (err) { res.writeHead(404); res.end('not found: ' + urlPath); return; }
    res.writeHead(200, {
      'Content-Type': MIME[path.extname(file)] || 'application/octet-stream',
      'Cache-Control': 'no-cache'
    });
    res.end(buf);
  });
}

function proxy(req, res) {
  const proxyReq = http.request(UPSTREAM + req.url, {
    method: req.method,
    headers: Object.assign({}, req.headers, { host: '192.168.31.5:8088' })
  }, (proxyRes) => {
    res.writeHead(proxyRes.statusCode, proxyRes.headers);
    proxyRes.pipe(res);
  });
  proxyReq.on('error', (e) => {
    res.writeHead(502);
    res.end('proxy error: ' + e.message);
  });
  req.pipe(proxyReq);
}

http.createServer((req, res) => {
  const p = req.url.split('?')[0];
  if (API_PREFIX.some((pre) => p === pre || p.startsWith(pre + '/'))) proxy(req, res);
  else serveStatic(req, res);
}).listen(PORT, '127.0.0.1', () => {
  console.log('开发服务器已启动: http://127.0.0.1:' + PORT + '/');
  console.log('静态目录: web/    API 转发: ' + UPSTREAM);
});
