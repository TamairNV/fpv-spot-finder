"""Builds web/public/models/pilot.glb: a standing FPV pilot with goggles and a radio.

    node gear.mjs pose.json gear.json          (second pass: the goggles and radio, made for the pose)
    python3 -I build.py <core> <system> <out.glb> [gear.json]

<core>   = base.obj, default.mhskel, default_weights.mhw, *-male-young.target from the MakeHuman repository
<system> = the unpacked parts of the MakeHuman system asset pack named in PARTS
Both are CC0 (see web/public/models/CREDITS.md). Only numpy and Pillow are needed.

What it does: average face and body (equal parts of the three base shapes, so nobody in particular), clothes fitted to it,
posed with inverse kinematics, skinned with dual quaternions, covered skin left out, every texture island in use packed into
one atlas, one mesh. Works in MakeHuman's frame (metres, y up, facing +z, their left = +x) and turns it round at the end.
"""
import io, json, struct, sys
from pathlib import Path
import numpy as np
from PIL import Image, ImageFilter

CORE, SYS, OUT = Path(sys.argv[1]), Path(sys.argv[2]), Path(sys.argv[3])
GEAR = json.loads(Path(sys.argv[4]).read_text()) if len(sys.argv) > 4 else None
HEIGHT = 1.75                       # with shoes, standing
ATLAS = 1024
JACKET = (122, 62, 40)               # rust
# name, folder, mesh, fit file, picture, normal map, texels per texture width it is given in the atlas
PARTS = [
    ('skin', 'proxymeshes/male1591', 'male1591.obj', 'male1591.proxy', 'skins/young_caucasian_male2/young_lightskinned_male_diffuse2.png', None, 640),
    ('suit', 'clothes/male_casualsuit05', 'male_casualsuit05.obj', 'male_casualsuit05.mhclo', 'clothes/male_casualsuit05/male_casualsuit05_diffuse.png', 'clothes/male_casualsuit05/male_casualsuit05_normal.png', 1000),
    ('shoes', 'clothes/shoes02', 'shoes02.obj', 'shoes02.mhclo', 'clothes/shoes02/shoes02_diffuse.png', None, 260),
    ('hair', 'hair/short02', 'short02.obj', 'short02.mhclo', 'hair/short02/short02_diffuse.png', None, 300),
]
unit = lambda v: np.asarray(v, float) / np.linalg.norm(v)


def read_obj(path):
    v, vt, faces = [], [], []
    for line in open(path, encoding='utf8', errors='replace'):
        p = line.split()
        if not p: continue
        if p[0] == 'v': v.append([float(x) for x in p[1:4]])
        elif p[0] == 'vt': vt.append([float(x) for x in p[1:3]])
        elif p[0] == 'f':
            c = [[int(i or 0) for i in q.split('/')[:2]] for q in p[1:]]
            for k in range(1, len(c) - 1): faces.append([c[0], c[k], c[k + 1]])
    f = np.array(faces) - 1
    return np.array(v), np.array(vt), f[:, :, 0], f[:, :, 1]


def read_fit(path):
    """.mhclo / .proxy: every vertex hangs on three of the body's, with an offset"""
    refs, weights, offs, scale, gone, mode = [], [], [], {}, set(), None
    for line in open(path, encoding='utf8', errors='replace'):
        p = line.split()
        if not p or p[0].startswith('#'): continue
        if p[0] in ('x_scale', 'y_scale', 'z_scale'): scale['xyz'.index(p[0][0])] = (int(p[1]), int(p[2]), float(p[3])); continue
        if p[0] == 'verts': mode = 'v'; continue
        if p[0] == 'delete_verts': mode = 'd'; continue
        if mode == 'd' and (p[0].isdigit() or p[0] == '-'):
            i = 0
            while i < len(p):
                if i + 2 < len(p) and p[i + 1] == '-': gone.update(range(int(p[i]), int(p[i + 2]) + 1)); i += 3
                else: gone.add(int(p[i])); i += 1
            continue
        if mode == 'v' and p[0].isdigit():
            if len(p) == 1: refs.append([int(p[0])] * 3); weights.append([1, 0, 0]); offs.append([0, 0, 0])
            else: refs.append([int(x) for x in p[:3]]); weights.append([float(x) for x in p[3:6]]); offs.append([float(x) for x in p[6:9]] if len(p) >= 9 else [0, 0, 0])
    return np.array(refs), np.array(weights), np.array(offs, float), scale, gone


