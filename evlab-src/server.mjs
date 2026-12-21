import http from 'node:http';
import { readFile, readdir, stat } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.dirname(fileURLToPath(import.meta.url));
const HTML_DIR = path.join(ROOT, 'html');
const ASSETS_DIR = path.join(ROOT, 'assets');
const PORT = Number(process.env.PORT || 8000);
const AMAP_KEY = process.env.AMAP_KEY || '728c69a8783bf202e1175db4ecd1269e';
const MANTLE_PARAMS = 'https://mantledb.sh/v2/evlab-params-7k3m9x/params';
const MANTLE_GUEST = 'https://mantledb.sh/v2/evlab-guestbook-9k4m2x/msgs';
const GEO_UA = 'EVLAB-FunctionWeb/5.34 (+https://voltlab.traesite.cn)';

const MIME = {
  '.html': 'text/html; charset=utf-8', '.htm': 'text/html; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8', '.mjs': 'application/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8', '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml', '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg',
  '.webp': 'image/webp', '.ico': 'image/x-icon', '.glb': 'model/gltf-binary',
  '.wasm': 'application/wasm', '.woff': 'font/woff', '.woff2': 'font/woff2',
  '.txt': 'text/plain; charset=utf-8', '.xml': 'application/xml; charset=utf-8'
};
const mimeOf = p => MIME[path.extname(p).toLowerCase()] || 'application/octet-stream';

// 启动时把 html/ 下的页面全部载入内存（与线上 FunctionWeb 行为一致：更新 html 后需重启服务）
const pages = new Map();
async function loadPages(dir, prefix = '') {
  let entries = [];
  try { entries = await readdir(dir, { withFileTypes: true }); } catch { return; }
  for (const ent of entries) {
    const abs = path.join(dir, ent.name);
    const rel = prefix ? prefix + '/' + ent.name : ent.name;
    if (ent.isDirectory()) await loadPages(abs, rel);
    else if (ent.isFile()) {
      try { pages.set(rel, await readFile(abs)); } catch { /* ignore */ }
    }
  }
}
await loadPages(HTML_DIR);

function cors(res) {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'GET,POST,HEAD,OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type');
  res.setHeader('Access-Control-Max-Age', '86400');
}
function sendJson(res, code, obj) {
  const body = JSON.stringify(obj);
  res.writeHead(code, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': Buffer.byteLength(body),
    'Cache-Control': 'private, no-store',
    'X-Content-Type-Options': 'nosniff'
  });
  res.end(body);
}
function sendText(res, code, text, type = 'text/plain; charset=utf-8') {
  res.writeHead(code, {
    'Content-Type': type,
    'Content-Length': Buffer.byteLength(text),
    'Cache-Control': 'private, no-store',
    'X-Content-Type-Options': 'nosniff'
  });
  res.end(text);
}
async function readBody(req, limit = 2 * 1024 * 1024) {
  const chunks = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > limit) throw new Error('body too large');
    chunks.push(chunk);
  }
  return Buffer.concat(chunks);
}
async function fetchWithTimeout(url, opts = {}, ms = 9000) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), ms);
  try {
    return await fetch(url, Object.assign({ signal: ctrl.signal }, opts));
  } finally {
    clearTimeout(timer);
  }
}
async function fetchJson(url, opts = {}, ms = 9000) {
  const r = await fetchWithTimeout(url, opts, ms);
  const text = await r.text();
  let j = null;
  try { j = JSON.parse(text); } catch { /* non-json */ }
  return { ok: r.ok, status: r.status, json: j, text };
}

// ---------- 通用 KV 代理（参数后台 / 留言板） ----------
async function proxyKv(req, res, target) {
  const method = req.method || 'GET';
  try {
    let body;
    if (method === 'POST' || method === 'PUT') body = await readBody(req);
    const headers = { 'Accept': 'application/json', 'User-Agent': GEO_UA };
    if (body && body.length) headers['Content-Type'] = req.headers['content-type'] || 'application/json';
    const r = await fetchWithTimeout(target, { method, headers, body: body && body.length ? body : undefined, cache: 'no-store' }, 9000);
    const text = await r.text();
    const type = r.headers.get('content-type') || 'application/json; charset=utf-8';
    res.writeHead(r.status, {
      'Content-Type': type,
      'Content-Length': Buffer.byteLength(text),
      'Cache-Control': 'private, no-store',
      'X-Content-Type-Options': 'nosniff'
    });
    res.end(method === 'HEAD' ? undefined : text);
  } catch (e) {
    sendJson(res, 502, { ok: false, error: 'kv proxy failed: ' + (e && e.message || e) });
  }
}

