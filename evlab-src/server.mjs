import http from 'node:http';
import { readFile, stat } from 'node:fs/promises';
import { statSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.dirname(fileURLToPath(import.meta.url));
const HTML_DIR = path.join(ROOT, 'html');
const ASSETS_DIR = path.join(ROOT, 'assets');
const PORT = Number(process.env.PORT || 8000);
const AMAP_KEY = process.env.AMAP_KEY || '728c69a8783bf202e1175db4ecd1269e';
const MANTLE_PARAMS = 'https://mantledb.sh/v2/evlab-params-7k3m9x/params';
const MANTLE_GUEST = 'https://mantledb.sh/v2/evlab-guestbook-9k4m2x/msgs';
const MANTLE_SITE_EDIT = 'https://mantledb.sh/v2/evlab-params-7k3m9x/site-edit';
const UA = 'EVLAB-FunctionWeb/5.38 (+https://voltlab.traesite.cn)';

const MIME = {
  '.html': 'text/html; charset=utf-8', '.htm': 'text/html; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8', '.mjs': 'application/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8', '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml', '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg',
  '.webp': 'image/webp', '.ico': 'image/x-icon', '.glb': 'model/gltf-binary',
  '.wasm': 'application/wasm', '.woff': 'font/woff', '.woff2': 'font/woff2',
  '.txt': 'text/plain; charset=utf-8', '.map': 'application/json; charset=utf-8'
};

function cors(res) {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'GET,POST,HEAD,OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type');
  res.setHeader('Access-Control-Max-Age', '86400');
}
function json(res, code, data) {
  const body = JSON.stringify(data);
  res.writeHead(code, { 'Content-Type': 'application/json; charset=utf-8', 'Content-Length': Buffer.byteLength(body), 'Cache-Control': 'private, no-store', 'X-Content-Type-Options': 'nosniff' });
  res.end(body);
}
async function bodyOf(req, limit = 4 * 1024 * 1024) {
  const chunks = []; let size = 0;
  for await (const c of req) { size += c.length; if (size > limit) throw new Error('body too large'); chunks.push(c); }
  return Buffer.concat(chunks);
}
async function fetchJson(url, options = {}, ms = 9000) {
  const ctrl = new AbortController(); const t = setTimeout(() => ctrl.abort(), ms);
  try {
    const r = await fetch(url, { ...options, signal: ctrl.signal });
    const text = await r.text();
    let data = null; try { data = JSON.parse(text); } catch {}
    return { ok: r.ok, status: r.status, data, text };
  } finally { clearTimeout(t); }
}
function ll(s) { return String(s || '').trim(); }
function parseLoc(s) { const a = String(s || '').split(','); if (a.length !== 2) return null; const lon = +a[0], lat = +a[1]; return isFinite(lon) && isFinite(lat) ? { lon, lat } : null; }
function hex(r,g,b){return '#'+[r,g,b].map(x=>Math.max(0,Math.min(255,Math.round(x))).toString(16).padStart(2,'0')).join('')}

async function proxyKv(req, res, target) {
  try {
    const method = req.method || 'GET';
    const body = (method === 'POST' || method === 'PUT') ? await bodyOf(req) : null;
    const headers = { Accept: 'application/json', 'User-Agent': UA };
    if (body && body.length) headers['Content-Type'] = req.headers['content-type'] || 'application/json';
    const r = await fetch(target, { method, headers, body: body && body.length ? body : undefined, cache: 'no-store' });
    const text = await r.text();
    res.writeHead(r.status, { 'Content-Type': r.headers.get('content-type') || 'application/json; charset=utf-8', 'Content-Length': Buffer.byteLength(text), 'Cache-Control': 'private, no-store' });
    res.end(method === 'HEAD' ? undefined : text);
  } catch (e) { json(res, 502, { ok: false, error: String(e && e.message || e) }); }
}

