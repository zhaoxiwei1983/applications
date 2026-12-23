import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PUBLIC_DIR = path.join(__dirname, 'public');
const ROOT_ASSETS_DIR = path.join(__dirname, 'assets');
const PORT = Number(process.env.PORT || 8000);
const HOST = '0.0.0.0';
const AMAP_KEY = process.env.AMAP_KEY || '';
const AMAP_BASE = 'https://restapi.amap.com';
const PARAMS_KV = 'https://mantledb.sh/v2/evlab-params-7k3m9x/params';
const SITE_EDIT_KV = 'https://mantledb.sh/v2/evlab-params-7k3m9x/site-edit';
const GUESTBOOK_KV = 'https://mantledb.sh/v2/evlab-guestbook-9k4m2x/msgs';

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.gif': 'image/gif',
  '.ico': 'image/x-icon',
  '.glb': 'model/gltf-binary',
  '.gltf': 'model/gltf+json',
  '.wasm': 'application/wasm',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
  '.ttf': 'font/ttf',
  '.txt': 'text/plain; charset=utf-8',
  '.map': 'application/json; charset=utf-8'
};

const DEFAULT_PARAMS = {
  v: 1,
  updatedAt: '2026-12-21T12:05:17.412Z',
  global: {
    regenBase: 0.75,
    regenColdK_lfp: 0.01,
    etaDrive: 0.93,
    coldEtaK: 0.001,
    regenColdK_nmc: 0.009,
    heaterPower: 3,
    chargeEffFlash: 0.95
  },
  byCar: {}
};

const DEFAULT_SITE_EDIT = {
  version: 1,
  updatedAt: '2026-12-22T12:40:02.798Z',
  texts: {},
  styles: { '#stagePaint': { 'line-height': '26px' } },
  hidden: [],
  order: ['#secTrip', '#secModel', '#secSpecs', '#secBattery', '#secDrive', '#secWheel', '#secGarage'],
  theme: {},
  css: ''
};

function sendJson(res, status, data) {
  const body = JSON.stringify(data);
  res.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'cache-control': 'no-store',
    'access-control-allow-origin': '*'
  });
  res.end(body);
}

async function readBody(req) {
  const chunks = [];
  for await (const chunk of req) chunks.push(chunk);
  return Buffer.concat(chunks);
}

async function fetchWithTimeout(url, options = {}, ms = 9000) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), ms);
  try {
    return await fetch(url, { ...options, signal: controller.signal });
  } finally {
    clearTimeout(timer);
  }
}

async function proxyJson(res, url, fallback, init, ms = 6500) {
  try {
    const r = await fetchWithTimeout(url, init, ms);
    const text = await r.text();
    res.writeHead(r.status, {
      'content-type': r.headers.get('content-type') || 'application/json; charset=utf-8',
      'cache-control': 'no-store',
      'access-control-allow-origin': '*'
    });
    res.end(text);
    return true;
  } catch {
    if (fallback !== undefined) sendJson(res, 200, fallback);
    else sendJson(res, 502, { error: 'upstream unavailable' });
    return false;
  }
}

async function amap(pathname, params = {}) {
  const url = new URL(pathname, AMAP_BASE);
  for (const [k, v] of Object.entries(params)) {
    if (v !== undefined && v !== null && v !== '') url.searchParams.set(k, String(v));
  }
  if (!AMAP_KEY) throw new Error('AMAP_KEY missing');
  url.searchParams.set('key', AMAP_KEY);
  url.searchParams.set('output', 'json');
  const r = await fetchWithTimeout(url, {}, 10000);
  if (!r.ok) throw new Error(`Amap HTTP ${r.status}`);
  return r.json();
}

function parseAmapPoints(polyline) {
  if (!polyline || typeof polyline !== 'string') return [];
  return polyline.split(';').map(pair => {
    const [lon, lat] = pair.split(',').map(Number);
    return [lon, lat];
  }).filter(([lon, lat]) => Number.isFinite(lon) && Number.isFinite(lat));
}