def fit(f, body):
    refs, w, off, scale, _ = f
    s = np.ones(3)
    for a, (i, j, d) in scale.items(): s[a] = abs(body[i, a] - body[j, a]) / d
    return (body[refs] * w[:, :, None]).sum(1) + off * s


# ---------- the body and its bones
base, _, _, _ = read_obj(CORE / 'base.obj')
for name in ('african', 'asian', 'caucasian'):
    for line in open(CORE / f'{name}-male-young.target'):
        p = line.split()
        if len(p) == 4 and p[0].isdigit(): base[int(p[0])] += np.array([float(x) for x in p[1:]]) / 3
base *= 0.1
skel = json.loads((CORE / 'default.mhskel').read_text())
bones = skel['bones']
joint = {k: base[v].mean(0) for k, v in skel['joints'].items()}
head = {b: joint[d['head']] for b, d in bones.items()}
tail = {b: joint[d['tail']] for b, d in bones.items()}
order = []
def walk(b):
    if b in order: return
    if bones[b]['parent']: walk(bones[b]['parent'])
    order.append(b)
for b in bones: walk(b)
index = {b: i for i, b in enumerate(order)}
W = np.zeros((len(base), len(order)))
for b, vw in json.loads((CORE / 'default_weights.mhw').read_text())['weights'].items():
    if b in index:
        for v, w in vw: W[v, index[b]] += w

k = (HEIGHT - 0.03) / (base[:13380, 1].max() - base[:13380, 1].min())
base *= k
feet = np.array([0, base[:13380, 1].min() - 0.03, 0]); base -= feet            # soles on y = 0
for d in (head, tail):
    for b in d: d[b] = d[b] * k - feet

# ---------- the pose: G[b] turns a bone from how it was modelled to how it stands
G = {}
def rot(axis, deg):
    a, t = unit(axis), np.radians(deg); K = np.array([[0, -a[2], a[1]], [a[2], 0, -a[0]], [-a[1], a[0], 0]])
    return np.eye(3) + np.sin(t) * K + (1 - np.cos(t)) * K @ K
def frame(d, n):
    d = unit(d); n = unit(n - np.dot(n, d) * d); return np.stack([d, n, np.cross(d, n)], 1)
def between(a, b):
    a, b = unit(a), unit(b); c = np.cross(a, b); s = np.linalg.norm(c)
    return np.eye(3) if s < 1e-9 else rot(c, np.degrees(np.arctan2(s, a @ b)))
local = {}                          # extra turn of a bone against its parent, in the world's axes
world = {}                          # or where it points, whatever the parent does
shift = np.array([0.018, 0, 0])     # weight on their left leg
at = {}
def solve():
    G.clear(); at.clear()
    for b in order:
        p = bones[b]['parent']
        g = G[p] if p else np.eye(3)
        at[b] = at[p] + G[p] @ (head[b] - head[p]) if p else head[b] + shift
        G[b] = world[b] if b in world else local[b] @ g if b in local else g
def tip(b): return at[b] + G[b] @ (tail[b] - head[b])

local['spine05'] = rot([0, 0, 1], -1.5) @ rot([1, 0, 0], -2)
local['spine03'] = rot([0, 0, 1], 2.5) @ rot([1, 0, 0], 3)
local['spine01'] = rot([1, 0, 0], 5)
local['neck01'] = rot([1, 0, 0], 5)
local['neck03'] = rot([1, 0, 0], -4)
local['head'] = rot([1, 0, 0], 1) @ rot([0, 1, 0], 3)
solve()

