import http from 'node:http';
import { readFile, stat } from 'node:fs/promises';
import { createReadStream, existsSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const htmlDir = existsSync(path.join(__dirname, 'html', 'index.html')) ? path.join(__dirname, 'html') : __dirname;
const assetsDir = existsSync(path.join(__dirname, 'assets')) ? path.join(__dirname, 'assets') : path.join(htmlDir, 'assets');
const port = Number(process.env.PORT || 8000);
const AMAP_KEY = process.env.AMAP_KEY || '';

// 云端 KV（与前端直连兜底保持同一路径，服务端仅做同源代理）
const KV = {
  siteEdit: 'https://mantledb.sh/v2/evlab-params-7k3m9x/site-edit',
  params: 'https://mantledb.sh/v2/evlab-params-7k3m9x/params',
  guestbook: 'https://mantledb.sh/v2/evlab-guestbook-9k4m2x/msgs'
};
const BROWSER_UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0 Safari/537.36';
const MIME = {
  '.html': 'text/html; charset=utf-8', '.htm': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8', '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8', '.json': 'application/json; charset=utf-8',
  '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.webp': 'image/webp',
  '.svg': 'image/svg+xml', '.ico': 'image/x-icon', '.glb': 'model/gltf-binary',
  '.woff2': 'font/woff2', '.wasm': 'application/wasm', '.txt': 'text/plain; charset=utf-8'
};

function setCors(res) {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization');
  res.setHeader('Access-Control-Allow-Methods', 'GET, POST, PUT, PATCH, DELETE, HEAD, OPTIONS');
  res.setHeader('Access-Control-Max-Age', '86400');
}
function sendJson(res, status, obj) {
  setCors(res);
  const body = Buffer.from(JSON.stringify(obj));
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', 'Content-Length': String(body.length) });
  res.end(body);
}
function sendText(res, status, text, type) {
  setCors(res);
  const body = Buffer.from(String(text));
  res.writeHead(status, { 'Content-Type': type || 'text/plain; charset=utf-8', 'Cache-Control': 'no-store', 'Content-Length': String(body.length) });
  res.end(body);
}
async function readBody(req, limit = 4 * 1024 * 1024) {
  const chunks = []; let size = 0;
  for await (const c of req) {
    size += c.length; if (size > limit) throw new Error('body too large');
    chunks.push(c);
  }
  return Buffer.concat(chunks);
}
async function fetchWithTimeout(url, opts = {}, timeout = 10000) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeout);
  try { return await fetch(url, Object.assign({ signal: ctrl.signal }, opts)); }
  finally { clearTimeout(timer); }
}