async function amapSuggest(q) {
  const u = 'https://restapi.amap.com/v3/assistant/inputtips?key=' + AMAP_KEY + '&keywords=' + encodeURIComponent(q) + '&datatype=all&city=&citylimit=false&output=JSON';
  const r = await fetchJson(u, { headers: { 'User-Agent': UA } }, 7000);
  const tips = r.data && r.data.status === '1' && Array.isArray(r.data.tips) ? r.data.tips : [];
  return tips.map(t => { const p = parseLoc(t.location); if (!p || !ll(t.name)) return null; return { name: ll(t.name), sub: [t.district, t.address].map(ll).filter(Boolean).join(' ') || '高德地址', lat: p.lat, lon: p.lon, src: 'amap' }; }).filter(Boolean);
}
async function photon(q, limit = 8) {
  const r = await fetchJson('https://photon.komoot.io/api/?limit=' + limit + '&q=' + encodeURIComponent(q), { headers: { 'User-Agent': UA } }, 6000);
  const fs = r.data && Array.isArray(r.data.features) ? r.data.features : [];
  return fs.map(f => { const c = f.geometry && f.geometry.coordinates, p = f.properties || {}; if (!c) return null; const name = ll(p.name || p.city || p.street); if (!name) return null; return { name, sub: [p.city || p.district, p.state, p.country].filter(Boolean).join(' · ') || '在线地址', lat: +c[1], lon: +c[0], src: 'photon' }; }).filter(Boolean);
}
async function nominatim(q, limit = 6) {
  const r = await fetchJson('https://nominatim.openstreetmap.org/search?format=json&limit=' + limit + '&countrycodes=cn&accept-language=zh-CN&q=' + encodeURIComponent(q), { headers: { 'User-Agent': UA } }, 6000);
  return (Array.isArray(r.data) ? r.data : []).map(x => { const parts = String(x.display_name || '').split(','); return { name: parts.slice(0, 2).join(' ').trim() || ll(x.name), sub: parts.slice(2, 4).join(' ').trim() || '在线地址', lat: +x.lat, lon: +x.lon, src: 'osm' }; }).filter(x => x.name && isFinite(x.lat));
}
function dedupe(items) { const out = []; for (const it of items) if (it && it.name && isFinite(+it.lat) && !out.some(x => x.name === it.name && Math.abs(x.lat - it.lat) < 1e-4 && Math.abs(x.lon - it.lon) < 1e-4)) out.push(it); return out; }

