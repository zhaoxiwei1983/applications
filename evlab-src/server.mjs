import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), 'public');
const PORT = Number(process.env.PORT || 8000);
const AMAP_KEY = process.env.AMAP_KEY || '';
const KV = {
  '/api/params': 'https://mantledb.sh/v2/evlab-params-7k3m9x/params',
  '/api/site-edit': 'https://mantledb.sh/v2/evlab-params-7k3m9x/site-edit',
  '/api/guestbook': 'https://mantledb.sh/v2/evlab-guestbook-9k4m2x/msgs'
};
const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.json': 'application/json; charset=utf-8', '.css': 'text/css; charset=utf-8', '.glb': 'model/gltf-binary', '.png': 'image/png', '.jpg': 'image/jpeg', '.svg': 'image/svg+xml', '.woff2': 'font/woff2' };

function json(res, status, data) {
  const body = JSON.stringify(data);
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Content-Length': Buffer.byteLength(body), 'Cache-Control': 'no-store' });
  res.end(body);
}
function text(value) { return typeof value === 'string' ? value : ''; }
function point(value) {
  const m = text(value).match(/^\s*(-?\d+(?:\.\d+)?),(-?\d+(?:\.\d+)?)\s*$/);
  return m ? [Number(m[1]), Number(m[2])] : null;
}
function polyline(value) { return text(value).split(';').map(point).filter(Boolean); }
async function upstream(url, ms = 12000) {
  const r = await fetch(url, { signal: AbortSignal.timeout(ms), headers: { 'User-Agent': 'EVLAB/5.59' } });
  const body = await r.text();
  if (!r.ok) throw new Error('上游请求失败 ' + r.status);
  return JSON.parse(body);
}
function amap(url, params) {
  if (!AMAP_KEY) throw new Error('未配置 AMAP_KEY');
  const u = new URL(url);
  Object.entries(params || {}).forEach(([k, v]) => u.searchParams.set(k, v));
  u.searchParams.set('key', AMAP_KEY);
  return u;
}
async function body(req) {
  const chunks = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > 2 * 1024 * 1024) throw new Error('请求体过大');
    chunks.push(chunk);
  }
  return Buffer.concat(chunks);
}
async function proxyKV(req, res, url) {
  if (!['GET', 'POST', 'PUT'].includes(req.method)) return json(res, 405, { error: 'Method not allowed' });
  try {
    const payload = req.method === 'GET' ? null : await body(req);
    const r = await fetch(url, {
      method: req.method,
      headers: payload ? { 'Content-Type': req.headers['content-type'] || 'application/json' } : {},
      body: payload || undefined,
      signal: AbortSignal.timeout(10000)
    });
    const data = await r.text();
    res.writeHead(r.status, { 'Content-Type': r.headers.get('content-type') || 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
    res.end(data);
  } catch (e) { json(res, 502, { error: '云端存储暂不可用' }); }
}

async function drivingAPI(coords, res) {
  if (coords.length < 2 || coords.some(p => !p || Math.abs(p[0]) > 180 || Math.abs(p[1]) > 90)) return json(res, 400, { error: 'coords 格式错误' });
  const query = { origin: coords[0].join(','), destination: coords[coords.length - 1].join(','), extensions: 'all', strategy: '0', output: 'json' };
  if (coords.length > 2) query.waypoints = coords.slice(1, -1).map(p => p.join(',')).join(';');
  const j = await upstream(amap('https://restapi.amap.com/v3/direction/driving', query), 15000);
  const p = j.route && j.route.paths && j.route.paths[0];
  if (j.status !== '1' || !p) return json(res, 502, { error: text(j.info) || '高德路线不可用', code: 0 });
  return { j, p };
}
async function routeAPI(u, res) {
  const coords = text(u.searchParams.get('coords')).split(';').map(point);
  const { j, p } = await drivingAPI(coords, res);
  const steps = (p.steps || []).map(st => ({
    name: text(st.road), ref: '', distance: Number(st.distance) || 0, duration: Number(st.duration) || 0,
    geometry: { coordinates: polyline(st.polyline) },
    tmcs: (Array.isArray(st.tmcs) ? st.tmcs : []).map(t => ({ lcode: Array.isArray(t.lcode) ? t.lcode : [], distance: Number(t.distance) || 0, status: text(t.status) || '未知', polyline: text(t.polyline) }))
  }));
  const coordinates = [];
  steps.forEach(st => st.geometry.coordinates.forEach(c => {
    const last = coordinates[coordinates.length - 1];
    if (!last || last[0] !== c[0] || last[1] !== c[1]) coordinates.push(c);
  }));
  if (coordinates.length < 2) return json(res, 502, { error: '路线几何数据为空', code: 0 });
  json(res, 200, { code: 1, source: '高德路线', trafficTime: new Date().toISOString(), routes: [{ geometry: { coordinates }, distance: Number(p.distance) || 0, duration: Number(p.duration) || 0, legs: [{ steps }] }] });
}
async function detourAPI(u, res) {
  const coords = text(u.searchParams.get('coords')).split(';').map(point);
  if (coords.length !== 3) return json(res, 400, { error: 'detour 需要 A;station;B 三个坐标' });
  const { p } = await drivingAPI(coords, res);
  json(res, 200, { code: 1, distanceM: Number(p.distance) || 0, durationSec: Number(p.duration) || 0, tolls: Number(p.tolls) || 0 });
}
async function geocodeAPI(u, res) {
  const q = text(u.searchParams.get('q')).trim();
  if (!q) return json(res, 400, { error: '缺少 q' });
  const j = await upstream(amap('https://restapi.amap.com/v3/geocode/geo', { address: q, output: 'json' }));
  const g = j.geocodes && j.geocodes[0], p = g && point(g.location);
  if (!p) return json(res, 404, { error: '未找到地点' });
  json(res, 200, { name: text(g.formatted_address) || q, lat: p[1], lon: p[0], src: 'amap', level: text(g.level) });
}
async function suggestAPI(u, res) {
  const q = text(u.searchParams.get('q')).trim();
  if (!q) return json(res, 400, { items: [] });
  const j = await upstream(amap('https://restapi.amap.com/v3/assistant/inputtips', { keywords: q, datatype: 'all', citylimit: 'false', output: 'json' }));
  const items = (j.tips || []).map(t => {
    const p = point(t.location);
    if (!p) return null;
    const district = text(t.district), address = text(t.address);
    return { name: text(t.name), sub: district + (address ? ' · ' + address : ''), lat: p[1], lon: p[0], src: 'amap' };
  }).filter(Boolean).slice(0, 10);
  json(res, 200, { items });
}
async function chargersAPI(u, res) {
  const lat = Number(u.searchParams.get('lat')), lon = Number(u.searchParams.get('lon'));
  if (!Number.isFinite(lat) || !Number.isFinite(lon)) return json(res, 400, { error: '坐标错误' });
  const radius = Math.max(1000, Math.min(50000, Number(u.searchParams.get('radius')) || 30000));
  const j = await upstream(amap('https://restapi.amap.com/v3/place/around', { location: lon + ',' + lat, radius: String(Math.round(radius)), types: '011100', offset: '50', page: '1', extensions: 'all', output: 'json' }));
  const items = (j.pois || []).map(p => {
    const pt = point(p.location);
    return pt ? { id: text(p.id), name: text(p.name), lat: pt[1], lon: pt[0], address: text(p.address), dist: (Number(p.distance) || 0) / 1000, src: 'amap', bizExt: p.biz_ext || null, tag: text(p.tag), type: text(p.type), tel: text(p.tel) } : null;
  }).filter(Boolean);
  json(res, 200, { items });
}
async function ipAPI(req, res) {
  const forwarded = text(req.headers['x-forwarded-for']).split(',')[0].trim();
  const j = await upstream(amap('https://restapi.amap.com/v3/ip', forwarded ? { ip: forwarded, output: 'json' } : { output: 'json' }));
  let p = point(j.location);
  if (!p) {
    const rect = text(j.rectangle).split(';').map(point);
    if (rect.length === 2 && rect[0] && rect[1]) p = [(rect[0][0] + rect[1][0]) / 2, (rect[0][1] + rect[1][1]) / 2];
  }
  if (!p) return json(res, 404, { error: '无法定位' });
  json(res, 200, { lat: p[1], lon: p[0], province: text(j.province), city: text(j.city), src: 'amap-ip' });
}

function serveStatic(req, res, pathname) {
  let decoded;
  try { decoded = decodeURIComponent(pathname); } catch { return json(res, 400, { error: '路径错误' }); }
  const rel = decoded === '/' ? 'index.html' : decoded.replace(/^\/+/, '');
  const file = path.resolve(ROOT, rel.endsWith('/') ? rel + 'index.html' : rel);
  if (file !== ROOT && !file.startsWith(ROOT + path.sep)) return json(res, 403, { error: '禁止访问' });
  fs.stat(file, (err, stat) => {
    if (err || !stat.isFile()) return json(res, 404, { error: 'not found' });
    const type = MIME[path.extname(file)] || 'application/octet-stream';
    res.writeHead(200, { 'Content-Type': type, 'Content-Length': stat.size, 'Cache-Control': type.startsWith('text/html') || type.includes('json') ? 'no-store' : 'public, max-age=3600' });
    if (req.method === 'HEAD') return res.end();
    const stream = fs.createReadStream(file);
    stream.on('error', () => res.destroy());
    stream.pipe(res);
  });
}

const server = http.createServer(async (req, res) => {
  const u = new URL(req.url, 'http://localhost');
  try {
    if (KV[u.pathname]) return await proxyKV(req, res, KV[u.pathname]);
    if (u.pathname === '/api/route') return await routeAPI(u, res);
    if (u.pathname === '/api/detour') return await detourAPI(u, res);
    if (u.pathname === '/api/geocode') return await geocodeAPI(u, res);
    if (u.pathname === '/api/suggest') return await suggestAPI(u, res);
    if (u.pathname === '/api/chargers') return await chargersAPI(u, res);
    if (u.pathname === '/api/ip-locate') return await ipAPI(req, res);
    if (req.method !== 'GET' && req.method !== 'HEAD') return json(res, 405, { error: 'Method not allowed' });
    serveStatic(req, res, u.pathname);
  } catch (e) {
    if (!res.headersSent) json(res, 502, { error: e.message || '服务暂不可用' });
    else res.end();
  }
});
server.listen(PORT, '0.0.0.0', () => console.log('EVLAB listening on ' + PORT));