def limb(up, up2, lo, lo2, end, target, pole):
    """two-bone reach: `up` and `lo` point so that `end` lands on target, bending towards pole"""
    s = at[up]; a = np.linalg.norm(head[lo] - head[up]); b = np.linalg.norm(head[end] - head[lo])
    d = target - s; L = min(np.linalg.norm(d), (a + b) * 0.999); d = unit(d)
    x = (a * a - b * b + L * L) / (2 * L); h = np.sqrt(max(0, a * a - x * x))
    pole = unit(pole - np.dot(pole, d) * d); elbow = s + d * x + pole * h
    ru, rl = head[lo] - head[up], head[end] - head[lo]
    n0, n1 = np.cross(ru, rl), np.cross(elbow - s, target - elbow)
    world[up] = world[up2] = frame(elbow - s, n1) @ frame(ru, n0).T
    world[lo] = world[lo2] = frame(target - elbow, n1) @ frame(rl, n0).T

# the radio: middle of its face, the way it faces (up at the goggles) and the way its top edge points
RADIO = np.array([0.0, 1.115, 0.335])
rn = unit([0, 0.84, -0.54]); rt = unit([0, 0.54, 0.84])
for S, sx in (('L', 1), ('R', -1)):
    local[f'clavicle.{S}'] = rot([0, 0, 1], -sx * 3) @ rot([0, 1, 0], -sx * 4)
solve()
for S, sx in (('L', 1), ('R', -1)):
    side = np.array([sx, 0, 0])
    wrist = RADIO + side * 0.098 - rt * 0.088 - rn * 0.036
    limb(f'upperarm01.{S}', f'upperarm02.{S}', f'lowerarm01.{S}', f'lowerarm02.{S}', f'wrist.{S}', wrist, np.array([sx * 0.42, -0.35, -1.0]))
    # the hand: which way it points and which way the palm looks, before and after
    f0 = head[f'finger3-1.{S}'] - head[f'wrist.{S}']
    across = head[f'finger2-1.{S}'] - head[f'finger5-1.{S}']
    n0 = np.cross(f0, across) * sx
    f1 = unit(rt * 0.93 - side * 0.12 - rn * 0.02); n1 = unit(-side * 0.86 + rn * 0.5)
    hand = frame(f1, n1) @ frame(f0, n0).T
    world[f'wrist.{S}'] = hand
    # the forearm takes half of the wrist's twist
    ax = unit(world[f'lowerarm01.{S}'] @ (head[f'wrist.{S}'] - head[f'lowerarm01.{S}'])); R = hand @ world[f'lowerarm01.{S}'].T
    tw = np.degrees(2 * np.arctan2(np.array([R[2, 1] - R[1, 2], R[0, 2] - R[2, 0], R[1, 0] - R[0, 1]]) @ ax, 1 + np.trace(R)))
    world[f'lowerarm02.{S}'] = rot(ax, tw * 0.5) @ world[f'lowerarm01.{S}']
    curl = np.cross(f1, n1)         # fingers close about this, towards the palm
    for i, amount in ((2, (30, 46, 30)), (3, (38, 48, 32)), (4, (44, 50, 34)), (5, (50, 48, 34))):
        for j, a in enumerate(amount): local[f'finger{i}-{j + 1}.{S}'] = rot(curl, a)
solve()
# thumbs onto the sticks
STICK = {'L': RADIO + np.array([0.043, 0, 0]) + rt * 0.012 + rn * 0.03, 'R': RADIO + np.array([-0.043, 0, 0]) + rt * 0.0 + rn * 0.03}
for S in 'LR':
    names = [f'finger1-{j}.{S}' for j in (1, 2, 3)]
    for b in names: local[b] = np.eye(3)
    for _ in range(30):
        for b, most in zip(reversed(names), (0.25, 0.35, 0.5)):
            solve(); e = tip(names[2]) + rn * -0.007; R = between(e - at[b], STICK[S] - at[b])
            a = np.degrees(np.arccos(np.clip((np.trace(R) - 1) / 2, -1, 1)))
            if a > 1e-3: local[b] = rot([R[2, 1] - R[1, 2], R[0, 2] - R[2, 0], R[1, 0] - R[0, 1]], a * most) @ local[b]
solve()

