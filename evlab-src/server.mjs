// EVLAB 电耗实验室 · Node.js 20 服务端（无外部依赖）
import http from 'node:http';
import { createReadStream, existsSync, statSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PUBLIC_DIR = path.join(__dirname, 'public');
const PORT = +(process.env.PORT || 8000);
const HOST = process.env.HOST || '0.0.0.0';
const AMAP_KEY = process.env.AMAP_KEY || '';
const VERSION = '5.93.0';
const USER_AGENT = 'EVLAB-Server/5.93';

const KV = {
  params: 'https://mantledb.sh/v2/evlab-params-7k3m9x/params',
  siteEdit: 'https://mantledb.sh/v2/evlab-params-7k3m9x/site-edit',
  guestbook: 'https://mantledb.sh/v2/evlab-guestbook-9k4m2x/msgs'
};

const MIME = {
  '.html': 'text/html; charset=utf-8', '.htm': 'text/html; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8', '.mjs': 'application/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8', '.json': 'application/json; charset=utf-8',
  '.glb': 'model/gltf-binary', '.gltf': 'model/gltf+json',
  '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.webp': 'image/webp',
  '.svg': 'image/svg+xml', '.ico': 'image/x-icon', '.wasm': 'application/wasm', '.txt': 'text/plain; charset=utf-8'
};

function sendJson(res, code, obj) {
  const body = JSON.stringify(obj);
  res.writeHead(code, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', 'Content-Length': Buffer.byteLength(body) });
  res.end(body);
}
function sendText(res, code, text, type) {
  res.writeHead(code, { 'Content-Type': type || 'text/plain; charset=utf-8', 'Cache-Control': 'no-store', 'Content-Length': Buffer.byteLength(text) });
  res.end(text);
}
async function fetchJson(url, ms = 8000) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), ms);
  try {
    const r = await fetch(url, { signal: ctrl.signal, headers: { 'User-Agent': USER_AGENT, Accept: 'application/json' } });
    if (!r.ok) throw new Error('HTTP ' + r.status);
    return await r.json();
  } finally { clearTimeout(timer); }
}
function amapUrl(pathname, params) {
  const u = new URL('https://restapi.amap.com' + pathname);
  u.searchParams.set('key', AMAP_KEY);
  for (const k in params) { if (params[k] != null && params[k] !== '') u.searchParams.set(k, String(params[k])); }
  return u.toString();
}
function parseLonLat(loc) {
  const s = String(loc || '').split(','); const lon = +s[0], lat = +s[1];
  if (!isFinite(lon) || !isFinite(lat)) return null; return { lon, lat };
}
function parseCoords(raw) {
  return String(raw || '').split(';').map(s => s.trim()).filter(Boolean).map(s => { const p = s.split(','); return { lon: +p[0], lat: +p[1] }; }).filter(p => isFinite(p.lon) && isFinite(p.lat));
}
async function geocode(q) {
  if (AMAP_KEY) {
    try {
      const j = await fetchJson(amapUrl('/v3/geocode/geo', { address: q }), 6000);
      const g = j && Array.isArray(j.geocodes) && j.geocodes[0]; const ll = g && parseLonLat(g.location);
      if (ll) return { lat: ll.lat, lon: ll.lon, name: g.formatted_address || g.level || q, src: 'amap' };
    } catch (e) { /* fall through */ }
  }
  try {
    const j = await fetchJson('https://photon.komoot.io/api/?limit=1&q=' + encodeURIComponent(q), 5000);
    const f = j && j.features && j.features[0];
    if (f && f.geometry && Array.isArray(f.geometry.coordinates)) {
      const p = f.properties || {}; const nm = [p.name, p.city, p.state].filter(Boolean)[0] || q;
      return { lat: +f.geometry.coordinates[1], lon: +f.geometry.coordinates[0], name: nm, src: 'photon' };
    }
  } catch (e) { /* ignore */ }
  return null;
}
async function suggest(q) {
  if (AMAP_KEY) {
    try {
      const j = await fetchJson(amapUrl('/v3/assistant/inputtips', { keywords: q, datatype: 'all' }), 6000);
      const tips = j && Array.isArray(j.tips) ? j.tips : []; const items = [];
      for (const t of tips) {
        const ll = parseLonLat(t.location); if (!ll || !t.name) continue;
        const sub = [t.district, t.address].filter(x => x && typeof x === 'string').join(' · ');
        items.push({ name: String(t.name), sub: sub || '在线地址', lat: ll.lat, lon: ll.lon, src: 'amap' });
        if (items.length >= 12) break;
      }
      if (items.length) return items;
    } catch (e) { /* fall through */ }
  }
  try {
    const j = await fetchJson('https://photon.komoot.io/api/?limit=8&q=' + encodeURIComponent(q), 5000); const items = [];
    ((j && j.features) || []).forEach(f => {
      const c = f && f.geometry && f.geometry.coordinates; if (!c) return;
      const p = f.properties || {}; const name = p.name || p.street || p.city || q;
      const sub = [p.city, p.state, p.country].filter(Boolean).join(' · ');
      items.push({ name: String(name), sub: sub || '在线地址', lat: +c[1], lon: +c[0], src: 'photon' });
    });
    return items;
  } catch (e) { return []; }
}
function amapStepToOsrm(step) {
  const coords = String(step.polyline || '').split(';').map(s => s.trim()).filter(Boolean).map(s => { const p = s.split(','); return [+p[0], +p[1]]; }).filter(c => isFinite(c[0]) && isFinite(c[1]));
  const tmcs = Array.isArray(step.tmcs) ? step.tmcs.map(t => ({ distance: Math.max(0, +t.distance || 0), status: t.status || '未知' })) : null;
  return { distance: Math.max(0, +step.distance || 0), duration: Math.max(0, +step.duration || 0), name: step.road || '', ref: '', geometry: { type: 'LineString', coordinates: coords }, tmcs };
}
function amapPathToRoute(p) {
  const steps = (p.steps || []).map(amapStepToOsrm); const coords = [];
  steps.forEach(st => { st.geometry.coordinates.forEach(c => { const last = coords[coords.length - 1]; if (!last || last[0] !== c[0] || last[1] !== c[1]) coords.push(c); }); });
  return { geometry: { type: 'LineString', coordinates: coords }, distance: Math.max(0, +p.distance || 0), duration: Math.max(0, +p.duration || 0), trafficLights: Math.max(0, +p.traffic_lights || 0), legs: [{ steps }] };
}
async function amapDriving(coords) {
  const origin = coords[0].lon.toFixed(6) + ',' + coords[0].lat.toFixed(6);
  const dest = coords[coords.length - 1].lon.toFixed(6) + ',' + coords[coords.length - 1].lat.toFixed(6);
  const mid = coords.slice(1, -1).map(c => c.lon.toFixed(6) + ',' + c.lat.toFixed(6));
  const params = { origin, destination: dest, extensions: 'all', strategy: 0 };
  if (mid.length) params.waypoints = mid.join(';');
  const j = await fetchJson(amapUrl('/v3/direction/driving', params), 12000);
  if (!j || String(j.status) !== '1' || !Array.isArray(j.route && j.route.paths) || !j.route.paths.length) throw new Error('amap route empty');
  const path = j.route.paths[0];
  if (!path || !Array.isArray(path.steps) || !path.steps.length) throw new Error('amap path empty');
  return amapPathToRoute(path);
}
async function route(coords) {
  if (!coords || coords.length < 2) return null;
  if (AMAP_KEY) {
    try {
      const routes = []; const maxWaypoints = 16; let i = 0;
      while (i < coords.length - 1) {
        const end = Math.min(coords.length - 1, i + maxWaypoints + 1);
        const part = coords.slice(i, end + 1); const r = await amapDriving(part); routes.push(r); i = end;
      }
      if (routes.length === 1) return routes[0];
      const merged = { geometry: { type: 'LineString', coordinates: [] }, distance: 0, duration: 0, trafficLights: 0, legs: [] };
      routes.forEach(r => {
        r.geometry.coordinates.forEach(c => { const last = merged.geometry.coordinates[merged.geometry.coordinates.length - 1]; if (!last || last[0] !== c[0] || last[1] !== c[1]) merged.geometry.coordinates.push(c); });
        merged.distance += r.distance; merged.duration += r.duration; merged.trafficLights += r.trafficLights; r.legs.forEach(l => merged.legs.push(l));
      });
      return merged;
    } catch (e) { /* fall back to OSRM */ }
  }
  try {
    const coordStr = coords.map(c => c.lon.toFixed(6) + ',' + c.lat.toFixed(6)).join(';');
    const j = await fetchJson('https://router.project-osrm.org/route/v1/driving/' + coordStr + '?overview=full&geometries=geojson&steps=true&annotations=duration,distance', 10000);
    if (j && j.routes && j.routes[0]) return j.routes[0];
  } catch (e) { /* ignore */ }
  return null;
}