// ---------- 地理编码 / 输入提示 ----------
function round6(v) { return Math.round(v * 1e6) / 1e6; }
function parseLonLat(s) {
  const m = String(s || '').split(',');
  if (m.length !== 2) return null;
  const lon = +m[0], lat = +m[1];
  return isFinite(lon) && isFinite(lat) ? { lon, lat } : null;
}
async function amapInputtips(q) {
  const u = 'https://restapi.amap.com/v3/assistant/inputtips?key=' + encodeURIComponent(AMAP_KEY) +
    '&keywords=' + encodeURIComponent(q) + '&datatype=all&city=&citylimit=false&output=JSON';
  const r = await fetchJson(u, { headers: { 'User-Agent': GEO_UA } }, 7000);
  const j = r.json;
  if (!j || j.status !== '1' || !Array.isArray(j.tips)) return [];
  const out = [];
  for (const tip of j.tips) {
    const loc = parseLonLat(tip.location);
    if (!loc) continue;
    const name = String(tip.name || '').trim();
    if (!name) continue;
    const sub = [tip.district, tip.address].map(x => String(x || '').trim()).filter(Boolean).join(' ');
    out.push({ name, sub: sub || '高德地址', lat: loc.lat, lon: loc.lon, src: 'amap' });
  }
  return out;
}
async function photonSearch(q, limit = 8) {
  const r = await fetchJson('https://photon.komoot.io/api/?limit=' + limit + '&q=' + encodeURIComponent(q), { headers: { 'User-Agent': GEO_UA } }, 6000);
  const feats = r.json && Array.isArray(r.json.features) ? r.json.features : [];
  const out = [];
  for (const f of feats) {
    const c = f.geometry && f.geometry.coordinates;
    if (!Array.isArray(c) || c.length < 2) continue;
    const pr = f.properties || {};
    const name = String(pr.name || pr.city || pr.street || '').trim();
    if (!name) continue;
    const sub = [pr.city || pr.district, pr.state, pr.country].filter(Boolean).join(' · ');
    out.push({ name, sub: sub || '在线地址', lat: +c[1], lon: +c[0], src: 'photon' });
  }
  return out;
}
async function nominatimSearch(q, limit = 6) {
  const r = await fetchJson('https://nominatim.openstreetmap.org/search?format=json&limit=' + limit + '&countrycodes=cn&accept-language=zh-CN&q=' + encodeURIComponent(q), { headers: { 'User-Agent': GEO_UA } }, 6000);
  const arr = Array.isArray(r.json) ? r.json : [];
  return arr.map(x => {
    const parts = String(x.display_name || '').split(',');
    return { name: parts.slice(0, 2).join(' ').trim() || String(x.name || ''), sub: parts.slice(2, 4).join(' ').trim() || '在线地址', lat: +x.lat, lon: +x.lon, src: 'osm' };
  }).filter(x => x.name && isFinite(x.lat) && isFinite(x.lon));
}
function dedupeItems(items) {
  const out = [];
  for (const it of items) {
    if (!it || !it.name || !isFinite(+it.lat) || !isFinite(+it.lon)) continue;
    if (out.some(x => x.name === it.name && Math.abs(x.lat - it.lat) < 1e-4 && Math.abs(x.lon - it.lon) < 1e-4)) continue;
    out.push(it);
  }
  return out;
}
async function handleSuggest(req, res, u) {
  const q = String(u.searchParams.get('q') || '').trim();
  if (q.length < 1) return sendJson(res, 200, { ok: true, q, items: [] });
  let items = [];
  try { items = await amapInputtips(q); } catch { /* fallback */ }
  if (!items.length) {
    try { items = await photonSearch(q, 8); } catch { /* ignore */ }
    if (items.length < 6) {
      try { items = items.concat(await nominatimSearch(q, 6)); } catch { /* ignore */ }
    }
  }
  return sendJson(res, 200, { ok: true, q, items: dedupeItems(items).slice(0, 12) });
}
async function handleGeocode(req, res, u) {
  const q = String(u.searchParams.get('q') || '').trim();
  if (!q) return sendJson(res, 400, { ok: false, error: 'missing q' });
  const candidates = [];
  let top = null;
  try {
    const url = 'https://restapi.amap.com/v3/geocode/geo?key=' + encodeURIComponent(AMAP_KEY) + '&address=' + encodeURIComponent(q) + '&output=JSON';
    const r = await fetchJson(url, { headers: { 'User-Agent': GEO_UA } }, 7000);
    const j = r.json;
    if (j && j.status === '1' && Array.isArray(j.geocodes)) {
      for (const g of j.geocodes.slice(0, 4)) {
        const loc = parseLonLat(g.location);
        if (!loc) continue;
        const name = String(g.formatted_address || [g.province, g.city, g.district].filter(Boolean).join('') || q);
        const sub = [g.province, g.city, g.district].filter(Boolean).join(' · ');
        const item = { name, sub: sub || '高德地理编码', lat: loc.lat, lon: loc.lon, src: 'amap' };
        candidates.push(item);
        if (!top) top = item;
      }
    }
  } catch { /* fallback */ }
  // 并行补充 Photon / Nominatim 候选（与旧代理一致，便于前端多候选展示）
  const [ph, nm] = await Promise.all([
    photonSearch(q, 5).catch(() => []),
    nominatimSearch(q, 4).catch(() => [])
  ]);
  candidates.push(...ph, ...nm);
  const uniq = dedupeItems(candidates);
  if (!top) top = uniq[0] || null;
  if (!top) return sendJson(res, 200, { ok: false, error: 'not found' });
  return sendJson(res, 200, { ok: true, lat: top.lat, lon: top.lon, name: top.name, src: top.src || 'proxy', candidates: uniq.slice(0, 12) });
}