function amapToOsrm(amap) {
  const path = amap?.route?.paths?.[0];
  if (!path) return null;
  const allCoords = [];
  const steps = (path.steps || []).map(st => {
    const coordinates = parseAmapPoints(st.polyline);
    allCoords.push(...coordinates);
    return {
      name: st.instruction || st.road || '',
      ref: st.road || '',
      distance: Math.max(0, Number(st.distance) || 0),
      duration: Math.max(0, Number(st.duration) || 0),
      geometry: { type: 'LineString', coordinates },
      tmcs: Array.isArray(st.tmcs) ? st.tmcs.map(t => ({
        lcode: Array.isArray(t.lcode) ? t.lcode : [],
        distance: Math.max(0, Number(t.distance) || 0),
        status: t.status || '未知',
        polyline: t.polyline || ''
      })) : []
    };
  }).filter(st => st.geometry.coordinates.length);

  if (allCoords.length < 2 || !steps.length) return null;
  return {
    code: 0,
    source: '高德路线',
    trafficTime: new Date().toISOString(),
    routes: [{
      geometry: { type: 'LineString', coordinates: allCoords },
      distance: Math.max(0, Number(path.distance) || 0),
      duration: Math.max(0, Number(path.duration) || 0),
      trafficLights: Math.max(0, Number(path.traffic_lights) || 0),
      legs: [{ steps }]
    }]
  };
}

async function handleRoute(url, res) {
  const raw = (url.searchParams.get('coords') || '').trim();
  const pts = raw.split(';').map(s => {
    const [lon, lat] = s.split(',').map(Number);
    return Number.isFinite(lon) && Number.isFinite(lat) ? { lon, lat } : null;
  }).filter(Boolean);
  if (pts.length < 2) return sendJson(res, 400, { error: 'coords required' });
  try {
    const origin = pts[0];
    const destination = pts[pts.length - 1];
    const waypoints = pts.slice(1, -1).map(p => `${p.lon},${p.lat}`).join(';');
    const amapJson = await amap('/v3/direction/driving', {
      origin: `${origin.lon},${origin.lat}`,
      destination: `${destination.lon},${destination.lat}`,
      waypoints,
      extensions: 'all',
      strategy: 0
    });
    const osrm = amapToOsrm(amapJson);
    if (!osrm) return sendJson(res, 502, { error: amapJson?.info || 'route parse failed' });
    return sendJson(res, 200, osrm);
  } catch (e) {
    return sendJson(res, 502, { error: e.message || 'route failed' });
  }
}

async function handleSuggest(q, res) {
  try {
    const x = await amap('/v3/place/text', {
      keywords: q,
      offset: 10,
      page: 1,
      extensions: 'base'
    });
    const items = (x.pois || []).map(p => {
      const [lon, lat] = String(p.location || '').split(',').map(Number);
      if (!Number.isFinite(lon) || !Number.isFinite(lat)) return null;
      const region = [p.pname, p.cityname, p.adname].filter(v => v && !Array.isArray(v)).join('');
      return {
        name: p.name || q,
        sub: [region, p.address].filter(Boolean).join(' · '),
        lat,
        lon,
        src: 'amap'
      };
    }).filter(Boolean);
    sendJson(res, 200, { items });
  } catch (e) {
    sendJson(res, 200, { items: [], error: e.message });
  }
}

async function handleGeocode(q, res) {
  try {
    const x = await amap('/v3/geocode/geo', { address: q });
    const g = x.geocodes?.[0];
    const [lon, lat] = String(g?.location || '').split(',').map(Number);
    if (!Number.isFinite(lon) || !Number.isFinite(lat)) return sendJson(res, 404, { error: 'not found' });
    sendJson(res, 200, { lat, lon, name: g.formatted_address || q, src: 'amap' });
  } catch (e) {
    sendJson(res, 502, { error: e.message });
  }
}

async function handleChargers(url, res) {
  const lat = Number(url.searchParams.get('lat'));
  const lon = Number(url.searchParams.get('lon'));
  const radius = Math.min(50000, Math.max(500, Number(url.searchParams.get('radius')) || 3000));
  if (!Number.isFinite(lat) || !Number.isFinite(lon)) return sendJson(res, 400, { error: 'lat/lon required' });
  try {
    const x = await amap('/v3/place/around', {
      location: `${lon},${lat}`,
      keywords: '充电站',
      types: '011100',
      radius,
      offset: 20,
      page: 1,
      sortrule: 'distance',
      extensions: 'all'
    });
    const items = (x.pois || []).map(p => {
      const [plon, plat] = String(p.location || '').split(',').map(Number);
      if (!Number.isFinite(plon) || !Number.isFinite(plat)) return null;
      return {
        id: p.id || '',
        name: p.name || '充电站',
        lat: plat,
        lon: plon,
        address: p.address || '',
        dist: Number((Math.max(0, Number(p.distance) || 0) / 1000).toFixed(3)),
        src: 'amap',
        bizExt: p.biz_ext || {},
        tag: p.type || '',
        type: p.type || '',
        tel: p.tel || ''
      };
    }).filter(Boolean);
    sendJson(res, 200, { items });
  } catch (e) {
    sendJson(res, 200, { items: [], error: e.message });
  }
}

