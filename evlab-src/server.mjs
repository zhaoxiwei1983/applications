// EVLAB 单文件纯电能耗 Web 应用 —— 无第三方依赖的 Node 20 服务端
// 职责：静态资源 + 高德路线/地理/联想/充电站/IP 定位代理 + MantleDB KV 代理
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const PUBLIC_DIR = path.join(__dirname, 'public');
const PORT = +(process.env.PORT || 8000);
const HOST = '0.0.0.0';
const AMAP_KEY = process.env.AMAP_KEY || '';
const MANTLE_PARAMS = 'https://mantledb.sh/v2/evlab-params-7k3m9x/params';
const MANTLE_GUESTBOOK = 'https://mantledb.sh/v2/evlab-guestbook-9k4m2x/msgs';

// ---------- 高德队列：并发 4，命中 QPS 限制时重试 3 次 ----------
let active = 0;
const waiters = [];
function acquire() {
  if (active < 4) { active++; return Promise.resolve(); }
  return new Promise(resolve => waiters.push(resolve));
}
function release() {
  active--;
  const next = waiters.shift();
  if (next) { active++; next(); }
}
const sleep = ms => new Promise(r => setTimeout(r, ms));

async function amapJSON(url, opts = {}) {
  if (!AMAP_KEY) throw new Error('AMAP_KEY missing');
  let lastErr = null;
  for (let attempt = 0; attempt < 3; attempt++) {
    await acquire();
    try {
      const ctrl = new AbortController();
      const timer = setTimeout(() => ctrl.abort(), opts.timeout || 15000);
      const r = await fetch(url, { signal: ctrl.signal, headers: { 'User-Agent': 'EVLAB-Server/5.79' } });
      clearTimeout(timer);
      const j = await r.json();
      // 10021 CUQPS_HAS_EXCEEDED_THE_LIMIT / 10020 等频控错误：退避后重试
      if (j && (j.infocode === '10021' || j.infocode === '10020' || j.infocode === '10004' || j.infocode === '10019')) {
        lastErr = new Error('AMAP_RATE_LIMIT ' + j.infocode);
        await sleep(260 * (attempt + 1) + Math.floor(Math.random() * 160));
        continue;
      }
      return j;
    } catch (e) {
      lastErr = e;
      await sleep(220 * (attempt + 1));
    } finally {
      release();
    }
  }
  throw lastErr || new Error('amap request failed');
}

async function fetchText(url, opts = {}, timeoutMs = 12000) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    const r = await fetch(url, Object.assign({ signal: ctrl.signal }, opts));
    return { status: r.status, text: await r.text(), contentType: r.headers.get('content-type') || '' };
  } finally {
    clearTimeout(timer);
  }
}