const BAD_ROAD = /(行驶|进入|右转|左转|直行|掉头|靠右|靠左|前方|路口|匝道|米|千米|公里|分钟|小时)/;
function roadName(st) {
  const out = [];
  const add = x => { x = ll(x).replace(/^(沿|途径|途经|通过|进入|行驶)+/, '').trim(); if (x.length < 2 || x.length > 18 || BAD_ROAD.test(x) || /^\d+(\.\d+)?$/.test(x)) return; if (!out.includes(x)) out.push(x); };
  add(st.road);
  String(st.instruction || '').split(/沿|途径|途经|、|，|,|。|进入|行驶|向[东南西北]{1,2}|右转|左转|直行|掉头|靠右|靠左|通过|到达|匝道|前方|主路|辅路/).forEach(add);
  return out.slice(0, 4).join(' ');
}
function polyline(s) {
  const out = [];
  for (const seg of String(s || '').split(';')) { const p = parseLoc(seg); if (!p) continue; const last = out[out.length - 1]; if (last && Math.abs(last[0] - p.lon) < 1e-7 && Math.abs(last[1] - p.lat) < 1e-7) continue; out.push([p.lon, p.lat]); }
  return out;
}
async function handleRoute(res, u) {
  const coords = String(u.searchParams.get('coords') || '').split(';').map(parseLoc).filter(Boolean);
  if (coords.length < 2) return json(res, 400, { ok: false, error: 'coords required' });
  const fmt = p => p.lon.toFixed(6) + ',' + p.lat.toFixed(6);
  let url = 'https://restapi.amap.com/v3/direction/driving?key=' + AMAP_KEY + '&origin=' + encodeURIComponent(fmt(coords[0])) + '&destination=' + encodeURIComponent(fmt(coords[coords.length - 1])) + '&strategy=0&extensions=base&output=JSON';
  const wps = coords.slice(1, -1).map(fmt).join(';'); if (wps) url += '&waypoints=' + encodeURIComponent(wps);
  try {
    const r = await fetchJson(url, { headers: { 'User-Agent': UA } }, 10000);
    const path0 = r.data && r.data.route && r.data.route.paths && r.data.route.paths[0];
    if (!r.data || r.data.status !== '1' || !path0) return json(res, 502, { ok: false, error: 'amap route failed', info: r.data && r.data.info });
    const geometry = [], steps = []; let distance = 0, duration = 0;
    for (const st of path0.steps || []) {
      const cs = polyline(st.polyline);
      if (cs.length) { const last = geometry[geometry.length - 1]; if (last && Math.abs(last[0] - cs[0][0]) < 1e-7 && Math.abs(last[1] - cs[0][1]) < 1e-7) cs.shift(); geometry.push(...cs); }
      const d = +st.distance || 0, t = +st.duration || 0; distance += d; duration += t;
      const step = { name: roadName(st) || ll(st.road), ref: '', distance: d, duration: t, geometry: { coordinates: cs } };
      if (+st.speed_limit > 0) step.speedLimit = +st.speed_limit;
      steps.push(step);
    }
    if (geometry.length < 2) return json(res, 502, { ok: false, error: 'empty geometry' });
    return json(res, 200, { code: 'Ok', source: 'amap', routes: [{ geometry: { coordinates: geometry }, distance: distance || +path0.distance, duration: duration || +path0.duration, legs: [{ steps }] }] });
  } catch (e) { return json(res, 502, { ok: false, error: String(e.message || e) }); }
}
function chargerPower(name) { return /闪充|超充|超快|极充|480|350|250|240/i.test(name) ? 240 : 120; }
async function handleChargers(res, u) {
  const lat = +u.searchParams.get('lat'), lon = +u.searchParams.get('lon'); let radius = Math.round(+u.searchParams.get('radius') || 3000);
  if (!isFinite(lat) || !isFinite(lon)) return json(res, 400, { ok: false, error: 'lat/lon required' });
  radius = Math.max(500, Math.min(50000, radius));
  const url = 'https://restapi.amap.com/v3/place/around?key=' + AMAP_KEY + '&location=' + encodeURIComponent(lon.toFixed(6) + ',' + lat.toFixed(6)) + '&types=011100&radius=' + radius + '&offset=25&page=1&extensions=base&sort=distance&output=JSON';
  try {
    const r = await fetchJson(url, { headers: { 'User-Agent': UA } }, 9000);
    if (!r.data || r.data.status !== '1') return json(res, 502, { ok: false, error: 'amap chargers failed' });
    const items = (r.data.pois || []).map(p => { const loc = parseLoc(p.location); if (!loc) return null; const rating = p.biz_ext && p.biz_ext.rating ? +p.biz_ext.rating : null; return { id: String(p.id || p.name), name: ll(p.name) || '高德充电站', lat: loc.lat, lon: loc.lon, dist: +p.distance || 0, address: ll(p.address), tel: ll(p.tel), rating: isFinite(rating) ? rating : null, power: chargerPower(p.name) }; }).filter(Boolean);
    return json(res, 200, { ok: true, source: 'amap', items });
  } catch (e) { return json(res, 502, { ok: false, error: String(e.message || e) }); }
}