function serveStatic(req, res, pathname) {
  let decoded;
  try {
    decoded = decodeURIComponent(pathname);
  } catch {
    res.writeHead(400); return res.end('Bad request');
  }
  const candidates = [];
  if (decoded === '/') candidates.push(path.join(PUBLIC_DIR, 'index.html'));
  else if (decoded.startsWith('/assets/')) candidates.push(path.join(ROOT_ASSETS_DIR, decoded.replace(/^\/assets\//, '')));
  else {
    const clean = decoded.replace(/^\/+/, '');
    candidates.push(path.join(PUBLIC_DIR, clean));
    if (decoded.endsWith('/')) candidates.push(path.join(PUBLIC_DIR, clean, 'index.html'));
    if (!path.extname(decoded)) candidates.push(path.join(PUBLIC_DIR, clean, 'index.html'));
  }
  const file = candidates.find(f => {
    const root = decoded.startsWith('/assets/') ? ROOT_ASSETS_DIR : PUBLIC_DIR;
    return f.startsWith(root) && fs.existsSync(f) && fs.statSync(f).isFile();
  });
  if (!file) {
    res.writeHead(404, { 'content-type': 'text/plain; charset=utf-8' });
    return res.end('Not found');
  }
  const ext = path.extname(file).toLowerCase();
  const cache = ext === '.html' ? 'no-store' : 'public, max-age=31536000, immutable';
  res.writeHead(200, { 'content-type': MIME[ext] || 'application/octet-stream', 'cache-control': cache });
  fs.createReadStream(file).on('error', () => {
    if (!res.headersSent) res.writeHead(500);
    res.end('Read error');
  }).pipe(res);
}

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, `http://${req.headers.host || 'localhost'}`);
  const p = url.pathname;
  if (req.method === 'OPTIONS') {
    res.writeHead(204, {
      'access-control-allow-origin': '*',
      'access-control-allow-methods': 'GET,POST,OPTIONS',
      'access-control-allow-headers': 'content-type'
    });
    return res.end();
  }
  try {
    if (p === '/api/params' && req.method === 'GET') return proxyJson(res, PARAMS_KV, DEFAULT_PARAMS);
    if (p === '/api/site-edit' && req.method === 'GET') return proxyJson(res, SITE_EDIT_KV, DEFAULT_SITE_EDIT);
    if (p === '/api/guestbook') {
      const target = GUESTBOOK_KV + (url.search || '');
      const init = { method: req.method, headers: { 'content-type': req.headers['content-type'] || 'application/json' } };
      if (req.method !== 'GET' && req.method !== 'HEAD') init.body = await readBody(req);
      return proxyJson(res, target, { ok: false }, init, 7000);
    }
    if (p === '/api/route' && req.method === 'GET') return handleRoute(url, res);
    if (p === '/api/suggest' && req.method === 'GET') return handleSuggest((url.searchParams.get('q') || '').trim(), res);
    if (p === '/api/geocode' && req.method === 'GET') return handleGeocode((url.searchParams.get('q') || '').trim(), res);
    if (p === '/api/chargers' && req.method === 'GET') return handleChargers(url, res);
    if (p === '/api/ip-locate' && req.method === 'GET') return sendJson(res, 200, { error: '无法定位' });
    if (p.startsWith('/api/')) return sendJson(res, 404, { error: 'unknown api' });
    return serveStatic(req, res, p);
  } catch (e) {
    return sendJson(res, 500, { error: e.message || 'server error' });
  }
});

server.listen(PORT, HOST, () => {
  console.log(`EVLAB server listening on http://${HOST}:${PORT}`);
});
