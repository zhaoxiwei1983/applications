import sys, struct, json, io, math
import numpy as np
from PIL import Image

def load_glb(path):
    d = open(path, 'rb').read()
    magic, ver, length = struct.unpack('<III', d[:12])
    off = 12
    chunks = []
    while off < length:
        clen, ctype = struct.unpack('<II', d[off:off+8])
        chunks.append((ctype, d[off+8:off+8+clen]))
        off += 8 + clen
    j = json.loads(chunks[0][1].decode('utf-8'))
    bin_ = chunks[1][1] if len(chunks) > 1 else b''
    return j, bin_

def accessor_array(j, bin_, idx):
    a = j['accessors'][idx]
    bv = j['bufferViews'][a['bufferView']]
    comp = {5120:'b',5121:'B',5122:'h',5123:'H',5125:'I',5126:'f'}[a['componentType']]
    ncomp = {'SCALAR':1,'VEC2':2,'VEC3':3,'VEC4':4}[a['type']]
    start = bv.get('byteOffset',0) + a.get('byteOffset',0)
    count = a['count']
    stride = bv.get('byteStride', 0)
    itemsize = np.dtype(comp).itemsize * ncomp
    if stride and stride != itemsize:
        arr = np.frombuffer(bin_, dtype=np.uint8, count=stride*count, offset=start)
        arr = arr.reshape(count, stride)[:, :itemsize].copy().view(np.dtype(comp)).reshape(count, ncomp)
    else:
        arr = np.frombuffer(bin_, dtype=np.dtype(comp), count=count*ncomp, offset=start).reshape(count, ncomp)
    return arr

def load_mesh(path):
    j, bin_ = load_glb(path)
    prims = []
    for mesh in j.get('meshes', []):
        for pr in mesh['primitives']:
            pos = accessor_array(j, bin_, pr['attributes']['POSITION']).astype(np.float64)
            uv = accessor_array(j, bin_, pr['attributes']['TEXCOORD_0']).astype(np.float64) if 'TEXCOORD_0' in pr['attributes'] else None
            idx = accessor_array(j, bin_, pr['indices']).reshape(-1).astype(np.int64) if 'indices' in pr else np.arange(len(pos))
            img = None
            mat = j['materials'][pr['material']] if 'material' in pr else None
            if mat:
                pbr = mat.get('pbrMetallicRoughness', {})
                bct = pbr.get('baseColorTexture')
                if bct is not None:
                    tex = j['textures'][bct['index']]
                    src = tex.get('source')
                    if src is not None:
                        im = j['images'][src]
                        bv = j['bufferViews'][im['bufferView']]
                        raw = bin_[bv.get('byteOffset',0): bv.get('byteOffset',0)+bv['byteLength']]
                        img = Image.open(io.BytesIO(raw)).convert('RGB')
            prims.append((pos, uv, idx, img))
    return j, prims

def render(prims, yaw_deg, pitch_deg, W=800, H=500, bg=(24,24,26), zoom=0.92):
    yaw = math.radians(yaw_deg); pitch = math.radians(pitch_deg)
    cy, sy = math.cos(yaw), math.sin(yaw)
    cp, sp = math.cos(pitch), math.sin(pitch)
    Ry = np.array([[cy,0,sy],[0,1,0],[-sy,0,cy]])
    Rx = np.array([[1,0,0],[0,cp,-sp],[0,sp,cp]])
    R = Rx @ Ry
    allpos = np.concatenate([p[0] for p in prims])
    c = allpos.mean(axis=0)
    # rotate around center
    img = np.zeros((H,W,3), dtype=np.float64); img[:] = bg
    zbuf = np.full((H,W), 1e18)
    for pos, uv, idx, tex in prims:
        v = (pos - c) @ R.T
        # orthographic: x->screen x, y->screen y (up), depth = z (smaller = closer)
        x = v[:,0]; y = v[:,1]; z = v[:,2]
        # scale to fit
        span = max(x.max()-x.min(), y.max()-y.min())
        s = min(W,H)*zoom/span
        sx = x*s + W/2
        sy_ = H/2 - y*s
        texarr = np.asarray(tex) if tex is not None else None
        tri = idx.reshape(-1,3)
        if texarr is not None:
            TH, TW = texarr.shape[:2]
            U = uv[tri][:,:,0]*TW if uv is not None else None
            V = uv[tri][:,:,1]*TH if uv is not None else None
        else:
            U = V = None
        # precompute triangle coords
        X = sx[tri]; Y = sy_[tri]; Z = z[tri]
        for t in range(len(tri)):
            x0,x1,x2 = X[t]; y0,y1,y2 = Y[t]
            minx = max(int(math.floor(min(x0,x1,x2))), 0); maxx = min(int(math.ceil(max(x0,x1,x2))), W-1)
            miny = max(int(math.floor(min(y0,y1,y2))), 0); maxy = min(int(math.ceil(max(y0,y1,y2))), H-1)
            if minx > maxx or miny > maxy: continue
            px = np.arange(minx, maxx+1) + 0.5
            py = np.arange(miny, maxy+1) + 0.5
            PX, PY = np.meshgrid(px, py)
            den = (y1-y2)*(x0-x2) + (x2-x1)*(y0-y2)
            if abs(den) < 1e-12: continue
            w0 = ((y1-y2)*(PX-x2) + (x2-x1)*(PY-y2)) / den
            w1 = ((y2-y0)*(PX-x2) + (x0-x2)*(PY-y2)) / den
            w2 = 1 - w0 - w1
            mask = (w0 >= -1e-6) & (w1 >= -1e-6) & (w2 >= -1e-6)
            if not mask.any(): continue
            zz = w0*Z[t,0] + w1*Z[t,1] + w2*Z[t,2]
            sub_z = zbuf[miny:maxy+1, minx:maxx+1]
            upd = mask & (zz < sub_z)
            if not upd.any(): continue
            sub_img = img[miny:maxy+1, minx:maxx+1]
            if texarr is not None:
                uu = w0*U[t,0] + w1*U[t,1] + w2*U[t,2]
                vv = w0*V[t,0] + w1*V[t,1] + w2*V[t,2]
                ui = np.clip(uu.astype(np.int32), 0, TW-1)
                vi = np.clip(vv.astype(np.int32), 0, TH-1)
                cols = texarr[vi, ui].astype(np.float64)
            else:
                cols = np.full(upd.shape + (3,), 200.0)
            sub_img[upd] = cols[upd]
            sub_z[upd] = zz[upd]
    return Image.fromarray(np.clip(img,0,255).astype(np.uint8))

if __name__ == '__main__':
    path = sys.argv[1]
    out = sys.argv[2]
    j, prims = load_mesh(path)
    allpos = np.concatenate([p[0] for p in prims])
    print('bbox min', allpos.min(axis=0), 'max', allpos.max(axis=0), 'tris', sum(len(p[2])//3 for p in prims), 'prims', len(prims))
    views = [(0,12),(45,12),(90,12),(135,12),(180,12),(225,12),(270,12),(315,12)]
    W,H = 640,400
    imgs = [render(prims, y, p, W, H) for y,p in views]
    sheet = Image.new('RGB', (W*4, H*2))
    for i, im in enumerate(imgs):
        sheet.paste(im, ((i%4)*W, (i//4)*H))
    sheet.save(out, quality=90)
    print('saved', out, sheet.size)