# legs: weight on the left one, the other out to the side, a little forward and turned out
for S, sx, foot, turn, bend in (('L', 1, (0.093, 0, -0.03), 9, 0.10), ('R', -1, (-0.135, 0, 0.055), 24, 0.35)):
    ankle = np.array([foot[0], head[f'foot.{S}'][1], foot[2] + head[f'foot.{S}'][2] + 0.0])
    limb(f'upperleg01.{S}', f'upperleg02.{S}', f'lowerleg01.{S}', f'lowerleg02.{S}', f'foot.{S}', ankle, np.array([sx * bend, 0, 1.0]))
    fd = tail[f'foot.{S}'] - head[f'foot.{S}']; was = np.degrees(np.arctan2(fd[0], fd[2]))
    world[f'foot.{S}'] = rot([0, 1, 0], sx * turn - was)
solve()

# ---------- skinning with dual quaternions: elbows and wrists keep their girth
def quat(R):
    w = np.sqrt(max(0, 1 + np.trace(R))) / 2
    if w > 1e-3: return np.array([w, (R[2, 1] - R[1, 2]) / (4 * w), (R[0, 2] - R[2, 0]) / (4 * w), (R[1, 0] - R[0, 1]) / (4 * w)])
    x, y, z = np.sqrt(np.maximum(0, 1 + 2 * np.diag(R) - np.trace(R))) / 2
    return unit([0, x, y * np.sign(R[0, 1] + R[1, 0] or 1), z * np.sign(R[0, 2] + R[2, 0] or 1)])
def qm(a, b):
    aw, ax, ay, az = np.moveaxis(a, -1, 0); bw, bx, by, bz = np.moveaxis(b, -1, 0)
    return np.stack([aw * bw - ax * bx - ay * by - az * bz, aw * bx + ax * bw + ay * bz - az * by, aw * by - ax * bz + ay * bw + az * bx, aw * bz + ax * by - ay * bx + az * bw], -1)
Q = np.array([quat(G[b]) for b in order]); T = np.array([at[b] - G[b] @ head[b] for b in order])
D = 0.5 * qm(np.concatenate([np.zeros((len(T), 1)), T], 1), Q)
def skin(v, w):
    w = w / np.maximum(w.sum(1, keepdims=True), 1e-9)
    piv = Q[w.argmax(1)]
    s = np.where((Q[None] * piv[:, None]).sum(-1) < 0, -1.0, 1.0) * w
    q, d = s @ Q, s @ D; L = np.linalg.norm(q, axis=1, keepdims=True); q, d = q / L, d / L
    t = 2 * qm(d, q * [1, -1, -1, -1])[:, 1:]
    u = q[:, 1:]; return v + 2 * np.cross(u, np.cross(u, v) + q[:, :1] * v) + t

# ---------- parts
def islands(m):
    par = np.arange(len(m['vt']))
    def find(i):
        while par[i] != i: par[i] = par[par[i]]; i = par[i]
        return i
    for a, b, c in m['ft']: par[find(a)] = find(b); par[find(b)] = find(c)
    root = np.array([find(i) for i in m['ft'][:, 0]]); out = []
    for r in np.unique(root):
        t = np.where(root == r)[0]; uv = m['vt'][m['ft'][t]].reshape(-1, 2); out.append([t, uv.min(0), uv.max(0)])
    # islands on top of each other share one rectangle
    done = []
    for i in sorted(out, key=lambda i: -np.prod(i[2] - i[1])):
        for d in done:
            if (np.minimum(i[2], d[2]) - np.maximum(i[1], d[1]) > 0).all(): d[0] = np.concatenate([d[0], i[0]]); d[1] = np.minimum(d[1], i[1]); d[2] = np.maximum(d[2], i[2]); break
        else: done.append(i)
    return done
gone, parts = set(), []
for name, folder, mesh, fitf, *_ in PARTS:
    f = read_fit(SYS / folder / fitf)
    if name != 'skin': gone |= f[4]
    parts.append((name, folder, mesh, f))