function sendJSON(res, code, obj) {
  const body = JSON.stringify(obj);
  res.writeHead(code, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
  res.end(body);
}
function readBody(req) {
  return new Promise((resolve, reject) => {
    let data = '';
    req.on('data', c => { data += c; if (data.length > 4_000_000) { reject(new Error('body too large')); req.destroy(); } });
    req.on('end', () => resolve(data));
    req.on('error', reject);
  });
}

// ---------- 高德驾车路线 → 前端 OSRM 风格结构 ----------
function parsePolyline(str) {
  const out = [];
  String(str || '').split(';').forEach(pair => {
    const parts = pair.split(',');
    const lon = +parts[0], lat = +parts[1];
    if (isFinite(lon) && isFinite(lat)) out.push([lon, lat]);
  });
  return out;
}
function convertDriving(j) {
  const path = j && j.route && j.route.paths && j.route.paths[0];
  if (!path) return null;
  const allCoords = [];
  const steps = (path.steps || []).map(st => {
    const coords = parsePolyline(st.polyline);
    if (coords.length) {
      if (!allCoords.length) allCoords.push(...coords);
      else allCoords.push(...coords.slice(1));
    }
    const tmcs = Array.isArray(st.tmcs) ? st.tmcs.map(t => ({
      lcode: Array.isArray(t.lcode) ? t.lcode.join('|') : (t.lcode || ''),
      distance: +t.distance || 0,
      status: t.status || '未知',
      polyline: t.polyline || ''
    })).filter(t => t.distance > 0) : [];
    return {
      name: typeof st.instruction === 'string' ? st.instruction : '',
      ref: typeof st.road === 'string' ? st.road : (typeof st.toll_road === 'string' ? st.toll_road : ''),
      distance: +st.distance || 0,
      duration: +st.duration || 0,
      geometry: { coordinates: coords },
      tmcs
    };
  });
  return {
    code: 0,
    source: '高德路线',
    trafficTime: new Date().toISOString(),
    routes: [{
      geometry: { coordinates: allCoords },
      distance: +path.distance || steps.reduce((s, x) => s + x.distance, 0),
      duration: +path.duration || steps.reduce((s, x) => s + x.duration, 0),
      trafficLights: +path.traffic_lights || 0,
      legs: [{ steps }]
    }]
  };
}

async function handleRoute(url) {
  const raw = (url.searchParams.get('coords') || '').split(';').map(s => s.split(',').map(Number)).filter(p => p.length === 2 && isFinite(p[0]) && isFinite(p[1]));
  if (raw.length < 2) return { code: 400, body: { code: 1, message: 'coords 需要至少两个 lon,lat 点' } };
  const [o, d] = [raw[0], raw[raw.length - 1]];
  const wps = raw.slice(1, -1).map(p => p[0].toFixed(6) + ',' + p[1].toFixed(6)).join(';');
  const q = 'https://restapi.amap.com/v3/direction/driving?key=' + encodeURIComponent(AMAP_KEY) +
    '&origin=' + o[0].toFixed(6) + ',' + o[1].toFixed(6) +
    '&destination=' + d[0].toFixed(6) + ',' + d[1].toFixed(6) +
    '&extensions=all&strategy=0&ferry=1&show_fields=tmcs' +
    (wps ? '&waypoints=' + encodeURIComponent(wps) : '');
  const j = await amapJSON(q);
  const converted = convertDriving(j);
  if (converted) return { code: 200, body: converted };
  return { code: 502, body: { code: 1, message: '高德路线无结果', amap: j && j.info } };
}

async function handleGeocode(url) {
  const q = (url.searchParams.get('q') || '').trim();
  if (!q) return { code: 400, body: { error: 'q required' } };
  try {
    const u = 'https://restapi.amap.com/v3/geocode/geo?key=' + encodeURIComponent(AMAP_KEY) + '&address=' + encodeURIComponent(q);
    const j = await amapJSON(u);
    const g = j && j.geocodes && j.geocodes[0];
    if (g && g.location) {
      const [lon, lat] = g.location.split(',').map(Number);
      if (isFinite(lat) && isFinite(lon)) return { code: 200, body: { lat, lon, name: g.formatted_address || q, src: 'amap' } };
    }
  } catch (e) { /* 回退 Photon */ }
  const pj = await fetchText('https://photon.komoot.io/api/?limit=1&q=' + encodeURIComponent(q), {}, 6000);
  const p = JSON.parse(pj.text);
  const f = p && p.features && p.features[0];
  if (f) {
    const [lon, lat] = f.geometry.coordinates;
    const pr = f.properties || {};
    const name = [pr.name, pr.street, pr.housenumber].filter(Boolean).join(' ') || q;
    return { code: 200, body: { lat: +lat, lon: +lon, name, src: 'photon' } };
  }
  return { code: 404, body: { error: 'not found' } };
}

async function handleSuggest(url) {
  const q = (url.searchParams.get('q') || '').trim();
  if (!q) return { code: 200, body: { items: [] } };
  try {
    const u = 'https://restapi.amap.com/v5/place/text?key=' + encodeURIComponent(AMAP_KEY) +
      '&keywords=' + encodeURIComponent(q) + '&page_size=10&show_fields=business';
    const j = await amapJSON(u);
    const items = (j.pois || []).map(p => {
      const [lon, lat] = String(p.location || ',').split(',').map(Number);
      const region = [p.pname, p.cityname, p.adname].filter((v, i, a) => v && a.indexOf(v) === i).join('');
      return { name: p.name, sub: region + (p.address ? ' · ' + p.address : ''), lat, lon, src: 'amap' };
    }).filter(x => isFinite(x.lat) && isFinite(x.lon));
    if (items.length) return { code: 200, body: { items } };
  } catch (e) { /* 回退 Photon */ }
  const pj = await fetchText('https://photon.komoot.io/api/?limit=8&q=' + encodeURIComponent(q), {}, 6000);
  const p = JSON.parse(pj.text);
  const items = (p.features || []).map(f => {
    const [lon, lat] = f.geometry.coordinates;
    const pr = f.properties || {};
    return { name: pr.name || pr.street || q, sub: [pr.city || pr.county, pr.state, pr.country].filter(Boolean).join(' · '), lat: +lat, lon: +lon, src: 'photon' };
  });
  return { code: 200, body: { items } };
}

async function handleChargers(url) {
  const lat = +url.searchParams.get('lat'), lon = +url.searchParams.get('lon');
  let radius = +(url.searchParams.get('radius') || 30000);
  if (!isFinite(lat) || !isFinite(lon)) return { code: 400, body: { error: 'lat/lon required' } };
  radius = Math.max(500, Math.min(50000, radius));
  const u = 'https://restapi.amap.com/v3/place/around?key=' + encodeURIComponent(AMAP_KEY) +
    '&location=' + lon.toFixed(6) + ',' + lat.toFixed(6) +
    '&radius=' + radius + '&types=011100&extensions=all&offset=20&page=1&sortrule=distance';
  const j = await amapJSON(u);
  const items = (j.pois || []).map(s => {
    const [slon, slat] = String(s.location || ',').split(',').map(Number);
    const distM = +s.distance || 0;
    const be = s.biz_ext || null;
    return {
      id: s.id, name: s.name, lat: slat, lon: slon, address: s.address || '',
      dist: Math.round(distM / 1000 * 1000) / 1000,
      tag: s.type || '', type: s.type || '', tel: s.tel || '',
      bizExt: be ? { cost: be.cost, opentime2: be.opentime2, rating: be.rating, open_time: be.open_time } : null
    };
  }).filter(x => isFinite(x.lat) && isFinite(x.lon));
  return { code: 200, body: { items } };
}

// 充电站实时电价：解析高德 POI biz_ext.cost（官方电价字段；多数普通 POI 为空数组）
function parseCost(raw) {
  const text = Array.isArray(raw) ? raw.map(x => typeof x === 'string' ? x : JSON.stringify(x)).join(' ') : String(raw || '');
  if (!text.trim()) return null;
  const schedule = [];
  const re = /(\d{1,2}:\d{2})\s*[-–~至]\s*(\d{1,2}:\d{2})[^0-9]{0,24}?(\d+(?:\.\d+)?)\s*元?\s*[\/每]?\s*度/g;
  let m;
  while ((m = re.exec(text))) schedule.push({ start: m[1], end: m[2], price: +m[3], name: m[1] + '–' + m[2] });
  const pm = text.match(/(\d+(?:\.\d+)?)\s*元?\s*[\/每]?\s*度/);
  const price = pm ? +pm[1] : (schedule[0] ? schedule[0].price : null);
  if (price == null && !schedule.length) return null;
  return { price, schedule, text: text.slice(0, 300) };
}
async function handleChargerPrice(url) {
  const id = (url.searchParams.get('id') || '').trim();
  if (!id || !AMAP_KEY) return { code: 200, body: { ok: false, reason: 'no_source' } };
  const u = 'https://restapi.amap.com/v3/place/detail?key=' + encodeURIComponent(AMAP_KEY) + '&id=' + encodeURIComponent(id) + '&extensions=all';
  const j = await amapJSON(u);
  const p = j && j.pois && j.pois[0];
  const parsed = parseCost(p && p.biz_ext && p.biz_ext.cost);
  if (parsed) return { code: 200, body: Object.assign({ ok: true, id, source: '高德 POI 实时电价', at: new Date().toISOString() }, parsed) };
  return { code: 200, body: { ok: false, id, reason: 'price_unavailable' } };
}

async function handleIpLocate() {
  try {
    const j = await amapJSON('https://restapi.amap.com/v3/ip?key=' + encodeURIComponent(AMAP_KEY));
    if (j && j.status === '1' && j.rectangle) {
      const corners = j.rectangle.split(';').map(s => s.split(',').map(Number));
      if (corners.length === 2) {
        const lon = (corners[0][0] + corners[1][0]) / 2, lat = (corners[0][1] + corners[1][1]) / 2;
        return { code: 200, body: { lat, lon, province: j.province, city: j.city, src: 'amap-ip' } };
      }
    }
  } catch (e) { /* fall through */ }
  return { code: 200, body: { lat: 39.9042, lon: 116.4074, src: 'fallback' } };
}

async function proxyKV(target, req, res) {
  try {
    if (req.method === 'GET') {
      const r = await fetchText(target, {}, 9000);
      res.writeHead(r.status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
      return res.end(r.text);
    }
    if (req.method === 'POST') {
      const body = await readBody(req);
      const r = await fetchText(target, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body }, 9000);
      res.writeHead(r.status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
      return res.end(r.text);
    }
    sendJSON(res, 405, { error: 'method not allowed' });
  } catch (e) {
    sendJSON(res, 502, { error: 'kv proxy failed', message: String(e && e.message || e) });
  }
}

// ---------- 静态文件 ----------
const MIME = {
  '.html': 'text/html; charset=utf-8', '.htm': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8', '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8', '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml', '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg',
  '.gif': 'image/gif', '.webp': 'image/webp', '.ico': 'image/x-icon',
  '.glb': 'model/gltf-binary', '.gltf': 'model/gltf+json', '.wasm': 'application/wasm',
  '.woff': 'font/woff', '.woff2': 'font/woff2', '.ttf': 'font/ttf', '.map': 'application/json; charset=utf-8',
  '.txt': 'text/plain; charset=utf-8', '.webmanifest': 'application/manifest+json'
};
function serveStatic(req, res, pathname) {
  let rel = decodeURIComponent(pathname);
  if (rel === '/') rel = '/index.html';
  // 目录形式 /v5.78/ → /v5.78/index.html
  let filePath = path.normalize(path.join(PUBLIC_DIR, rel));
  if (!filePath.startsWith(PUBLIC_DIR + path.sep) && filePath !== path.join(PUBLIC_DIR, 'index.html')) {
    res.writeHead(403); return res.end('Forbidden');
  }
  if (fs.existsSync(filePath) && fs.statSync(filePath).isDirectory()) filePath = path.join(filePath, 'index.html');
  fs.stat(filePath, (err, st) => {
    if (err || !st.isFile()) {
      // SPA/未知路径回退首页（仅对非 /api、非带扩展名请求）
      if (!path.extname(rel)) {
        const idx = path.join(PUBLIC_DIR, 'index.html');
        res.writeHead(200, { 'Content-Type': MIME['.html'], 'Cache-Control': 'no-store' });
        return fs.createReadStream(idx).pipe(res);
      }
      res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
      return res.end('Not Found');
    }
    const ext = path.extname(filePath).toLowerCase();
    const isHtml = ext === '.html' || ext === '.htm';
    res.writeHead(200, {
      'Content-Type': MIME[ext] || 'application/octet-stream',
      'Cache-Control': isHtml ? 'no-store' : (ext === '.glb' || ext === '.wasm' ? 'public, max-age=86400' : 'public, max-age=300')
    });
    fs.createReadStream(filePath).pipe(res);
  });
}

const server = http.createServer(async (req, res) => {
  try {
    const u = new URL(req.url, 'http://localhost');
    const p = u.pathname;
    if (p === '/api/health') return sendJSON(res, 200, { ok: true, v: '5.79.0', amap: !!AMAP_KEY, t: Date.now() });
    if (p === '/api/route' && req.method === 'GET') { const r = await handleRoute(u); return sendJSON(res, r.code, r.body); }
    if (p === '/api/geocode' && req.method === 'GET') { const r = await handleGeocode(u); return sendJSON(res, r.code, r.body); }
    if (p === '/api/suggest' && req.method === 'GET') { const r = await handleSuggest(u); return sendJSON(res, r.code, r.body); }
    if (p === '/api/chargers' && req.method === 'GET') { const r = await handleChargers(u); return sendJSON(res, r.code, r.body); }
    if (p === '/api/charger-price' && req.method === 'GET') { const r = await handleChargerPrice(u); return sendJSON(res, r.code, r.body); }
    if (p === '/api/ip-locate' && req.method === 'GET') { const r = await handleIpLocate(); return sendJSON(res, r.code, r.body); }
    if (p === '/api/params') return proxyKV(MANTLE_PARAMS, req, res);
    if (p === '/api/guestbook') return proxyKV(MANTLE_GUESTBOOK, req, res);
    if (p.startsWith('/api/')) return sendJSON(res, 404, { error: 'unknown api' });
    return serveStatic(req, res, p);
  } catch (e) {
    return sendJSON(res, 500, { error: 'server error', message: String(e && e.message || e) });
  }
});

server.listen(PORT, HOST, () => {
  console.log('EVLAB server v5.79 listening on http://' + HOST + ':' + PORT + ' (AMAP_KEY ' + (AMAP_KEY ? 'configured' : 'MISSING') + ')');
});