// ---------- 路线（高德 v3 驾车，归一化为 OSRM 形状） ----------
const ROAD_BAD = /^(行驶|进入|右转|左转|直行|掉头|靠右|靠左|向右前方|向左前方|向右|向左|向前|主路|辅路|匝道|通过|到达|路口|前方|米|千米|公里|分钟|小时|东|西|南|北|东北|西北|东南|西南|中|内|外|环|桥|路|街|道)$/;
const ROAD_NOISE = /(行驶|进入|右转|左转|直行|掉头|靠右|靠左|前方|路口|匝道|米|千米|公里|分钟|小时)/;
function amapRoadName(step) {
  const inst = String(step.instruction || '').trim();
  const road = String(step.road || '').trim();
  const tokens = [];
  const add = raw => {
    let s = String(raw || '').trim();
    if (!s) return;
    s = s.replace(/^(沿|途径|途经|通过|进入|行驶)+/, '').replace(/(向|往|朝)?[东西南北]{1,2}(向)?$/, '').trim();
    if (!s || s.length < 2 || s.length > 18) return;
    if (ROAD_BAD.test(s) || ROAD_NOISE.test(s)) return;
    if (/^\d+(\.\d+)?/.test(s) && !/[A-Za-z\u4e00-\u9fa5]/.test(s)) return;
    if (!tokens.includes(s)) tokens.push(s);
  };
  add(road);
  const chunks = inst.split(/沿|途径|途经|、|，|,|。|进入|行驶|向[东西南北]{1,2}|右转|左转|直行|掉头|靠右|靠左|通过|到达|匝道|前方|主路|辅路/);
  chunks.forEach(add);
  return tokens.slice(0, 4).join(' ');
}
function parsePolyline(poly) {
  const out = [];
  for (const seg of String(poly || '').split(';')) {
    const loc = parseLonLat(seg);
    if (!loc) continue;
    const last = out[out.length - 1];
    if (last && Math.abs(last[0] - loc.lon) < 1e-7 && Math.abs(last[1] - loc.lat) < 1e-7) continue;
    out.push([loc.lon, loc.lat]);
  }
  return out;
}
async function handleRoute(req, res, u) {
  const raw = String(u.searchParams.get('coords') || '').trim();
  const coords = raw.split(';').map(parseLonLat).filter(Boolean);
  if (coords.length < 2) return sendJson(res, 400, { ok: false, error: 'coords required' });
  const fmt = p => p.lon.toFixed(6) + ',' + p.lat.toFixed(6);
  const origin = fmt(coords[0]), destination = fmt(coords[coords.length - 1]);
  const wps = coords.slice(1, -1).map(fmt).join(';');
  let url = 'https://restapi.amap.com/v3/direction/driving?key=' + encodeURIComponent(AMAP_KEY) +
    '&origin=' + encodeURIComponent(origin) + '&destination=' + encodeURIComponent(destination) +
    '&strategy=0&extensions=base&output=JSON';
  if (wps) url += '&waypoints=' + encodeURIComponent(wps);
  try {
    const r = await fetchJson(url, { headers: { 'User-Agent': GEO_UA } }, 10000);
    const j = r.json;
    if (!j || j.status !== '1' || !j.route || !Array.isArray(j.route.paths) || !j.route.paths[0]) {
      return sendJson(res, 502, { ok: false, error: 'amap route failed', info: j && j.info });
    }
    const p = j.route.paths[0];
    const geometry = [], steps = [];
    let dist = 0, dur = 0;
    for (const st of (p.steps || [])) {
      const cs = parsePolyline(st.polyline);
      if (cs.length) {
        if (geometry.length) {
          const last = geometry[geometry.length - 1];
          if (Math.abs(last[0] - cs[0][0]) < 1e-7 && Math.abs(last[1] - cs[0][1]) < 1e-7) cs.shift();
        }
        geometry.push(...cs);
      }
      const sd = +(st.distance || 0), su = +(st.duration || 0);
      dist += sd; dur += su;
      const step = {
        name: amapRoadName(st) || String(st.road || '').trim(),
        ref: '',
        distance: sd,
        duration: su,
        geometry: { coordinates: cs }
      };
      const rawLimit = +(st.speed_limit || st.speedLimit || st.maxspeed || 0) || 0;
      if (rawLimit > 0) step.speedLimit = rawLimit;
      steps.push(step);
    }
    if (geometry.length < 2) return sendJson(res, 502, { ok: false, error: 'empty route geometry' });
    if (!dist && p.distance) dist = +p.distance;
    if (!dur && p.duration) dur = +p.duration;
    return sendJson(res, 200, {
      code: 'Ok', source: 'amap',
      routes: [{
        geometry: { coordinates: geometry },
        distance: dist, duration: dur,
        legs: [{ steps }]
      }]
    });
  } catch (e) {
    return sendJson(res, 502, { ok: false, error: 'amap route error: ' + (e && e.message || e) });
  }
}