meshes = []
for (name, folder, mesh, f), (_, _, _, _, pic, nrm, dens) in zip(parts, PARTS):
    _, vt, fv, ft = read_obj(SYS / folder / mesh)
    refs, w = f[0], f[1]
    rest = fit(f, base)
    ww = (W[refs] * np.abs(w)[:, :, None]).sum(1)
    v = skin(rest, ww)
    if name == 'skin':
        hid = np.isin(refs, list(gone)).all(1)
        keep = ~hid[fv].any(1); fv, ft = fv[keep], ft[keep]
        # and what the jacket hides anyway, but not the hands; and the inside of the mouth (its islands are all red)
        hand = ww[:, [index[b] for b in order if b.startswith(('wrist', 'finger', 'metacarpal', 'lowerarm02'))]].sum(1) > 0.5
        keep = ~((v[fv][:, :, 1] < 1.37).all(1) & ~hand[fv].all(1)); fv, ft = fv[keep], ft[keep]
        im = Image.open(SYS / pic).convert('RGB'); px = np.asarray(im).astype(int)
        def red(t):
            c = vt[ft[t]].mean(1); q = px[np.clip((1 - c[:, 1]) * im.size[1], 0, im.size[1] - 1).astype(int), np.clip(c[:, 0] * im.size[0], 0, im.size[0] - 1).astype(int)]
            return np.median(q[:, 0] - q[:, 1]) > 70
        drop = np.zeros(len(ft), bool)
        for t, *_ in islands(dict(vt=vt, ft=ft)):
            if red(t): drop[t] = True
        fv, ft = fv[~drop], ft[~drop]
    if name == 'shoes': keep = ~(rest[fv][:, :, 1] > 0.125).all(1); fv, ft = fv[keep], ft[keep]          # socks, up the trouser legs
    # smooth normals: area-weighted over shared vertices
    n = np.zeros_like(v); c = np.cross(v[fv[:, 1]] - v[fv[:, 0]], v[fv[:, 2]] - v[fv[:, 0]])
    for j in range(3): np.add.at(n, fv[:, j], c)
    n /= np.maximum(np.linalg.norm(n, axis=1, keepdims=True), 1e-12)
    meshes.append(dict(name=name, v=v, n=n, vt=vt, fv=fv, ft=ft, pic=pic, nrm=nrm, dens=dens))
    print(f'{name}: {len(fv)} triangles, y {v[fv].reshape(-1, 3)[:, 1].min():.3f}..{v[fv].reshape(-1, 3)[:, 1].max():.3f}')

ground = min(m['v'][m['fv']].reshape(-1, 3)[:, 1].min() for m in meshes)
for m in meshes: m['v'] = m['v'] - [0, ground, 0]
up = np.array([0, ground, 0])

# where the goggles and the radio go, for gear.mjs. The same frame, feet on y = 0
eye = (at['eye.L'] + at['eye.R']) / 2 - up
Path(OUT).with_suffix('.pose.json').write_text(json.dumps(dict(
    eye=eye.tolist(), headTurn=G['head'].T.tolist(), headTop=(at['head'] - up).tolist(), neck=(at['neck02'] - up).tolist(),
    radio=(RADIO - up).tolist(), rn=rn.tolist(), rt=rt.tolist(), sticks={S: (STICK[S] - up).tolist() for S in 'LR'},
    head=[m['v'][np.unique(m['fv'])].round(4).tolist() for m in meshes if m['name'] in ('skin', 'hair')])))

# ---------- the atlas: each island that is used gets a rectangle
PAD, SW = 3, 12
rects = []
for m in meshes:
    m['im'] = Image.open(SYS / m['pic']); m['new'] = np.zeros((len(m['ft']), 3, 2))
    for t, lo, hi in islands(m): rects.append(dict(m=m, t=t, lo=lo, hi=hi))
def pack(scale):
    rs = []
    for r in rects:
        r['w'], r['h'] = (np.ceil((r['hi'] - r['lo']) * r['m']['dens'] * scale).astype(int) + 2 * PAD); rs.append(r)
    sky = [(0, 0, ATLAS)]           # skyline: x, y, width
    for r in sorted(rs, key=lambda r: -max(r['h'], r['w'])):
        best = None
        for i, (x, _, _) in enumerate(sky):
            if x + r['w'] > ATLAS: continue
            y, need, j = 0, r['w'], i
            while need > 0 and j < len(sky): y = max(y, sky[j][1]); need -= sky[j][2]; j += 1
            if y + r['h'] <= ATLAS - SW and (best is None or (y + r['h'], x) < best[:2]): best = (y + r['h'], x, y)
        if best is None: return False
        t, x, y = best; r['x'], r['y'] = x, y
        nxt = []
        for a, b, w in sky:
            for s, e in ((a, min(a + w, x)), (max(a, x + r['w']), a + w)):
                if e > s: nxt.append((s, b, e - s))
        nxt.append((x, t, r['w'])); sky = sorted(nxt)
    return True
