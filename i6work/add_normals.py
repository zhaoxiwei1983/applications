import sys, json, struct
import numpy as np

src, dst = sys.argv[1], sys.argv[2]
d = open(src, 'rb').read()
magic, ver, length = struct.unpack('<III', d[:12])
off = 12; chunks = []
while off < length:
    clen, ctype = struct.unpack('<II', d[off:off+8]); chunks.append((ctype, d[off+8:off+8+clen])); off += 8 + clen
j = json.loads(chunks[0][1].decode('utf-8')); bin_ = bytearray(chunks[1][1])

def acc(idx):
    a = j['accessors'][idx]; bv = j['bufferViews'][a['bufferView']]
    comp = {5121:'B',5123:'H',5125:'I',5126:'f'}[a['componentType']]
    ncomp = {'SCALAR':1,'VEC2':2,'VEC3':3,'VEC4':4}[a['type']]
    start = bv.get('byteOffset',0) + a.get('byteOffset',0)
    return np.frombuffer(bytes(bin_), dtype=np.dtype(comp), count=a['count']*ncomp, offset=start).reshape(a['count'], ncomp)

pr = j['meshes'][0]['primitives'][0]
pos = acc(pr['attributes']['POSITION']).astype(np.float64)
idx = acc(pr['indices']).reshape(-1, 3).astype(np.int64)
p0, p1, p2 = pos[idx[:,0]], pos[idx[:,1]], pos[idx[:,2]]
fn = np.cross(p1-p0, p2-p0)  # area-weighted
vn = np.zeros_like(pos)
np.add.at(vn, idx[:,0], fn); np.add.at(vn, idx[:,1], fn); np.add.at(vn, idx[:,2], fn)
ln = np.linalg.norm(vn, axis=1, keepdims=True)
bad = (ln[:,0] < 1e-12)
vn[~bad] /= ln[~bad]
vn[bad] = [0, 1, 0]
# check orientation vs centroid
c = pos.mean(axis=0)
outward = ((pos - c) * vn).sum(axis=1)
print('verts', len(pos), 'tris', len(idx), 'outward>0 frac', float((outward > 0).mean()), 'zero-normal verts', int(bad.sum()))
if (outward > 0).mean() < 0.5:
    print('FLIPPING normals & winding')
    vn = -vn
    idx = idx[:, ::-1]

# write new index accessor (if flipped) and normal accessor
while len(bin_) % 4: bin_.append(0)
n_off = len(bin_)
nb = vn.astype('<f4').tobytes(); bin_ += nb
j['bufferViews'].append({'buffer': 0, 'byteOffset': n_off, 'byteLength': len(nb)})
n_acc = len(j['accessors'])
j['accessors'].append({'bufferView': len(j['bufferViews'])-1, 'componentType': 5126, 'count': int(len(pos)), 'type': 'VEC3', 'min': [float(x) for x in vn.min(axis=0)], 'max': [float(x) for x in vn.max(axis=0)]})
pr['attributes']['NORMAL'] = n_acc
if (outward > 0).mean() < 0.5:
    while len(bin_) % 4: bin_.append(0)
    i_off = len(bin_)
    ib = idx.reshape(-1).astype('<u4').tobytes(); bin_ += ib
    j['bufferViews'].append({'buffer': 0, 'byteOffset': i_off, 'byteLength': len(ib)})
    i_acc = len(j['accessors'])
    j['accessors'].append({'bufferView': len(j['bufferViews'])-1, 'componentType': 5125, 'count': int(idx.size), 'type': 'SCALAR'})
    pr['indices'] = i_acc
j['materials'][0]['doubleSided'] = True
while len(bin_) % 4: bin_.append(0)
j['buffers'][0]['byteLength'] = len(bin_)
jb = json.dumps(j, separators=(',', ':')).encode()
while len(jb) % 4: jb += b' '
total = 12 + 8 + len(jb) + 8 + len(bin_)
with open(dst, 'wb') as f:
    f.write(struct.pack('<III', 0x46546C67, 2, total))
    f.write(struct.pack('<II', len(jb), 0x4E4F534A)); f.write(jb)
    f.write(struct.pack('<II', len(bin_), 0x004E4942)); f.write(bytes(bin_))
print('wrote', dst, total)