// ---------- 附近充电站 ----------
function powerFromName(name) {
  const s = String(name || '');
  if (/闪充|超充|超快|极充|480\s*kW|350\s*kW|250\s*kW|240\s*kW/i.test(s)) return 240;
  if (/快充|直流|120\s*kW/i.test(s)) return 120;
  return 120;
}
async function handleChargers(req, res, u) {
  const lat = +u.searchParams.get('lat'), lon = +u.searchParams.get('lon');
  let radius = Math.round(+u.searchParams.get('radius') || 3000);
  if (!isFinite(lat) || !isFinite(lon)) return sendJson(res, 400, { ok: false, error: 'lat/lon required' });
  radius = Math.max(500, Math.min(50000, radius));
  const url = 'https://restapi.amap.com/v3/place/around?key=' + encodeURIComponent(AMAP_KEY) +
    '&location=' + encodeURIComponent(lon.toFixed(6) + ',' + lat.toFixed(6)) +
    '&types=011100&radius=' + radius + '&offset=25&page=1&extensions=base&sort=distance&output=JSON';
  try {
    const r = await fetchJson(url, { headers: { 'User-Agent': GEO_UA } }, 9000);
    const j = r.json;
    if (!j || j.status !== '1') return sendJson(res, 502, { ok: false, error: 'amap chargers failed', info: j && j.info });
    const items = [];
    for (const p of (j.pois || [])) {
      const loc = parseLonLat(p.location);
      if (!loc) continue;
      const rating = p.biz_ext && p.biz_ext.rating != null && p.biz_ext.rating !== '' ? +p.biz_ext.rating : null;
      items.push({
        id: String(p.id || p.name || ''), name: String(p.name || '高德充电站'),
        lat: loc.lat, lon: loc.lon, dist: +p.distance || 0,
        address: String(p.address || ''), tel: String(p.tel || ''),
        rating: isFinite(rating) ? rating : null, power: powerFromName(p.name)
      });
    }
    return sendJson(res, 200, { ok: true, source: 'amap', items });
  } catch (e) {
    return sendJson(res, 502, { ok: false, error: 'amap chargers error: ' + (e && e.message || e) });
  }
}