scale = 1.6
while not pack(scale): scale *= 0.97
print(f'atlas scale {scale:.2f}, {len(rects)} islands')

atlas = Image.new('RGBA', (ATLAS, ATLAS), (90, 80, 70, 255)); normals = Image.new('RGB', (ATLAS, ATLAS), (128, 128, 255))
def patch(im, r, fill):
    w, h = r['w'], r['h']; iw, ih = im.size; p = PAD
    sx, sy = (r['hi'] - r['lo']) * [iw, ih] / [w - 2 * p, h - 2 * p]
    x0, y0 = r['lo'][0] * iw - p * sx, (1 - r['hi'][1]) * ih - p * sy
    big = im.crop((int(np.floor(x0)), int(np.floor(y0)), int(np.ceil(x0 + w * sx)), int(np.ceil(y0 + h * sy))))
    return big.resize((w, h), Image.LANCZOS)
def grow(im):
    """pictures are empty between their islands: spread the edge colours, keep the alpha"""
    a = im.getchannel('A'); rgb = im.convert('RGB'); solid = a.point(lambda x: 255 if x > 100 else 0); out = rgb.copy()
    base_ = Image.composite(rgb, Image.new('RGB', im.size, (0, 0, 0)), solid); s = im.size[0] // 256
    for rad in (2 * s, 6 * s, 20 * s):
        num, den = np.asarray(base_.filter(ImageFilter.BoxBlur(rad)), float), np.asarray(solid.filter(ImageFilter.BoxBlur(rad)), float)[..., None] / 255
        blur = Image.fromarray(np.clip(num / np.maximum(den, 1e-3), 0, 255).astype('uint8')); ok = Image.fromarray(((den[..., 0] > 0.02) * 255).astype('uint8'))
        hole = Image.composite(Image.new('L', im.size, 0), ok, solid); out.paste(blur, mask=hole); base_ = out.copy(); solid = Image.composite(Image.new('L', im.size, 255), solid, hole)
    out.putalpha(a); return out
src = {}
for m in meshes:
    im = m['im'].convert('RGBA'); im.thumbnail((2048, 2048), Image.LANCZOS)
    if m['name'] == 'suit':
        ao = Image.open(SYS / 'clothes/male_casualsuit05/male_casualsuit05_ao.png').convert('L').resize(im.size); a = np.asarray(im).astype(float); a[..., :3] *= (0.55 + 0.45 * np.asarray(ao) / 255.)[..., None]
        # the olive jacket disappears against any wood: dye it. Jeans are bluer, the shirt redder
        r, g, b_ = a[..., 0], a[..., 1], a[..., 2]; lum = a[..., :3].mean(-1); cloth = (g >= r + 1) & (b_ - r < 14) & (lum < 125)
        dyed = (lum / 62)[..., None] ** 1.05 * JACKET; a[..., :3] = np.where(cloth[..., None], dyed, a[..., :3])
        im = Image.fromarray(np.clip(a, 0, 255).astype('uint8'), 'RGBA')
    src[m['name']] = grow(im) if m['name'] != 'skin' else im
    if m['nrm']: src[m['name'] + 'N'] = Image.open(SYS / m['nrm']).convert('RGB').resize((2048, 2048), Image.LANCZOS)
