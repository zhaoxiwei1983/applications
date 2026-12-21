import sys, json, struct, io
import numpy as np
from PIL import Image

src, dst = sys.argv[1], sys.argv[2]

# ---------- read raw GLB ----------
d = open(src, 'rb').read()
magic, ver, length = struct.unpack('<III', d[:12])
off = 12; chunks = []
while off < length:
    clen, ctype = struct.unpack('<II', d[off:off+8]); chunks.append((ctype, d[off+8:off+8+clen])); off += 8 + clen
j = json.loads(chunks[0][1].decode('utf-8')); bin_ = chunks[1][1]

def acc(idx):
    a = j['accessors'][idx]; bv = j['bufferViews'][a['bufferView']]
    comp = {5121:'B',5123:'H',5125:'I',5126:'f'}[a['componentType']]
    ncomp = {'SCALAR':1,'VEC2':2,'VEC3':3,'VEC4':4}[a['type']]
    start = bv.get('byteOffset',0) + a.get('byteOffset',0)
    return np.frombuffer(bin_, dtype=np.dtype(comp), count=a['count']*ncomp, offset=start).reshape(a['count'], ncomp)

pr = j['meshes'][0]['primitives'][0]
pos = acc(pr['attributes']['POSITION']).astype('<f4')
uv = acc(pr['attributes']['TEXCOORD_0']).astype('<f4')
idx = acc(pr['indices']).reshape(-1).astype('<u4')
tris = idx.reshape(-1, 3)

# ---------- texture: fill the two license-plate rectangles (remove 易车App watermark) ----------
img_info = j['images'][0]; bv = j['bufferViews'][img_info['bufferView']]
raw = bytes(bin_[bv.get('byteOffset',0):bv.get('byteOffset',0)+bv['byteLength']])
im = Image.open(io.BytesIO(raw)).convert('RGB')
a = np.asarray(im).copy()
print('texture size', im.size)
for (x0, y0, x1, y1) in [(60, 370, 110, 512), (1685, 518, 1737, 634)]:
    a[y0:y1, x0:x1] = [232, 233, 235]
im2 = Image.fromarray(a)
buf = io.BytesIO(); im2.save(buf, format='JPEG', quality=92, optimize=True)
tex = buf.getvalue()
print('texture jpeg bytes', len(tex))

# ---------- vertex normals (area-weighted, outward) ----------
p = pos.astype(np.float64)
p0, p1, p2 = p[tris[:,0]], p[tris[:,1]], p[tris[:,2]]
fn = np.cross(p1-p0, p2-p0)
vn = np.zeros_like(p)
np.add.at(vn, tris[:,0], fn); np.add.at(vn, tris[:,1], fn); np.add.at(vn, tris[:,2], fn)
ln = np.linalg.norm(vn, axis=1, keepdims=True)
bad = ln[:,0] < 1e-12
vn[~bad] /= ln[~bad]; vn[bad] = [0, 1, 0]
c = p.mean(axis=0)
if ((p - c) * vn).sum(axis=1).mean() < 0:
    print('flip'); vn = -vn; tris = tris[:, ::-1]; idx = tris.reshape(-1).astype('<u4')
vn = vn.astype('<f4')

# ---------- repack bin ----------
out_bin = bytearray(); views = []; accs = []
def add_view(data, target=None):
    while len(out_bin) % 4: out_bin.append(0)
    o = len(out_bin); out_bin.extend(data)
    v = {'buffer': 0, 'byteOffset': o, 'byteLength': len(data)}
    if target: v['target'] = target
    views.append(v); return len(views)-1
def add_acc(view, ctype, count, typ, mn=None, mx=None):
    a = {'bufferView': view, 'componentType': ctype, 'count': int(count), 'type': typ}
    if mn is not None: a['min'] = [float(x) for x in mn]; a['max'] = [float(x) for x in mx]
    accs.append(a); return len(accs)-1

v_pos = add_view(pos.tobytes(), 34962); a_pos = add_acc(v_pos, 5126, len(pos), 'VEC3', pos.min(axis=0), pos.max(axis=0))
v_uv = add_view(uv.tobytes(), 34962); a_uv = add_acc(v_uv, 5126, len(uv), 'VEC2')
v_n = add_view(vn.tobytes(), 34962); a_n = add_acc(v_n, 5126, len(vn), 'VEC3')
v_i = add_view(idx.tobytes(), 34963); a_i = add_acc(v_i, 5125, len(idx), 'SCALAR')
v_t = add_view(tex)

out = {
    'asset': {'version': '2.0', 'generator': 'EVLAB AI Trellis repack'},
    'scene': 0, 'scenes': [{'nodes': [0]}],
    'nodes': [{'mesh': 0, 'name': 'TangL'}],
    'meshes': [{'name': 'TangL', 'primitives': [{'attributes': {'POSITION': a_pos, 'TEXCOORD_0': a_uv, 'NORMAL': a_n}, 'indices': a_i, 'material': 0}]}],
    'materials': [{'name': 'CarPaint', 'doubleSided': True, 'pbrMetallicRoughness': {'baseColorTexture': {'index': 0}, 'baseColorFactor': [1, 1, 1, 1], 'metallicFactor': 0.0, 'roughnessFactor': 0.55}}],
    'textures': [{'sampler': 0, 'source': 0}],
    'samplers': [{'magFilter': 9729, 'minFilter': 9987, 'wrapS': 10497, 'wrapT': 10497}],
    'images': [{'bufferView': v_t, 'mimeType': 'image/jpeg'}],
    'accessors': accs, 'bufferViews': views,
    'buffers': [{'byteLength': 0}],
}
while len(out_bin) % 4: out_bin.append(0)
out['buffers'][0]['byteLength'] = len(out_bin)
jb = json.dumps(out, separators=(',', ':')).encode('utf-8')
while len(jb) % 4: jb += b' '
total = 12 + 8 + len(jb) + 8 + len(out_bin)
with open(dst, 'wb') as f:
    f.write(struct.pack('<III', 0x46546C67, 2, total))
    f.write(struct.pack('<II', len(jb), 0x4E4F534A)); f.write(jb)
    f.write(struct.pack('<II', len(out_bin), 0x004E4942)); f.write(bytes(out_bin))
print('verts', len(pos), 'tris', len(tris), 'wrote', dst, total)