// ---------- 充电站搜索（单点 + 沿途批量） ----------
const chargerCache = new Map(); // key -> {t, items}
function chargerCacheGet(key) {
  const c = chargerCache.get(key);
  if (c && Date.now() - c.t < 10 * 60 * 1000) return c.items;
  return null;
}
function chargerCacheSet(key, items) {
  if (chargerCache.size > 800) chargerCache.clear();
  chargerCache.set(key, { t: Date.now(), items: items });
}
function amapPoiToItem(p) {
  const ll = parseLonLat(p && p.location); if (!ll) return null;
  const distM = Math.max(0, +p.distance || 0); const be = p.biz_ext || {};
  const tel = Array.isArray(p.tel) ? (p.tel.length ? p.tel[0] : []) : (p.tel || '');
  return { id: p.id || '', name: p.name || '充电站', lat: ll.lat, lon: ll.lon, address: typeof p.address === 'string' ? p.address : '', dist: +(distM / 1000).toFixed(3), tag: p.type || '', type: p.type || '', tel, rating: be.rating || null, bizExt: { cost: be.cost || [], open_time: be.open_time || '', opentime2: be.opentime2 || '', rating: be.rating || '', operator: p.business_area || '', keytag: p.keytag || '', rectag: p.rectag || '' } };
}
// 高德个人 Key 有明显 QPS 限制（约 5 次/秒，超出返回 10021 CUQPS_HAS_EXCEEDED_THE_LIMIT）；用全局节流 + 重试保证沿途批量搜索不丢站
let amapNextSlot = 0;
async function amapThrottle() {
  const now = Date.now();
  const wait = Math.max(0, amapNextSlot - now);
  amapNextSlot = Math.max(now, amapNextSlot) + 200;
  if (wait > 0) await new Promise(r => setTimeout(r, wait));
}
async function amapAround(lat, lon, radius, page) {
  const rad = Math.max(500, Math.min(50000, Math.round(+radius || 30000)));
  const pg = Math.max(1, Math.min(100, Math.round(+page || 1)));
  const ck = (+lat).toFixed(4) + ',' + (+lon).toFixed(4) + ',' + rad + ',' + pg;
  const cached = chargerCacheGet(ck); if (cached) return cached;
  let j = null;
  for (let attempt = 0; attempt < 4; attempt++) {
    await amapThrottle();
    try {
      j = await fetchJson(amapUrl('/v3/place/around', { location: (+lon).toFixed(6) + ',' + (+lat).toFixed(6), types: '011100', keywords: '充电站', radius: rad, offset: 25, page: pg, extensions: 'all', sortrule: 'distance' }), 9000);
      const st = String(j && j.status), ic = String(j && j.infocode);
      if (st === '1') break;
      if (ic === '10021' || /CUQPS|LIMIT/i.test(String(j && j.info || ''))) { await new Promise(r => setTimeout(r, 350 * (attempt + 1))); j = null; continue; }
      break;
    } catch (e) { j = null; await new Promise(r => setTimeout(r, 300 * (attempt + 1))); }
  }
  if (!j || String(j.status) !== '1') return [];
  const pois = Array.isArray(j.pois) ? j.pois : [];
  const items = pois.map(amapPoiToItem).filter(Boolean);
  chargerCacheSet(ck, items);
  return items;
}
async function chargers(lat, lon, radius, page) {
  if (!AMAP_KEY) return [];
  return amapAround(lat, lon, radius, page);
}
// 沿途批量搜索：前端给出沿路线等距采样点，服务端并发拉取（第一页满 25 个才翻第二页）并按 id 去重
async function chargersAlong(points, radius, pages) {
  if (!AMAP_KEY || !points.length) return [];
  const rad = Math.max(500, Math.min(50000, Math.round(+radius || 30000)));
  const maxPages = Math.max(1, Math.min(3, Math.round(+pages || 1)));
  const map = new Map();
  function addAll(items) {
    items.forEach(it => { const key = it.id || (it.name + '|' + it.lat.toFixed(4) + ',' + it.lon.toFixed(4)); if (!map.has(key)) map.set(key, it); });
  }
  let cursor = 0;
  async function worker() {
    while (cursor < points.length) {
      const pt = points[cursor++];
      const first = await amapAround(pt.lat, pt.lon, rad, 1);
      addAll(first);
      for (let pg = 2; pg <= maxPages && first.length >= 25; pg++) {
        const more = await amapAround(pt.lat, pt.lon, rad, pg);
        addAll(more);
        if (more.length < 25) break;
      }
    }
  }
  const workers = [];
  for (let i = 0; i < Math.min(4, points.length); i++) workers.push(worker());
  await Promise.all(workers);
  return Array.from(map.values());
}