for r in rects:
    m = r['m']; atlas.paste(patch(src[m['name']], r, None), (r['x'], r['y']))
    if m['nrm']: normals.paste(patch(src[m['name'] + 'N'], r, None), (r['x'], r['y']))
    uv = m['vt'][m['ft'][r['t']]]; s = np.array([r['w'] - 2 * PAD, r['h'] - 2 * PAD]) / (r['hi'] - r['lo'])
    px = (uv - r['lo']) * s; m['new'][r['t'], :, 0] = (r['x'] + PAD + px[..., 0]) / ATLAS; m['new'][r['t'], :, 1] = (r['y'] + r['h'] - PAD - px[..., 1]) / ATLAS

# ---------- one mesh. The gear's plain colours are swatches along the atlas' bottom edge; shine is a small map of its own
# from a distance: points within a few centimetres of each other become one of them. Only the triangles change
def light(cell, I):
    p = np.array(P); q = np.floor(p / cell).astype(int); keys, inv = np.unique(np.c_[q, np.array(PIECE)], axis=0, return_inverse=True); inv = inv.ravel()
    mean = np.zeros((len(keys), 3)); np.add.at(mean, inv, p); mean /= np.bincount(inv)[:, None]
    d = np.linalg.norm(p - mean[inv], axis=1); first = np.lexsort((d, inv)); rep = first[np.r_[0, np.flatnonzero(np.diff(inv[first])) + 1]]
    f = rep[inv[np.reshape(I, (-1, 3))]]; f = f[(f[:, 0] != f[:, 1]) & (f[:, 1] != f[:, 2]) & (f[:, 0] != f[:, 2])]
    _, one = np.unique(np.sort(f, 1), axis=0, return_index=True); return f[np.sort(one)].ravel().tolist()
P, N, U, I, seen, fine, PIECE = [], [], [], [], {}, [], []          # PIECE: which island a point is on, never merged with another's
for i, r in enumerate(rects): r['m'].setdefault('piece', np.zeros(len(r['m']['fv']), int))[r['t']] = i
for m in meshes:
    if m['name'] == 'hair': fine = I; I = []                   # shoes and hair come with more triangles than they show
    if m['name'] == 'shoes': suit_ = I; I = []
    for t in range(len(m['fv'])):
        for j in range(3):
            i, uv = m['fv'][t, j], m['new'][t, j]; key = (m['name'], i, round(uv[0] * 8192), round(uv[1] * 8192))
            if key not in seen: seen[key] = len(P); PIECE.append(m['piece'][t]); P.append(m['v'][i]); N.append(m['n'][i]); U.append(uv)
            I.append(seen[key])
    if m['name'] == 'shoes': I = suit_ + light(0.009, I)
    if m['name'] == 'hair': I = fine + light(0.009, I)
rough = Image.new('RGB', (128, 128), (255, 214, 0))         # glTF: green = roughness, blue = metal
for r in rects:
    k_ = {'skin': 150, 'shoes': 190, 'hair': 150}.get(r['m']['name'])
    if k_: rough.paste((255, k_, 0), tuple(int(v / 8) for v in (r['x'], r['y'], r['x'] + r['w'], r['y'] + r['h'])))
