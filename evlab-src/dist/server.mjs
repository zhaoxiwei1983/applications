import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PUBLIC_DIR = path.join(__dirname, 'public');
const ASSETS_DIR = fs.existsSync(path.join(__dirname, 'assets')) ? path.join(__dirname, 'assets') : path.join(__dirname, '..', 'assets');
const AMAP_KEY = process.env.AMAP_KEY || '';
const PORT = Number(process.env.PORT || 8000);
const HOST = '0.0.0.0';

const PARAMS_KV = 'https://mantledb.sh/v2/evlab-params-7k3m9x/params';
const GUESTBOOK_KV = 'https://mantledb.sh/v2/evlab-guestbook-9k4m2x/msgs';

// ---------- tiny TTL cache ----------
const cache = new Map();
function cacheGet(key) {
  const hit = cache.get(key);
  if (!hit) return null;
  if (hit.exp && hit.exp < Date.now()) { cache.delete(key); return null; }
  return hit.val;
}
function cacheSet(key, val, ttlMs) {
  if (cache.size > 600) {
    const now = Date.now();
    for (const [k, v] of cache) if (v.exp && v.exp < now) cache.delete(k);
    if (cache.size > 900) cache.clear();
  }
  cache.set(key, { val, exp: ttlMs ? Date.now() + ttlMs : 0 });
}
const inflight = new Map();
async function cached(key, ttlMs, fn) {
  const hit = cacheGet(key);
  if (hit) return hit;
  if (inflight.has(key)) return inflight.get(key);
  const p = (async () => {
    const val = await fn();
    if (val != null) cacheSet(key, val, ttlMs);
    return val;
  })().finally(() => inflight.delete(key));
  inflight.set(key, p);
  return p;
}

// ---------- AMap request queue (protect QPS, keep concurrency sane) ----------
const AMAP_CONCURRENCY = 4;
let amapActive = 0;
const amapQueue = [];
function amapSlot(fn) {
  return new Promise((resolve, reject) => {
    const run = async () => {
      amapActive++;
      try { resolve(await fn()); }
      catch (e) { reject(e); }
      finally {
        amapActive--;
        const next = amapQueue.shift();
        if (next) next();
      }
    };
    if (amapActive < AMAP_CONCURRENCY) run(); else amapQueue.push(run);
  });
}
const sleep = ms => new Promise(r => setTimeout(r, ms));
function amapUrl(base, params) {
  const u = new URL(base);
  for (const [k, v] of Object.entries(params)) {
    if (v == null || v === '') continue;
    u.searchParams.set(k, String(v));
  }
  u.searchParams.set('key', AMAP_KEY);
  return u.toString();
}
async function amapGet(base, params, timeoutMs = 9000) {
  if (!AMAP_KEY) throw new Error('AMAP_KEY missing');
  return amapSlot(async () => {
    let lastErr = null;
    for (let attempt = 0; attempt < 3; attempt++) {
      const ctrl = new AbortController();
      const timer = setTimeout(() => ctrl.abort(), timeoutMs);
      try {
        const r = await fetch(amapUrl(base, params), { signal: ctrl.signal, headers: { 'user-agent': 'evlab/1.0' } });
        const j = await r.json();
        const info = String(j.info || '');
        const qps = /QPS|LIMIT|TOO_MANY|OVER_QUERY/i.test(info) || ['10003', '10004', '10019', '10021', '10014', '10015'].includes(String(j.infocode || ''));
        if (j.status === '1' || j.status === 1) return j;
        if (qps && attempt < 2) { await sleep(280 * (attempt + 1)); continue; }
        lastErr = new Error('amap ' + (j.infocode || '') + ' ' + info);
        break;
      } catch (e) {
        lastErr = e;
        if (attempt < 2) { await sleep(220 * (attempt + 1)); continue; }
      } finally {
        clearTimeout(timer);
      }
    }
    throw lastErr || new Error('amap failed');
  });
}