// ---------- 静态页面 ----------
function resolvePage(pathname) {
  let p = decodeURIComponent(pathname || '/');
  if (p === '/' || p === '') return pages.get('index.html') || pages.get('root.html') || null;
  p = p.replace(/^\/+/, '');
  if (pages.has(p)) return pages.get(p);
  if (p.endsWith('/')) {
    const q = p + 'index.html';
    if (pages.has(q)) return pages.get(q);
  } else {
    if (pages.has(p + '.html')) return pages.get(p + '.html');
    if (pages.has(p + '/index.html')) return pages.get(p + '/index.html');
  }
  return null;
}
async function serveAsset(req, res, pathname) {
  try {
    const rel = decodeURIComponent(pathname.replace(/^\/assets\//, ''));
    const abs = path.resolve(ASSETS_DIR, rel);
    if (!abs.startsWith(ASSETS_DIR + path.sep) && abs !== ASSETS_DIR) return sendText(res, 403, 'forbidden');
    const st = await stat(abs);
    if (!st.isFile()) return sendText(res, 404, 'not found');
    const buf = await readFile(abs);
    res.writeHead(200, {
      'Content-Type': mimeOf(abs),
      'Content-Length': buf.length,
      'Cache-Control': 'public, max-age=3600',
      'X-Content-Type-Options': 'nosniff'
    });
    res.end(req.method === 'HEAD' ? undefined : buf);
  } catch {
    sendText(res, 404, 'not found');
  }
}

const server = http.createServer(async (req, res) => {
  cors(res);
  if (req.method === 'OPTIONS') { res.writeHead(204); res.end(); return; }
  let u;
  try { u = new URL(req.url || '/', 'http://localhost'); } catch { sendText(res, 400, 'bad request'); return; }
  const pn = u.pathname;
  try {
    if (pn === '/api/params') return await proxyKv(req, res, MANTLE_PARAMS);
    if (pn === '/api/guestbook') return await proxyKv(req, res, MANTLE_GUEST);
    if (pn === '/api/suggest') return await handleSuggest(req, res, u);
    if (pn === '/api/geocode') return await handleGeocode(req, res, u);
    if (pn === '/api/route') return await handleRoute(req, res, u);
    if (pn === '/api/chargers') return await handleChargers(req, res, u);
    if (pn.startsWith('/assets/')) return await serveAsset(req, res, pn);
    if (pn === '/favicon.ico') { res.writeHead(204); res.end(); return; }
    const buf = resolvePage(pn);
    if (!buf) return sendText(res, 404, 'not found');
    const type = mimeOf(pn.endsWith('/') ? pn + 'index.html' : pn);
    res.writeHead(200, {
      'Content-Type': type,
      'Content-Length': buf.length,
      'Cache-Control': 'no-store',
      'X-Content-Type-Options': 'nosniff'
    });
    res.end(req.method === 'HEAD' ? undefined : buf);
  } catch (e) {
    sendJson(res, 500, { ok: false, error: String(e && e.message || e) });
  }
});
server.listen(PORT, '0.0.0.0', () => {
  console.log('EVLAB function server listening on ' + PORT + ' · pages=' + pages.size);
});