if GEAR:
    for c, sw in enumerate(GEAR['colours']):
        x = c * 16; atlas.paste(tuple(sw['rgb']) + (255,), (x, ATLAS - SW, x + 16, ATLAS)); rough.paste((255, round(sw['rough'] * 255), round(sw['metal'] * 255)), (x // 8, 126, x // 8 + 2, 128))
    for g in GEAR['meshes']:
        both, back = np.unique(np.c_[np.reshape(g['p'], (-1, 3)), np.round(np.reshape(g['n'], (-1, 3)), 2)], axis=0, return_inverse=True)
        o = len(P); PIECE += [1000 + g['c']] * len(both); P += both[:, :3].tolist(); N += both[:, 3:].tolist(); U += [[(g['c'] * 16 + 8) / ATLAS, 1 - 5 / ATLAS]] * len(both); I += (o + back.ravel()[g['i']]).tolist()
    print('gear:', sum(len(g['i']) for g in GEAR['meshes']) // 3, 'triangles')
FAR = light(0.034, I)
print(f'from a distance: {len(FAR) // 3} triangles')
turn = np.array([-1, 1, -1])        # face -z, like the simulator's own frame
P, N, U = np.array(P) * turn, np.array(N) * turn, np.array(U)
print(f'total: {len(I) // 3} triangles, {len(P)} vertices, {P[:, 1].max():.3f} m tall')

def webp(im, q):
    b = io.BytesIO(); im.save(b, 'WEBP', quality=q, method=6); return b.getvalue()
pics = [webp(atlas, 90), webp(normals, 88), webp(rough, 90)]
atlas.convert('RGB').save(OUT.with_suffix('.atlas.png')); normals.save(OUT.with_suffix('.normals.png'))
# positions as 16-bit steps of a hundredth of a millimetre or so, normals as bytes: a third of the size
lo, hi = P.min(0), P.max(0); mid, half = (lo + hi) / 2, (hi - lo).max() / 2
q = np.round((P - mid) / half * 32767).astype('<i2'); nb = np.round(N / np.maximum(np.linalg.norm(N, axis=1, keepdims=True), 1e-9) * 127).astype('i1'); ub = np.round(np.clip(U, 0, 1) * 65535).astype('<u2')
pad4 = lambda a: np.concatenate([a, np.zeros((len(a), 1), a.dtype)], 1)
blobs = [pad4(q).tobytes(), pad4(nb).tobytes(), ub.tobytes(), np.array(I, '<u2').tobytes(), np.array(FAR, '<u2').tobytes(), *pics]
views, data = [], b''
for i, b in enumerate(blobs):
    v = dict(buffer=0, byteOffset=len(data), byteLength=len(b))
    if i < 2: v.update(byteStride=8 if i == 0 else 4, target=34962)
    elif i == 2: v['target'] = 34962
    elif i < 5: v['target'] = 34963
    views.append(v); data += b + b'\0' * (-len(b) % 4)
tex = [dict(extensions=dict(EXT_texture_webp=dict(source=i))) for i in range(3)]
gltf = dict(
    asset=dict(version='2.0', generator='scripts/pilot/build.py', copyright='Body, clothes and textures: MakeHuman, CC0 1.0. Goggles, radio and pose: FPV Spotter'),
    extensionsUsed=['KHR_mesh_quantization', 'EXT_texture_webp'], extensionsRequired=['KHR_mesh_quantization', 'EXT_texture_webp'],
    scene=0, scenes=[dict(nodes=[0, 1])], nodes=[dict(name=n, mesh=i, translation=mid.tolist(), scale=[half] * 3) for i, n in enumerate(('pilot', 'pilot-far'))],
    meshes=[dict(primitives=[dict(attributes=dict(POSITION=0, NORMAL=1, TEXCOORD_0=2), indices=i, material=0)]) for i in (3, 4)],
    materials=[dict(name='pilot', alphaMode='MASK', alphaCutoff=0.5, doubleSided=True, normalTexture=dict(index=1, scale=0.8),
                    pbrMetallicRoughness=dict(baseColorTexture=dict(index=0), metallicRoughnessTexture=dict(index=2)))],
    textures=tex, images=[dict(mimeType='image/webp', bufferView=5 + i) for i in range(3)],
    accessors=[
        dict(bufferView=0, componentType=5122, normalized=True, count=len(P), type='VEC3', min=[int(x) for x in q.min(0)], max=[int(x) for x in q.max(0)]),
        dict(bufferView=1, componentType=5120, normalized=True, count=len(P), type='VEC3'),
        dict(bufferView=2, componentType=5123, normalized=True, count=len(P), type='VEC2'),
        dict(bufferView=3, componentType=5123, count=len(I), type='SCALAR'), dict(bufferView=4, componentType=5123, count=len(FAR), type='SCALAR')],
    bufferViews=views, buffers=[dict(byteLength=len(data))])
js = json.dumps(gltf, separators=(',', ':')).encode(); js += b' ' * (-len(js) % 4)
OUT.write_bytes(struct.pack('<III', 0x46546C67, 2, 12 + 8 + len(js) + 8 + len(data)) + struct.pack('<II', len(js), 0x4E4F534A) + js + struct.pack('<II', len(data), 0x004E4942) + data)
print(OUT, OUT.stat().st_size // 1024, 'KB; pictures', [len(p) // 1024 for p in pics])