// ---------- 云端 KV 代理（site-edit / params / guestbook） ----------
async function proxyKv(req, res, target) {
  setCors(res);
  if (req.method === 'OPTIONS') { res.writeHead(204); return res.end(); }
  try {
    if (req.method === 'GET' || req.method === 'HEAD') {
      const r = await fetchWithTimeout(target, { headers: { Accept: 'application/json', 'User-Agent': BROWSER_UA } }, 12000);
      const text = await r.text();
      res.writeHead(r.ok ? 200 : (r.status || 502), { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
      return res.end(req.method === 'HEAD' ? undefined : text);
    }
    if (req.method === 'POST' || req.method === 'PUT') {
      const body = await readBody(req);
      const r = await fetchWithTimeout(target, { method: 'POST', headers: { 'Content-Type': 'application/json', Accept: 'application/json', 'User-Agent': BROWSER_UA }, body }, 12000);
      const text = await r.text();
      res.writeHead(r.ok ? 200 : (r.status || 502), { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
      return res.end(text || '{}');
    }
    res.writeHead(405, { Allow: 'GET, HEAD, POST, OPTIONS' });
    res.end();
  } catch (e) {
    sendJson(res, 502, { code: 'KV_ERROR', message: String((e && e.message) || e) });
  }
}

// ---------- 高德代理 ----------
async function amapGet(pathname, params, timeout = 9000) {
  if (!AMAP_KEY) throw new Error('AMAP_KEY_MISSING');
  const qs = new URLSearchParams(Object.assign({}, params, { key: AMAP_KEY }));
  const url = 'https://restapi.amap.com' + pathname + '?' + qs.toString();
  let lastErr = null;
  // 高德偶发返回风控页（非 JSON），重试一次
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      const r = await fetchWithTimeout(url, { headers: { Accept: 'application/json', 'User-Agent': BROWSER_UA } }, timeout);
      const text = await r.text();
      let j = null;
      try { j = JSON.parse(text); } catch (e) { j = null; }
      if (j) return j;
      lastErr = new Error('AMAP_NON_JSON');
    } catch (e) { lastErr = e; }
  }
  throw lastErr || new Error('AMAP_FAILED');
}

function amapRouteStepName(st) {
  const instr = String(st.instruction || '').replace(/<[^>]+>/g, '');
  const m = instr.match(/^沿(.+?)行驶/);
  if (!m) return instr || st.road || '';
  let parts = m[1].replace(/途径/g, ' ').replace(/[、，,]/g, ' ').replace(/向(?:东北|西北|东南|西南|东|西|南|北)$/, '').replace(/\s+/g, ' ').trim().split(' ').filter(Boolean);
  // 去掉被更长路名包含的短名（如「人民路立交桥」包含「人民路」）
  parts = parts.filter((p, i) => !parts.some((q, j) => j !== i && q.length > p.length && q.includes(p)));
  return parts.slice(0, 7).join(' ');
}
function amapPolyline(poly) {
  return String(poly || '').split(';').map(s => {
    const a = s.split(','); const lon = Number(a[0]), lat = Number(a[1]);
    return (isFinite(lon) && isFinite(lat)) ? [lon, lat] : null;
  }).filter(Boolean);
}
function convertAmapPath(p) {
  const steps = (p.steps || []).map(st => ({
    name: amapRouteStepName(st), ref: '',
    distance: Number(st.distance) || 0, duration: Number(st.duration) || 0,
    geometry: { coordinates: amapPolyline(st.polyline) }
  }));
  const geometry = [];
  steps.forEach(st => st.geometry.coordinates.forEach(c => {
    const last = geometry[geometry.length - 1];
    if (!last || last[0] !== c[0] || last[1] !== c[1]) geometry.push(c);
  }));
  return { geometry: { coordinates: geometry }, distance: Number(p.distance) || 0, duration: Number(p.duration) || 0, legs: [{ steps }] };
}
async function amapDriving(coords) {
  const params = { origin: coords[0], destination: coords[coords.length - 1], extensions: 'base' };
  if (coords.length > 2) params.waypoints = coords.slice(1, -1).join(';');
  const j = await amapGet('/v3/direction/driving', params, 12000);
  if (j && j.status === '1' && j.route && j.route.paths && j.route.paths[0]) return { ok: true, path: j.route.paths[0] };
  return { ok: false, message: (j && (j.info || j.infocode)) || 'ROUTE_FAIL' };
}
async function handleRoute(req, res, url) {
  setCors(res);
  if (req.method === 'OPTIONS') { res.writeHead(204); return res.end(); }
  const raw = url.searchParams.get('coords') || '';
  const coords = raw.split(';').map(s => s.trim()).filter(Boolean).filter((c, i, arr) => i === 0 || c !== arr[i - 1]);
  if (coords.length < 2) return sendJson(res, 400, { code: 'BAD_COORDS', message: 'coords 需要至少两个 lng,lat 点' });
  try {
    const result = await amapDriving(coords);
    let route = null;
    if (result.ok) {
      route = convertAmapPath(result.path);
    } else if (coords.length > 2) {
      // 多途经点整条请求失败时，退化为逐段请求并拼接（规避高德总里程/途经点限制）
      const mergedSteps = [], geometry = []; let totalDist = 0, totalDur = 0, failMsg = result.message;
      for (let i = 0; i < coords.length - 1; i++) {
        const seg = await amapDriving([coords[i], coords[i + 1]]);
        if (!seg.ok) { failMsg = seg.message; route = null; break; }
        const cv = convertAmapPath(seg.path);
        mergedSteps.push(...cv.legs[0].steps);
        cv.geometry.coordinates.forEach(c => { const last = geometry[geometry.length - 1]; if (!last || last[0] !== c[0] || last[1] !== c[1]) geometry.push(c); });
        totalDist += cv.distance; totalDur += cv.duration;
        route = { geometry: { coordinates: geometry }, distance: totalDist, duration: totalDur, legs: [{ steps: mergedSteps }] };
      }
      if (!route) return sendJson(res, 502, { code: 'AMAP_ROUTE_FAILED', message: failMsg });
    } else {
      return sendJson(res, 502, { code: 'AMAP_ROUTE_FAILED', message: result.message });
    }
    return sendJson(res, 200, { code: 'Ok', source: '高德路线', routes: [route] });
  } catch (e) {
    return sendJson(res, 502, { code: 'AMAP_ROUTE_FAILED', message: String((e && e.message) || e) });
  }
}
async function handleGeocode(req, res, url) {
  setCors(res);
  if (req.method === 'OPTIONS') { res.writeHead(204); return res.end(); }
  const q = (url.searchParams.get('q') || '').trim();
  if (!q) return sendJson(res, 200, { lat: null, lon: null });
  try {
    const j = await amapGet('/v3/geocode/geo', { address: q }, 8000);
    const g = j && j.status === '1' && j.geocodes && j.geocodes[0];
    if (!g || !g.location) return sendJson(res, 200, { lat: null, lon: null });
    const a = String(g.location).split(','); const lon = Number(a[0]), lat = Number(a[1]);
    if (!isFinite(lat) || !isFinite(lon)) return sendJson(res, 200, { lat: null, lon: null });
    return sendJson(res, 200, { name: g.formatted_address || q, lat, lon, src: 'amap', level: g.level || '' });
  } catch (e) {
    return sendJson(res, 502, { code: 'API_ERROR', message: String((e && e.message) || e) });
  }
}
async function handleSuggest(req, res, url) {
  setCors(res);
  if (req.method === 'OPTIONS') { res.writeHead(204); return res.end(); }
  const q = (url.searchParams.get('q') || '').trim();
  if (!q) return sendJson(res, 200, { items: [] });
  try {
    const j = await amapGet('/v3/assistant/inputtips', { keywords: q, datatype: 'all', citylimit: 'false' }, 8000);
    const tips = (j && Array.isArray(j.tips)) ? j.tips : [];
    const items = [];
    for (const t of tips) {
      if (!t || !t.name || !t.location) continue;
      const a = String(t.location).split(','); const lon = Number(a[0]), lat = Number(a[1]);
      if (!isFinite(lat) || !isFinite(lon)) continue;
      const sub = [t.district, t.address].filter(x => x && typeof x === 'string').join(' · ');
      items.push({ name: String(t.name), sub: sub || '在线地址', lat, lon, src: 'amap' });
      if (items.length >= 10) break;
    }
    return sendJson(res, 200, { items });
  } catch (e) {
    return sendJson(res, 502, { code: 'API_ERROR', message: String((e && e.message) || e) });
  }
}
async function handleChargers(req, res, url) {
  setCors(res);
  if (req.method === 'OPTIONS') { res.writeHead(204); return res.end(); }
  const lat = Number(url.searchParams.get('lat')), lon = Number(url.searchParams.get('lon'));
  let radius = Number(url.searchParams.get('radius') || 18000);
  if (!isFinite(lat) || !isFinite(lon)) return sendJson(res, 200, { items: [] });
  radius = Math.max(500, Math.min(50000, isFinite(radius) ? radius : 18000));
  try {
    const j = await amapGet('/v3/place/around', { location: lon.toFixed(6) + ',' + lat.toFixed(6), types: '011100', radius: String(Math.round(radius)), offset: '20', page: '1', sortrule: 'distance' }, 9000);
    const pois = (j && j.status === '1' && Array.isArray(j.pois)) ? j.pois : [];
    const items = [];
    for (const p of pois) {
      if (!p || !p.location) continue;
      const a = String(p.location).split(','); const plon = Number(a[0]), plat = Number(a[1]);
      if (!isFinite(plat) || !isFinite(plon)) continue;
      items.push({
        id: String(p.id || ''), name: String(p.name || '高德充电站'), lat: plat, lon: plon,
        address: typeof p.address === 'string' ? p.address : '', dist: (Number(p.distance) || 0) / 1000, src: 'amap'
      });
    }
    return sendJson(res, 200, { items });
  } catch (e) {
    return sendJson(res, 502, { code: 'API_ERROR', message: String((e && e.message) || e) });
  }
}
function clientIp(req) {
  const xff = String(req.headers['x-forwarded-for'] || '').split(',')[0].trim();
  const cand = xff || String(req.headers['x-real-ip'] || '').trim() || String(req.headers['x-client-ip'] || '').trim() || String(req.headers['x-envoy-external-address'] || '').trim();
  if (!/^[0-9a-fA-F:.]{3,45}$/.test(cand)) return '';
  if (/^(10\.|127\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.|169\.254\.|::1$|fc|fd|fe80)/i.test(cand)) return '';
  return cand;
}
async function amapIpLookup(ip) {
  const j = await amapGet('/v3/ip', ip ? { ip } : {}, 6000);
  if (!j || j.status !== '1') return null;
  const pts = String(j.rectangle || '').split(';').map(s => s.split(',').map(Number)).filter(a => a.length === 2 && isFinite(a[0]) && isFinite(a[1]));
  if (pts.length < 2) return null;
  const lon = (pts[0][0] + pts[1][0]) / 2, lat = (pts[0][1] + pts[1][1]) / 2;
  return { lat, lon, city: (typeof j.city === 'string' && j.city) || (typeof j.province === 'string' && j.province) || '', src: 'amap-ip' };
}
async function handleIpLocate(req, res) {
  setCors(res);
  if (req.method === 'OPTIONS') { res.writeHead(204); return res.end(); }
  try {
    // 优先用访客真实 IP 定位（服务端出口 IP 常为机房地址，高德可能无法解析）；失败再按出口 IP 兜底
    const ip = clientIp(req);
    let loc = ip ? await amapIpLookup(ip) : null;
    if (!loc) loc = await amapIpLookup('');
    return sendJson(res, 200, loc || {});
  } catch (e) {
    return sendJson(res, 200, {});
  }
}

// ---------- 静态文件 ----------
async function serveStatic(req, res, pathname) {
  if (!['GET', 'HEAD'].includes(req.method)) {
    res.writeHead(405, { Allow: 'GET, HEAD' }); return res.end();
  }
  if (pathname.includes('\0') || pathname.includes('\\') || pathname.split('/').some(p => p === '..')) {
    res.writeHead(403); return res.end();
  }
  let rel = pathname;
  if (rel === '/' || rel === '') rel = '/index.html';
  // /assets/ 优先从映射目录读取（部署时由网关直接托管；本地兜底由函数进程提供）
  if (rel.startsWith('/assets/')) {
    const fp = path.join(assetsDir, rel.slice('/assets/'.length));
    if (fp.startsWith(assetsDir) && existsSync(fp) && (await stat(fp)).isFile()) {
      const st = await stat(fp);
      res.writeHead(200, { 'Content-Type': MIME[path.extname(fp).toLowerCase()] || 'application/octet-stream', 'Cache-Control': 'no-cache', 'Content-Length': String(st.size), 'X-Content-Type-Options': 'nosniff' });
      if (req.method === 'HEAD') return res.end();
      return createReadStream(fp).pipe(res);
    }
  }
  const tryFiles = [rel];
  if (rel.endsWith('/')) tryFiles.push(rel + 'index.html');
  else { tryFiles.push(rel + '/index.html', rel + '.html'); }
  for (const t of tryFiles) {
    const fp = path.join(htmlDir, t);
    if (!fp.startsWith(htmlDir)) continue;
    try {
      const st = await stat(fp);
      if (!st.isFile()) continue;
      const ext = path.extname(fp).toLowerCase();
      const isHtml = ext === '.html' || ext === '.htm';
      res.writeHead(200, {
        'Content-Type': MIME[ext] || 'application/octet-stream',
        'Cache-Control': isHtml ? 'no-store' : 'no-cache',
        'Content-Length': String(st.size),
        'X-Content-Type-Options': 'nosniff'
      });
      if (req.method === 'HEAD') return res.end();
      return createReadStream(fp).pipe(res);
    } catch (e) { /* try next */ }
  }
  res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
  res.end('not found');
}

const server = http.createServer(async (req, res) => {
  let url;
  try { url = new URL(req.url, 'http://localhost'); } catch (e) { res.writeHead(400); return res.end(); }
  const p = url.pathname;
  try {
    if (p === '/api/site-edit') return proxyKv(req, res, KV.siteEdit);
    if (p === '/api/params') return proxyKv(req, res, KV.params);
    if (p === '/api/guestbook') return proxyKv(req, res, KV.guestbook);
    if (p === '/api/route') return handleRoute(req, res, url);
    if (p === '/api/geocode') return handleGeocode(req, res, url);
    if (p === '/api/suggest') return handleSuggest(req, res, url);
    if (p === '/api/chargers') return handleChargers(req, res, url);
    if (p === '/api/ip-locate') return handleIpLocate(req, res);
    let pathname;
    try { pathname = decodeURIComponent(p); } catch (e) { res.writeHead(400); return res.end(); }
    return serveStatic(req, res, pathname);
  } catch (e) {
    if (!res.headersSent) sendJson(res, 500, { code: 'SERVER_ERROR', message: String((e && e.message) || e) });
    else res.end();
  }
});
server.listen(port, '0.0.0.0', () => console.log(`EVLAB server listening on http://0.0.0.0:${port}, htmlDir=${htmlDir}`));
