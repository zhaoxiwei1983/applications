import sys, json, struct, io
import numpy as np
from PIL import Image

src = sys.argv[1]
dst = sys.argv[2]

d = open(src, 'rb').read()
magic, ver, length = struct.unpack('<III', d[:12])
off = 12
chunks = []
while off < length:
    clen, ctype = struct.unpack('<II', d[off:off+8])
    chunks.append((ctype, d[off+8:off+8+clen]))
    off += 8 + clen
j = json.loads(chunks[0][1].decode('utf-8'))
bin_ = bytearray(chunks[1][1])

# 1) clean blue watermark pixels on license plates
img_info = j['images'][0]
bv = j['bufferViews'][img_info['bufferView']]
start = bv.get('byteOffset', 0)
raw = bytes(bin_[start:start+bv['byteLength']])
im = Image.open(io.BytesIO(raw)).convert('RGB')
a = np.asarray(im).astype(np.int16)
r, g, b = a[..., 0], a[..., 1], a[..., 2]
blue = (b > r + 12) & (b > g + 6) & (b > 70)
# dilate mask by 3 px
m = blue.copy()
for _ in range(3):
    mm = m.copy()
    mm[1:, :] |= m[:-1, :]
    mm[:-1, :] |= m[1:, :]
    mm[:, 1:] |= m[:, :-1]
    mm[:, :-1] |= m[:, 1:]
    m = mm
print('blue px', int(blue.sum()), 'dilated', int(m.sum()))
a2 = a.copy()
a2[m] = [242, 241, 238]
im2 = Image.fromarray(np.clip(a2, 0, 255).astype(np.uint8))
out = io.BytesIO()
im2.save(out, format='PNG', optimize=True)
png = out.getvalue()
print('texture png size', len(png), 'was', bv['byteLength'])
# append new texture bytes at end of bin (aligned)
while len(bin_) % 4 != 0:
    bin_.append(0)
new_off = len(bin_)
bin_ += png
j['bufferViews'].append({'buffer': 0, 'byteOffset': new_off, 'byteLength': len(png)})
img_info['bufferView'] = len(j['bufferViews']) - 1
img_info['mimeType'] = 'image/png'

# 2) rename material for paint tinting
mat = j['materials'][0]
mat['name'] = 'CarPaint'
mat.setdefault('pbrMetallicRoughness', {})['baseColorFactor'] = [1, 1, 1, 1]
mat['pbrMetallicRoughness']['metallicFactor'] = 0.0
mat['pbrMetallicRoughness']['roughnessFactor'] = 0.55
mat['doubleSided'] = False

j['buffers'][0]['byteLength'] = len(bin_)
while len(bin_) % 4 != 0:
    bin_.append(0)

# write glb
jb = json.dumps(j, separators=(',', ':')).encode('utf-8')
while len(jb) % 4 != 0:
    jb += b' '
total = 12 + 8 + len(jb) + 8 + len(bin_)
with open(dst, 'wb') as f:
    f.write(struct.pack('<III', 0x46546C67, 2, total))
    f.write(struct.pack('<II', len(jb), 0x4E4F534A)); f.write(jb)
    f.write(struct.pack('<II', len(bin_), 0x004E4942)); f.write(bytes(bin_))
print('wrote', dst, total)