// ---------- helpers ----------
function sendJson(res, status, obj) {
  const body = JSON.stringify(obj);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Access-Control-Allow-Origin': '*',
    'Access-Control-Allow-Methods': 'GET,POST,OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type',
    'Cache-Control': 'private, no-store'
  });
  res.end(body);
}
function parseCoords(raw) {
  const list = String(raw || '').split(';').map(s => s.trim()).filter(Boolean).map(s => {
    const [lon, lat] = s.split(',').map(Number);
    return { lon, lat };
  });
  if (list.length < 2 || list.some(p => !isFinite(p.lon) || !isFinite(p.lat))) return null;
  return list;
}
function parsePolyline(str) {
  return String(str || '').split(';').map(seg => {
    const [lon, lat] = seg.split(',').map(Number);
    return isFinite(lon) && isFinite(lat) ? [lon, lat] : null;
  }).filter(Boolean);
}
function round(v, d) { const k = Math.pow(10, d); return Math.round(v * k) / k; }

// ---------- API handlers ----------
async function handleRoute(url, res) {
  const coords = parseCoords(url.searchParams.get('coords'));
  if (!coords) return sendJson(res, 400, { error: 'coords required' });
  const key = 'route:' + coords.map(p => p.lon.toFixed(6) + ',' + p.lat.toFixed(6)).join(';');
  try {
    const out = await cached(key, 180000, async () => {
      const origin = coords[0].lon.toFixed(6) + ',' + coords[0].lat.toFixed(6);
      const dest = coords[coords.length - 1].lon.toFixed(6) + ',' + coords[coords.length - 1].lat.toFixed(6);
      const waypoints = coords.length > 2 ? coords.slice(1, -1).map(p => p.lon.toFixed(6) + ',' + p.lat.toFixed(6)).join(';') : '';
      const j = await amapGet('https://restapi.amap.com/v3/direction/driving', {
        origin, destination: dest, waypoints, extensions: 'all', strategy: '0'
      }, 10000);
      const p = j.route && j.route.paths && j.route.paths[0];
      if (!p) throw new Error('amap route empty');
      const steps = (p.steps || []).map(st => ({
        name: st.instruction || '',
        ref: st.road || '',
        distance: +st.distance || 0,
        duration: +st.duration || 0,
        geometry: { type: 'LineString', coordinates: parsePolyline(st.polyline) },
        tmcs: (st.tmcs || []).map(t => ({
          lcode: Array.isArray(t.lcode) ? t.lcode : [],
          distance: +t.distance || 0,
          status: t.status || '',
          polyline: t.polyline || ''
        }))
      }));
      const all = [];
      steps.forEach(st => st.geometry.coordinates.forEach(c => all.push(c)));
      return {
        code: 0,
        source: '高德路线',
        trafficTime: new Date().toISOString(),
        routes: [{
          geometry: { type: 'LineString', coordinates: all },
          distance: +p.distance || 0,
          duration: +p.duration || 0,
          trafficLights: +(p.traffic_lights || 0),
          legs: [{ steps }]
        }]
      };
    });
    sendJson(res, 200, out);
  } catch (e) {
    sendJson(res, 502, { error: String(e && e.message || e) });
  }
}

async function geocodeAmap(q) {
  const j = await amapGet('https://restapi.amap.com/v3/geocode/geo', { address: q });
  const g = j.geocodes && j.geocodes[0];
  if (!g || !g.location) return null;
  const [lon, lat] = String(g.location).split(',').map(Number);
  if (!isFinite(lat) || !isFinite(lon)) return null;
  return { lat: round(lat, 6), lon: round(lon, 6), name: g.formatted_address || q, src: 'amap' };
}
async function geocodePhoton(q) {
  const r = await fetch('https://photon.komoot.io/api/?limit=1&q=' + encodeURIComponent(q), { signal: AbortSignal.timeout(4500) });
  const j = await r.json();
  const f = j && j.features && j.features[0];
  if (!f || !f.geometry || !f.geometry.coordinates) return null;
  const c = f.geometry.coordinates, pr = f.properties || {};
  return { lat: round(+c[1], 6), lon: round(+c[0], 6), name: pr.name || pr.city || q, src: 'photon' };
}
async function handleGeocode(url, res) {
  const q = (url.searchParams.get('q') || '').trim();
  if (!q) return sendJson(res, 404, { error: 'not found' });
  try {
    const out = await cached('geo:' + q, 86400000, async () => {
      try { const r = await geocodeAmap(q); if (r) return r; } catch (e) { /* fallback */ }
      try { const r = await geocodePhoton(q); if (r) return r; } catch (e) { /* not found */ }
      return null;
    });
    if (!out) return sendJson(res, 404, { error: 'not found' });
    sendJson(res, 200, out);
  } catch (e) {
    sendJson(res, 404, { error: 'not found' });
  }
}