async function ipLocate(req) {
  if (!AMAP_KEY) return null;
  try {
    const j = await fetchJson(amapUrl('/v3/ip', {}), 5000);
    if (!j || !j.rectangle) return null;
    const pts = String(j.rectangle).split(';').map(s => s.split(',').map(Number));
    if (pts.length < 2 || pts.some(p => p.length < 2 || !isFinite(p[0]) || !isFinite(p[1]))) return null;
    const lon = (pts[0][0] + pts[1][0]) / 2, lat = (pts[0][1] + pts[1][1]) / 2;
    return { lat, lon, province: j.province || '', city: j.city || '', src: 'amap-ip' };
  } catch (e) { return null; }
}
async function readBody(req, limit = 1024 * 1024) {
  const chunks = []; let total = 0;
  for await (const chunk of req) { total += chunk.length; if (total > limit) throw new Error('body too large'); chunks.push(chunk); }
  return Buffer.concat(chunks);
}
async function kvProxy(req, res, target) {
  try {
    const method = req.method === 'POST' || req.method === 'PUT' ? req.method : 'GET';
    const headers = { 'User-Agent': USER_AGENT }; let body;
    if (method !== 'GET') { body = await readBody(req); headers['Content-Type'] = req.headers['content-type'] || 'application/json'; }
    const r = await fetch(target, { method, headers, body, cache: 'no-store' });
    const text = await r.text();
    res.writeHead(r.status, { 'Content-Type': r.headers.get('content-type') || 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
    res.end(text);
  } catch (e) { sendJson(res, 502, { ok: false, error: 'proxy failed' }); }
}
function safeJoin(root, urlPath) {
  const decoded = decodeURIComponent(urlPath);
  const p = path.normalize(decoded).replace(/^([/\\])+/, '');
  const full = path.join(root, p);
  if (!full.startsWith(root)) return null; return full;
}
function serveStatic(req, res, pathname) {
  if (req.method !== 'GET' && req.method !== 'HEAD') return false;
  let target = safeJoin(PUBLIC_DIR, pathname); if (!target) return false;
  try {
    if (existsSync(target) && statSync(target).isDirectory()) target = path.join(target, 'index.html');
    if (!existsSync(target) || !statSync(target).isFile()) return false;
    const ext = path.extname(target).toLowerCase(); const stat = statSync(target); const isHtml = ext === '.html' || ext === '.htm';
    res.writeHead(200, { 'Content-Type': MIME[ext] || 'application/octet-stream', 'Content-Length': stat.size, 'Cache-Control': isHtml ? 'no-store' : 'public, max-age=86400' });
    if (req.method === 'HEAD') { res.end(); return true; }
    createReadStream(target).pipe(res); return true;
  } catch (e) { return false; }
}
const server = http.createServer(async (req, res) => {
  try {
    const u = new URL(req.url, 'http://localhost'); const pathname = u.pathname;
    if (pathname === '/api/health') return sendJson(res, 200, { ok: true, v: VERSION, amap: !!AMAP_KEY, t: Date.now() });
    if (pathname === '/api/geocode') { const r = await geocode(u.searchParams.get('q') || ''); return r ? sendJson(res, 200, r) : sendJson(res, 404, { error: 'not found' }); }
    if (pathname === '/api/suggest') { const items = await suggest(u.searchParams.get('q') || ''); return sendJson(res, 200, { items }); }
    if (pathname === '/api/route') { const coords = parseCoords(u.searchParams.get('coords') || ''); const r = await route(coords); if (!r) return sendJson(res, 502, { error: 'route unavailable' }); return sendJson(res, 200, { code: 0, source: '高德路线', trafficTime: new Date().toISOString(), routes: [r] }); }
    if (pathname === '/api/chargers') { const items = await chargers(u.searchParams.get('lat'), u.searchParams.get('lon'), u.searchParams.get('radius'), u.searchParams.get('page')); return sendJson(res, 200, { items }); }
    if (pathname === '/api/chargers/along') {
      const pts = parseCoords(u.searchParams.get('points') || '');
      const items = await chargersAlong(pts, u.searchParams.get('radius'), u.searchParams.get('pages'));
      return sendJson(res, 200, { items, count: items.length });
    }
    if (pathname === '/api/ip-locate') { const r = await ipLocate(req); return r ? sendJson(res, 200, r) : sendJson(res, 502, { error: 'ip locate unavailable' }); }
    if (pathname === '/api/params') return kvProxy(req, res, KV.params);
    if (pathname === '/api/guestbook') return kvProxy(req, res, KV.guestbook);
    if (pathname === '/api/site-edit') return kvProxy(req, res, KV.siteEdit);
    if (serveStatic(req, res, pathname)) return;
    if (pathname === '/' || pathname === '/index.html') {
      const html = await readFile(path.join(PUBLIC_DIR, 'index.html'));
      res.writeHead(200, { 'Content-Type': MIME['.html'], 'Cache-Control': 'no-store', 'Content-Length': html.length }); return res.end(html);
    }
    sendText(res, 404, 'Not Found');
  } catch (e) { try { sendText(res, 500, 'Internal Server Error'); } catch (e2) { /* ignore */ } }
});
server.listen(PORT, HOST, () => { console.log('EVLAB v' + VERSION + ' server listening on http://' + HOST + ':' + PORT + (AMAP_KEY ? ' (amap on)' : ' (amap off)')); });