async function serveFile(res, file, head = false) {
  try {
    const st = await stat(file); if (!st.isFile()) throw new Error('not file');
    const buf = await readFile(file);
    res.writeHead(200, { 'Content-Type': MIME[path.extname(file).toLowerCase()] || 'application/octet-stream', 'Content-Length': buf.length, 'Cache-Control': file.includes('/assets/') ? 'public, max-age=3600' : 'no-store', 'X-Content-Type-Options': 'nosniff' });
    res.end(head ? undefined : buf);
  } catch { res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' }); res.end('not found'); }
}
function resolvePage(pn) {
  const p = decodeURIComponent(pn || '/');
  if (p === '/' || p === '') return path.join(HTML_DIR, 'index.html');
  const clean = p.replace(/^\/+/, '');
  const direct = path.join(HTML_DIR, clean);
  try {
    const st = statSync(direct);
    if (st.isFile()) return direct;
    if (st.isDirectory()) return path.join(direct, 'index.html');
  } catch {}
  return path.join(HTML_DIR, clean.replace(/\/+$/, '') + '.html');
}

const server = http.createServer(async (req, res) => {
  cors(res);
  if (req.method === 'OPTIONS') { res.writeHead(204); return res.end(); }
  let u; try { u = new URL(req.url || '/', 'http://localhost'); } catch { res.writeHead(400); return res.end('bad request'); }
  const pn = u.pathname;
  try {
    if (pn === '/api/params') return await proxyKv(req, res, MANTLE_PARAMS);
    if (pn === '/api/guestbook') return await proxyKv(req, res, MANTLE_GUEST);
    if (pn === '/api/site-edit') return await proxyKv(req, res, MANTLE_SITE_EDIT);
    if (pn === '/api/suggest') { const q = ll(u.searchParams.get('q')); let items = []; try { items = await amapSuggest(q); } catch {} if (!items.length) { try { items = await photon(q); } catch {} if (items.length < 6) { try { items = items.concat(await nominatim(q)); } catch {} } } return json(res, 200, { ok: true, q, items: dedupe(items).slice(0, 12) }); }
    if (pn === '/api/geocode') {
      const q = ll(u.searchParams.get('q')); if (!q) return json(res, 400, { ok: false, error: 'missing q' });
      let top = null; const candidates = [];
      try { const r = await fetchJson('https://restapi.amap.com/v3/geocode/geo?key=' + AMAP_KEY + '&address=' + encodeURIComponent(q) + '&output=JSON', { headers: { 'User-Agent': UA } }, 7000); for (const g of (r.data && r.data.geocodes || []).slice(0, 4)) { const p = parseLoc(g.location); if (!p) continue; const it = { name: ll(g.formatted_address || [g.province, g.city, g.district].filter(Boolean).join('')) || q, sub: [g.province, g.city, g.district].filter(Boolean).join(' · '), lat: p.lat, lon: p.lon, src: 'amap' }; candidates.push(it); top = top || it; } } catch {}
      const [ph, nm] = await Promise.all([photon(q, 5).catch(() => []), nominatim(q, 4).catch(() => [])]); candidates.push(...ph, ...nm);
      const all = dedupe(candidates); top = top || all[0]; if (!top) return json(res, 200, { ok: false, error: 'not found' });
      return json(res, 200, { ok: true, lat: top.lat, lon: top.lon, name: top.name, src: top.src, candidates: all.slice(0, 12) });
    }
    if (pn === '/api/route') return await handleRoute(res, u);
    if (pn === '/api/chargers') return await handleChargers(res, u);
    if (pn.startsWith('/assets/')) { const abs = path.resolve(ASSETS_DIR, decodeURIComponent(pn.replace(/^\/assets\//, ''))); if (!abs.startsWith(ASSETS_DIR + path.sep)) { res.writeHead(403); return res.end('forbidden'); } return await serveFile(res, abs, req.method === 'HEAD'); }
    if (pn === '/favicon.ico') { res.writeHead(204); return res.end(); }
    let file = resolvePage(pn);
    if (pn !== '/' && !path.extname(file)) { try { const st = await stat(file); if (st.isDirectory()) file = path.join(file, 'index.html'); } catch {} }
    return await serveFile(res, file, req.method === 'HEAD');
  } catch (e) { return json(res, 500, { ok: false, error: String(e && e.message || e) }); }
});
server.listen(PORT, '0.0.0.0', () => console.log('EVLAB editor server listening on ' + PORT));