async function handleSuggest(url, res) {
  const q = (url.searchParams.get('q') || '').trim();
  if (!q) return sendJson(res, 200, { items: [] });
  try {
    const out = await cached('sug:' + q, 3600000, async () => {
      const j = await amapGet('https://restapi.amap.com/v5/place/text', { keywords: q, page_size: '10', page_num: '1' });
      const pois = j.pois || [];
      return pois.map(p => {
        const [lon, lat] = String(p.location || '').split(',').map(Number);
        const area = [p.pname, p.cityname, p.adname].filter(Boolean).join('');
        const sub = area ? (p.address ? area + ' · ' + p.address : area) : (p.address || '');
        return { name: p.name || '', sub, lat: round(lat, 6), lon: round(lon, 6), src: 'amap' };
      }).filter(x => x.name && isFinite(x.lat) && isFinite(x.lon));
    });
    sendJson(res, 200, { items: out || [] });
  } catch (e) {
    sendJson(res, 200, { items: [] });
  }
}

async function handleChargers(url, res) {
  const lat = Number(url.searchParams.get('lat')), lon = Number(url.searchParams.get('lon'));
  if (!isFinite(lat) || !isFinite(lon)) return sendJson(res, 200, { items: [] });
  const radius = Math.max(500, Math.min(50000, Math.round(Number(url.searchParams.get('radius')) || 30000)));
  const key = 'chg:' + lat.toFixed(3) + ',' + lon.toFixed(3) + ',' + radius;
  try {
    const out = await cached(key, 600000, async () => {
      const j = await amapGet('https://restapi.amap.com/v3/place/around', {
        location: lon.toFixed(6) + ',' + lat.toFixed(6), types: '011100', radius: String(radius),
        offset: '25', page: '1', extensions: 'all'
      });
      return (j.pois || []).slice(0, 20).map(p => {
        const [plon, plat] = String(p.location || '').split(',').map(Number);
        return {
          id: p.id || '',
          name: p.name || '',
          lat: round(plat, 6),
          lon: round(plon, 6),
          address: p.address || '',
          dist: round((+p.distance || 0) / 1000, 3),
          src: 'amap',
          bizExt: p.biz_ext || null,
          tag: (typeof p.tag === 'string' && p.tag) ? p.tag : (p.type || ''),
          type: p.type || '',
          tel: p.tel || ''
        };
      }).filter(x => x.name && isFinite(x.lat) && isFinite(x.lon));
    });
    sendJson(res, 200, { items: out || [] });
  } catch (e) {
    sendJson(res, 200, { items: [] });
  }
}

async function handleIpLocate(req, res) {
  const xff = String(req.headers['x-forwarded-for'] || '').split(',')[0].trim();
  const ip = xff || String(req.headers['x-real-ip'] || '') || '';
  try {
    if (ip && !/^(127\.|10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.)/.test(ip)) {
      const j = await amapGet('https://restapi.amap.com/v3/ip', { ip }, 5000);
      if (j.status === '1' && j.rectangle) {
        const [a, b] = String(j.rectangle).split(';').map(s => s.split(',').map(Number));
        if (a && b && a.every(isFinite) && b.every(isFinite)) {
          return sendJson(res, 200, { lat: round((a[1] + b[1]) / 2, 6), lon: round((a[0] + b[0]) / 2, 6), city: j.city || '', province: j.province || '', src: 'amap-ip' });
        }
      }
    }
    sendJson(res, 200, { error: '无法定位' });
  } catch (e) {
    sendJson(res, 200, { error: '无法定位' });
  }
}

async function proxyKv(res, target, method, bodyBuf) {
  try {
    const headers = { 'cache-control': 'no-store' };
    if (method === 'POST') headers['content-type'] = 'application/json';
    const r = await fetch(target, {
      method,
      headers,
      body: method === 'POST' ? bodyBuf : undefined,
      signal: AbortSignal.timeout(8000)
    });
    const text = await r.text();
    res.writeHead(r.status, {
      'Content-Type': 'application/json; charset=utf-8',
      'Access-Control-Allow-Origin': '*',
      'Cache-Control': 'private, no-store'
    });
    res.end(text);
  } catch (e) {
    sendJson(res, 502, { error: 'upstream unavailable' });
  }
}

async function handleApi(req, res, url) {
  const p = url.pathname;
  if (req.method === 'OPTIONS') { res.writeHead(204, { 'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Methods': 'GET,POST,OPTIONS', 'Access-Control-Allow-Headers': 'Content-Type' }); return res.end(); }
  if (p === '/api/route') return handleRoute(url, res);
  if (p === '/api/geocode') return handleGeocode(url, res);
  if (p === '/api/suggest') return handleSuggest(url, res);
  if (p === '/api/chargers') return handleChargers(url, res);
  if (p === '/api/ip-locate') return handleIpLocate(req, res);
  if (p === '/api/params') return proxyKv(res, PARAMS_KV, 'GET');
  if (p === '/api/guestbook') {
    if (req.method === 'POST') {
      const chunks = [];
      for await (const c of req) chunks.push(c);
      return proxyKv(res, GUESTBOOK_KV, 'POST', Buffer.concat(chunks));
    }
    return proxyKv(res, GUESTBOOK_KV, 'GET');
  }
  sendJson(res, 404, { error: 'not found' });
}

// ---------- static ----------
const MIME = {
  '.html': 'text/html; charset=utf-8', '.htm': 'text/html; charset=utf-8', '.js': 'application/javascript; charset=utf-8',
  '.mjs': 'application/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml', '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.webp': 'image/webp', '.gif': 'image/gif',
  '.glb': 'model/gltf-binary', '.gltf': 'model/gltf+json', '.bin': 'application/octet-stream', '.wasm': 'application/wasm',
  '.ico': 'image/x-icon', '.txt': 'text/plain; charset=utf-8', '.woff2': 'font/woff2', '.woff': 'font/woff'
};
function send404(res) {
  res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'private, no-store' });
  res.end('Not Found\n');
}
function serveStatic(req, res, url) {
  let pathname;
  try { pathname = decodeURIComponent(url.pathname); } catch (e) { return send404(res); }
  if (pathname === '/') pathname = '/index.html';
  let base = PUBLIC_DIR;
  if (pathname.startsWith('/assets/')) { base = ASSETS_DIR; pathname = pathname.slice('/assets'.length); }
  const safe = path.normalize(pathname).replace(/^(\.\.[/\\])+/, '');
  let file = path.join(base, safe);
  if (!file.startsWith(base)) return send404(res);
  try {
    let st = fs.statSync(file);
    if (st.isDirectory()) {
      if (!url.pathname.endsWith('/')) return send404(res);
      file = path.join(file, 'index.html');
      st = fs.statSync(file);
    }
    const ext = path.extname(file).toLowerCase();
    const isHtml = ext === '.html' || ext === '.htm';
    res.writeHead(200, {
      'Content-Type': MIME[ext] || 'application/octet-stream',
      'Content-Length': st.size,
      'Cache-Control': isHtml ? 'no-store' : 'public, max-age=3600'
    });
    if (req.method === 'HEAD') return res.end();
    fs.createReadStream(file).pipe(res);
  } catch (e) {
    send404(res);
  }
}

const server = http.createServer(async (req, res) => {
  try {
    const url = new URL(req.url || '/', 'http://localhost');
    if (url.pathname.startsWith('/api/')) return await handleApi(req, res, url);
    return serveStatic(req, res, url);
  } catch (e) {
    if (!res.headersSent) sendJson(res, 500, { error: 'internal error' });
    else try { res.end(); } catch (err) {}
  }
});
server.keepAliveTimeout = 65000;
server.headersTimeout = 70000;
server.listen(PORT, HOST, () => {
  console.log('EVLAB server listening on ' + HOST + ':' + PORT);
});
