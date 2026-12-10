"""Procedural asset generator for the Lilac Arbor hero.

Writes into ../assets:
  atlas.jpg      1500x1312 sprite atlas (8 cols x 7 rows) on flat black,
                 every sprite stored UPSIDE DOWN (the canvas is mirrored in CSS)
  atlas.json     per-cell average colour + coverage (used for bokeh discs)
  terrain.png    100x129 pool map
  ray0..2.png    god-ray textures
  dust.png       dust mote
  ambient.wav    32 s seamless night-garden loop (encoded to mp3 by build)
"""
import json, math, os, wave
import numpy as np
from PIL import Image

OUT = os.path.join(os.path.dirname(__file__), "..", "assets")
os.makedirs(OUT, exist_ok=True)

ATLAS_W, ATLAS_H, COLS, ROWS = 1500, 1312, 8, 7
CELL_W, CELL_H = ATLAS_W / COLS, ATLAS_H / ROWS        # 187.5 x 187.43
SPR = 168                                               # ~90% of a cell
SS = 2                                                  # supersampling
S = SPR * SS


def hx(h):
    h = h.lstrip("#")
    return np.array([int(h[i:i + 2], 16) / 255 for i in (0, 2, 4)])


def mix(a, b, t):
    return a + (b - a) * t


class Canvas:
    """Premultiplied RGBA float canvas with anti-aliased primitives."""

    def __init__(self, n=S):
        self.n = n
        self.c = np.zeros((n, n, 3))
        self.a = np.zeros((n, n))

    def _box(self, cx, cy, r):
        x0, x1 = int(max(0, cx - r)), int(min(self.n, cx + r + 2))
        y0, y1 = int(max(0, cy - r)), int(min(self.n, cy + r + 2))
        if x0 >= x1 or y0 >= y1:
            return None
        yy, xx = np.mgrid[y0:y1, x0:x1].astype(float) + 0.5
        return x0, x1, y0, y1, xx, yy

    def _over(self, box, cov, col):
        x0, x1, y0, y1 = box[:4]
        cov = np.clip(cov, 0, 1)
        self.c[y0:y1, x0:x1] = self.c[y0:y1, x0:x1] * (1 - cov[..., None]) + col * cov[..., None]
        self.a[y0:y1, x0:x1] = self.a[y0:y1, x0:x1] * (1 - cov) + cov

    def ellipse(self, cx, cy, rx, ry, ang, c_in, c_out=None, alpha=1.0, gexp=1.5, soft=1.2):
        rx, ry = max(rx, 0.6), max(ry, 0.6)
        b = self._box(cx, cy, max(rx, ry) + soft + 1)
        if b is None:
            return
        xx, yy = b[4], b[5]
        dx, dy = xx - cx, yy - cy
        ca, sa = math.cos(ang), math.sin(ang)
        u = (dx * ca + dy * sa) / rx
        v = (-dx * sa + dy * ca) / ry
        d = np.sqrt(u * u + v * v)
        cov = np.clip((1 - d) * min(rx, ry) / soft + 0.5, 0, 1) * alpha
        if c_out is None:
            col = np.broadcast_to(c_in, d.shape + (3,))
        else:
            t = np.clip(d, 0, 1)[..., None] ** gexp
            col = c_in + (c_out - c_in) * t
        self._over(b, cov, col)

    def sphere(self, cx, cy, r, base, hi, dark, alpha=1.0):
        b = self._box(cx, cy, r + 2)
        if b is None:
            return
        xx, yy = b[4], b[5]
        nx, ny = (xx - cx) / r, (yy - cy) / r
        rr = nx * nx + ny * ny
        nz = np.sqrt(np.clip(1 - rr, 0, 1))
        L = np.array([-0.45, -0.55, 0.7]); L /= np.linalg.norm(L)
        dif = np.clip(nx * L[0] + ny * L[1] + nz * L[2], 0, 1)
        spec = np.clip(nx * L[0] + ny * L[1] + nz * L[2], 0, 1) ** 24
        col = dark + (base - dark) * dif[..., None] ** 0.8
        col = col + (hi - col) * (spec[..., None] * 0.9)
        rim = np.clip((np.sqrt(rr) - 0.75) / 0.25, 0, 1)[..., None]
        col = col * (1 - 0.35 * rim)
        cov = np.clip((1 - np.sqrt(rr)) * r / 1.2 + 0.5, 0, 1) * alpha
        self._over(b, cov, col)

    def stroke(self, pts, w0, w1, col, alpha=1.0):
        pts = np.asarray(pts, float)
        seg = np.linalg.norm(np.diff(pts, axis=0), axis=1)
        total = seg.sum() + 1e-6
        acc = 0
        for i in range(len(pts) - 1):
            n = max(2, int(seg[i] / 1.5))
            for k in range(n):
                t = k / n
                p = pts[i] + (pts[i + 1] - pts[i]) * t
                f = (acc + seg[i] * t) / total
                w = mix(w0, w1, f)
                self.ellipse(p[0], p[1], w, w, 0, col, alpha=alpha, soft=1.0)
            acc += seg[i]

    def result(self):
        """Downsample, return premultiplied RGB (i.e. composited over black) and alpha."""
        c = self.c.reshape(SPR, SS, SPR, SS, 3).mean(axis=(1, 3))
        a = self.a.reshape(SPR, SS, SPR, SS).mean(axis=(1, 3))
        return np.clip(c, 0, 1), np.clip(a, 0, 1)


def bezier(p0, p1, p2, n=24):
    t = np.linspace(0, 1, n)[:, None]
    return (1 - t) ** 2 * p0 + 2 * (1 - t) * t * p1 + t * t * p2


# ---------------------------------------------------------------- flowers
# All drawn HANGING (stem up, y grows downward); the atlas stores them flipped.

def wisteria(cv, rng, top, tip, x0=None, y0=None, length=None, width=None, scale=1.0, dense=1.0):
    n = cv.n
    x0 = n * 0.5 + rng.uniform(-14, 14) if x0 is None else x0
    y0 = n * 0.07 if y0 is None else y0
    L = (length or rng.uniform(0.74, 0.86) * n)
    W = (width or rng.uniform(0.26, 0.32) * n)
    bend = rng.uniform(-0.09, 0.09) * n
    stem = bezier(np.array([x0 - bend * 0.3, y0 - 10 * scale]), np.array([x0, y0]), np.array([x0, y0 + 8 * scale]), 6)
    cv.stroke(stem, 2.4 * scale, 1.6 * scale, hx("#4a2c44"))
    axis = lambda t: (x0 + bend * math.sin(t * math.pi * 0.9) * t, y0 + 6 * scale + L * t)
    count = int(240 * dense * scale)
    flor = []
    for _ in range(count):
        t = rng.uniform(0, 1) ** 1.15
        ax, ay = axis(t)
        w = W * (1 - 0.86 * t) ** 0.85 + 3 * scale
        lat = rng.normal(0, 0.42)
        lat = max(-1, min(1, lat))
        flor.append((rng.uniform(0, 1), t, ax + lat * w, ay + rng.uniform(-6, 6) * scale, lat))
    flor.sort(key=lambda f: f[0])           # random depth order
    for z, t, fx, fy, lat in flor:
        shade = 0.62 + 0.38 * math.cos(lat * math.pi / 2) + 0.12 * z
        col = mix(top, tip, t ** 0.8) * shade
        light = np.minimum(mix(col, np.ones(3), 0.42), 1)
        s = (1 - 0.62 * t) * scale * rng.uniform(0.85, 1.15)
        if t > 0.86:   # buds near the tip
            cv.ellipse(fx, fy, 4.5 * s + 2, 6 * s + 2.5, rng.uniform(-0.4, 0.4), light, col, gexp=1.2)
            continue
        ang = rng.uniform(-0.5, 0.5)
        # two wing petals + keel + lighter banner petal
        cv.ellipse(fx - 5.5 * s, fy + 1.5 * s, 7.5 * s, 6.0 * s, ang + 0.5, light, col * 0.9)
        cv.ellipse(fx + 5.5 * s, fy + 1.5 * s, 7.5 * s, 6.0 * s, ang - 0.5, light, col * 0.9)
        cv.ellipse(fx, fy - 4.5 * s, 9.5 * s, 6.0 * s, ang, mix(light, np.ones(3), 0.25), col, gexp=2.0)
        cv.ellipse(fx, fy + 3.0 * s, 3.2 * s, 2.6 * s, 0, np.minimum(light * 1.1, 1), alpha=0.85)


def blossom(cv, rng, cx, cy, R, deep, light, center=None, rot=None):
    rot = rng.uniform(0, 6.3) if rot is None else rot
    for k in range(5):
        a = rot + k * 2 * math.pi / 5 + rng.uniform(-0.12, 0.12)
        px, py = cx + math.cos(a) * R * 0.52, cy + math.sin(a) * R * 0.52
        cv.ellipse(px, py, R * 0.56, R * 0.43, a, deep, light, gexp=0.7)
        cv.ellipse(px + math.cos(a) * R * 0.18, py + math.sin(a) * R * 0.18, R * 0.24, R * 0.2, a,
                   np.minimum(light * 1.05 + 0.05, 1), alpha=0.5)
    cv.ellipse(cx, cy, R * 0.26, R * 0.26, 0, mix(deep, light, 0.3) * 0.75)
    cc = hx("#FFD8A8") if center is None else center
    for k in range(7):
        a = rng.uniform(0, 6.3); r = rng.uniform(0.08, 0.3) * R
        cv.ellipse(cx + math.cos(a) * r, cy + math.sin(a) * r, max(1.6, R * 0.06), max(1.6, R * 0.06), 0, cc)


def spray(cv, rng, deep, light, n_flowers=None, x0=None, y0=None, scale=1.0, center=None):
    n = cv.n
    x0 = n * rng.uniform(0.35, 0.65) if x0 is None else x0
    y0 = n * 0.06 if y0 is None else y0
    ex, ey = x0 + rng.uniform(-0.3, 0.3) * n * scale, y0 + rng.uniform(0.62, 0.8) * n * scale
    cx, cy = mix(x0, ex, 0.5) + rng.uniform(-0.25, 0.25) * n * scale, mix(y0, ey, 0.35)
    branch = bezier(np.array([x0, y0]), np.array([cx, cy]), np.array([ex, ey]), 30)
    cv.stroke(branch, 3.2 * scale, 1.2 * scale, hx("#3e2438"))
    nf = n_flowers or rng.integers(12, 17)
    items = []
    for i in range(nf):
        t = 0.12 + 0.88 * (i + rng.uniform(0, 0.6)) / nf
        idx = min(len(branch) - 1, int(t * (len(branch) - 1)))
        bx, by = branch[idx]
        off = rng.uniform(-1, 1) * 62 * scale
        fx, fy = bx + off, by + rng.uniform(-6, 22) * scale
        cv.stroke([[bx, by], [mix(bx, fx, 0.6), mix(by, fy, 0.3)], [fx, fy]], 1.3 * scale, 0.9 * scale, hx("#5a3048"))
        items.append((rng.uniform(), fx, fy, t))
    items.sort()
    for _, fx, fy, t in items:
        R = rng.uniform(22, 34) * scale * (1 - 0.25 * t)
        if rng.uniform() < 0.22:
            cv.ellipse(fx, fy, R * 0.32, R * 0.42, rng.uniform(-0.5, 0.5), light, deep, gexp=1.0)
        else:
            blossom(cv, rng, fx, fy, R, deep, light, center)


def grapes(cv, rng, x0=None, y0=None, scale=1.0):
    n = cv.n
    x0 = n * rng.uniform(0.44, 0.56) if x0 is None else x0
    y0 = n * 0.06 if y0 is None else y0
    cv.stroke([[x0 - 8 * scale, y0], [x0, y0 + 16 * scale], [x0 + 2 * scale, y0 + 30 * scale]], 3.0 * scale, 2.2 * scale, hx("#6a4030"))
    # curly tendril
    tx = [x0 + 6 * scale + math.cos(a) * (14 - a * 1.4) * scale for a in np.linspace(0, 9, 40)]
    ty = [y0 + 12 * scale + math.sin(a) * (14 - a * 1.4) * scale for a in np.linspace(0, 9, 40)]
    cv.stroke(np.stack([tx, ty], 1), 1.2 * scale, 0.6 * scale, hx("#8a5838"), alpha=0.8)
    rows = rng.integers(8, 10)
    r = rng.uniform(12, 14.5) * scale
    W = rng.uniform(0.26, 0.32) * n * scale
    berries = []
    for j in range(rows):
        t = j / (rows - 1)
        w = W * (0.78 + 0.32 * math.sin(math.pi * min(1, t * 1.8))) * (1 - 0.88 * t ** 1.5) + r * 0.3
        w *= rng.uniform(0.85, 1.1)
        y = y0 + 30 * scale + j * r * 1.55
        k = max(1, int(w * 2 / (r * 1.7)))
        for i in range(k):
            x = x0 + (i - (k - 1) / 2) * r * 1.75 + rng.uniform(-3, 3) * scale + math.sin(t * 3) * 6 * scale
            berries.append((rng.uniform(), x, y + rng.uniform(-3, 3) * scale, r * rng.uniform(0.88, 1.08)))
    berries.sort()
    pal = [(hx("#F0A060"), hx("#FFD8A8"), hx("#9a4c26")), (hx("#F5B070"), hx("#FFE6C4"), hx("#a85a30")),
           (hx("#E8925A"), hx("#FFD0A0"), hx("#8a4022"))]
    for z, x, y, rr in berries:
        b, h, d = pal[rng.integers(0, 3)]
        cv.sphere(x, y, rr, b * (0.85 + 0.25 * z), h, d)


LEAF_TINTS = [hx("#762648"), hx("#703E28"), hx("#4E2860")]


def vine_leaf(cv, rng, bx, by, R, ang, tint):
    """Five-lobed vine leaf, petiole at (bx,by), tip direction ang. Recoloured tint*(0.35+1.1*lum)."""
    b = cv._box(bx + math.cos(ang) * R, by + math.sin(ang) * R, R * 1.25)
    if b is None:
        return
    xx, yy = b[4], b[5]
    dx, dy = xx - bx, yy - by
    rho = np.sqrt(dx * dx + dy * dy)
    th = np.arctan2(dy, dx) - ang
    th = (th + math.pi) % (2 * math.pi) - math.pi            # 0 = toward tip
    lobes = 0.66 + 0.34 * np.abs(np.cos(th * 2.5)) ** 0.7
    serr = 1 + 0.035 * np.sin(th * 26)
    notch = np.clip((np.abs(th) - 0.0) / 0.5, 0, 1) * np.clip((math.pi - np.abs(th)) / 0.75, 0, 1)
    rmax = R * lobes * serr * (0.35 + 0.65 * np.clip(notch * 1.6, 0, 1))
    # offset centre: leaf body sits forward of the petiole
    cx_off = R * 0.62
    ddx, ddy = dx - math.cos(ang) * cx_off, dy - math.sin(ang) * cx_off
    rho2 = np.sqrt(ddx * ddx + ddy * ddy)
    th2 = (np.arctan2(ddy, ddx) - ang + math.pi) % (2 * math.pi) - math.pi
    lob2 = 0.6 + 0.4 * np.abs(np.cos(th2 * 2.5)) ** 0.6
    sinus = 1 - 0.55 * np.exp(-((np.abs(th2) - math.pi) / 0.32) ** 2)
    rlim = R * 0.75 * lob2 * sinus * (1 + 0.04 * np.sin(th2 * 22))
    cov = np.clip((rlim - rho2) / 1.4 + 0.5, 0, 1)
    # luminance: soft gradient + veins (darker) radiating from the leaf centre
    lum = 0.42 + 0.22 * np.clip(1 - rho2 / (R * 0.8), 0, 1) + rng.uniform(-0.05, 0.05)
    for va in (0, 1.25, -1.25, 2.35, -2.35):
        dang = np.abs(((th2 - va) + math.pi) % (2 * math.pi) - math.pi)
        vein = np.exp(-(dang * rho2 / 1.6) ** 2) * np.clip(rho2 / (R * 0.12), 0, 1)
        lum = lum + 0.22 * vein                          # veins catch light
    lum = np.clip(lum, 0, 1)
    col = tint[None, None, :] * (0.35 + 1.1 * lum)[..., None]
    col = np.clip(col * 1.25, 0, 1)
    cv._over(b, cov, col)
    del rho, th, lobes, serr, notch, rmax


def leaf_cluster(cv, rng, tint):
    n = cv.n
    x0, y0 = n * rng.uniform(0.4, 0.6), n * 0.08
    cv.stroke(bezier(np.array([x0 - 30, y0]), np.array([x0, y0 + 10]), np.array([x0 + 26, y0 + 4])), 2.4, 1.4, tint * 0.6)
    k = rng.integers(2, 4)
    for i in range(k):
        bx = x0 + rng.uniform(-40, 40)
        by = y0 + rng.uniform(4, 40)
        ang = math.pi / 2 + rng.uniform(-0.7, 0.7)          # hanging, tip down
        R = rng.uniform(0.34, 0.44) * n * (1 - 0.18 * i)
        t2 = mix(tint, LEAF_TINTS[rng.integers(0, 3)], 0.3)
        cv.stroke([[x0, y0 + 6], [bx, by]], 1.6, 1.2, t2 * 0.7)
        vine_leaf(cv, rng, bx, by, R, ang, t2)


def sparkle():
    """Warm sparkle: gaussian core (0.1 cell) + 0.35 halo at 3.2x radius."""
    yy, xx = np.mgrid[0:SPR, 0:SPR] + 0.5
    r = np.sqrt((xx - SPR / 2) ** 2 + (yy - SPR / 2) ** 2) / CELL_W
    core = np.exp(-(r / 0.1) ** 2 * 2.2)
    halo = 0.35 * np.exp(-(r / 0.32) ** 2 * 2.2)
    ang = np.arctan2(yy - SPR / 2, xx - SPR / 2)
    star = 0.25 * np.exp(-(r / 0.28) ** 2 * 3) * np.abs(np.cos(ang * 2)) ** 18
    I = np.clip(core + halo + star, 0, 1)
    col = hx("#FFC48C")[None, None, :] * I[..., None]
    col = np.where(I[..., None] > 0.85, mix(col, np.ones(3), (I[..., None] - 0.85) / 0.15 * 0.5), col)
    return np.clip(col, 0, 1), I


# ---------------------------------------------------------------- palette sets
LILAC = (hx("#9C7BE0"), hx("#DCC8FF"))
LILAC2 = (hx("#8E6CD8"), hx("#E6D6FF"))
VIOLET = (hx("#5A3AB8"), hx("#A98BF0"))
PINKS = [(hx("#D8466E"), hx("#FFC2DE")), (hx("#FF7FB0"), hx("#FFE2EF")),
         (hx("#C93A7C"), hx("#FFB3E0")), (hx("#E25A86"), hx("#FFD0D9"))]
WHITE = (hx("#E9C4D6"), hx("#FFF8FB"))


def make_sprite(row, col, rng):
    cv = Canvas()
    if row == 0:
        if col % 2 == 0:
            grapes(cv, rng)
        else:
            spray(cv, rng, *PINKS[col // 2 % 4])
    elif row == 1:
        spray(cv, rng, *PINKS[col % 4])
        if col % 3 == 0:
            spray(cv, rng, *PINKS[(col + 1) % 4], n_flowers=4, scale=0.7, x0=S * rng.uniform(0.2, 0.8))
    elif row == 2:
        wisteria(cv, rng, *(LILAC if col % 2 else LILAC2))
        if col % 3 == 1:
            wisteria(cv, rng, *LILAC, x0=S * (0.25 if col % 2 else 0.75), length=S * 0.55, width=S * 0.16, scale=0.75)
    elif row == 3:
        if col % 2 == 0:
            spray(cv, rng, *PINKS[col // 2 % 4])
        else:
            wisteria(cv, rng, *VIOLET)
    elif row == 4:
        wisteria(cv, rng, *(LILAC if col % 2 else VIOLET), x0=S * 0.36, length=S * 0.62, width=S * 0.17, scale=0.8)
        spray(cv, rng, *WHITE, n_flowers=4, x0=S * 0.66, scale=0.7, center=hx("#FFD8A8"))
        if col % 2 == 0:
            grapes(cv, rng, x0=S * 0.62, y0=S * 0.4, scale=0.55)
    elif row == 5:
        if col == 3:
            return sparkle()
        leaf_cluster(cv, rng, LEAF_TINTS[col % 3])
    elif row == 6:
        if col % 2 == 0:
            spray(cv, rng, *PINKS[col // 2 % 4])
        else:
            wisteria(cv, rng, *LILAC)
    return cv.result()


def build_atlas():
    atlas = np.zeros((ATLAS_H, ATLAS_W, 3))
    alpha = np.zeros((ATLAS_H, ATLAS_W))
    info = []
    for row in range(ROWS):
        for col in range(COLS):
            rng = np.random.default_rng(1000 + row * 31 + col * 7)
            rgb, a = make_sprite(row, col, rng)
            rgb, a = rgb[::-1], a[::-1]          # store upside down
            ox = int(round(col * CELL_W + (CELL_W - SPR) / 2))
            oy = int(round(row * CELL_H + (CELL_H - SPR) / 2))
            atlas[oy:oy + SPR, ox:ox + SPR] = np.maximum(atlas[oy:oy + SPR, ox:ox + SPR], rgb)
            alpha[oy:oy + SPR, ox:ox + SPR] = np.maximum(alpha[oy:oy + SPR, ox:ox + SPR], a)
            cov = a.mean()
            avg = (rgb.reshape(-1, 3).sum(0) / max(a.sum(), 1e-6)).clip(0, 1)
            info.append([round(float(v), 3) for v in avg] + [round(float(cov), 3)])
            print(f"cell r{row} c{col} cov={cov:.2f} avg={avg.round(2)}")
    img = Image.fromarray((atlas * 255 + 0.5).astype(np.uint8))
    img.save(os.path.join(OUT, "atlas.jpg"), quality=90, subsampling=0, optimize=True)
    img.save(os.path.join(OUT, "atlas_preview.png"))
    # straight-alpha RGBA: the shader gets true coverage instead of a luminance key,
    # which would leave dark outlines around every floret
    straight = np.where(alpha[..., None] > 1e-4, atlas / np.maximum(alpha[..., None], 1e-4), 0).clip(0, 1)
    rgba = np.dstack([straight, alpha])
    Image.fromarray((rgba * 255 + 0.5).astype(np.uint8), "RGBA").save(os.path.join(OUT, "atlas.png"), optimize=True)
    with open(os.path.join(OUT, "atlas.json"), "w") as f:
        json.dump(info, f)


# ---------------------------------------------------------------- terrain map
def value_noise(w, h, cells, rng):
    g = rng.uniform(0, 1, (cells[1] + 1, cells[0] + 1))
    im = Image.fromarray((g * 255).astype(np.uint8)).resize((w, h), Image.BICUBIC)
    return np.asarray(im, float) / 255


def build_terrain():
    rng = np.random.default_rng(7)
    W, H = 100, 129
    n0 = value_noise(W, H, (6, 8), rng) * 0.7 + value_noise(W, H, (14, 18), rng) * 0.3
    n1 = value_noise(W, H, (5, 6), rng) * 0.7 + value_noise(W, H, (12, 16), rng) * 0.3 + 0.1
    n2 = value_noise(W, H, (6, 7), rng) * 0.7 + value_noise(W, H, (13, 17), rng) * 0.3
    stack = np.stack([n0, n1, n2])
    pool = stack.argmax(0)
    mx = stack.max(0)
    cols = np.array([[216, 176, 88], [210, 190, 201], [152, 190, 190]])
    img = cols[pool]
    other = mx < 0.5
    img[other] = [58, 34, 40]
    Image.fromarray(img.astype(np.uint8)).save(os.path.join(OUT, "terrain.png"))
    frac = [(~other & (pool == i)).mean() for i in range(3)]
    print("terrain pools", [round(f, 2) for f in frac], "other", round(other.mean(), 2))


# ---------------------------------------------------------------- rays + dust
def blur1d(a, r, axis):
    for _ in range(3):
        c = np.cumsum(np.pad(a, [(r + 1, r) if i == axis else (0, 0) for i in range(a.ndim)], mode="wrap"), axis=axis)
        a = (np.take(c, range(2 * r + 1, c.shape[axis]), axis=axis) - np.take(c, range(0, c.shape[axis] - 2 * r - 1), axis=axis)) / (2 * r + 1)
    return a


def build_rays():
    for i in range(3):
        rng = np.random.default_rng(40 + i)
        W, H = 512, 256
        cols = np.zeros(W)
        for _ in range(9 + i * 3):
            x = rng.uniform(0, W); w = rng.uniform(4, 30); s = rng.uniform(0.3, 1)
            d = np.minimum(np.abs(np.arange(W) - x), W - np.abs(np.arange(W) - x))
            cols += s * np.exp(-(d / w) ** 2)
        cols = blur1d(cols, 3, 0)
        yy = np.linspace(0, 1, H)[:, None]
        img = cols[None, :] * (yy ** 1.4) * (1 - yy * 0.15)
        img = img / img.max()
        Image.fromarray((img * 255).astype(np.uint8)).save(os.path.join(OUT, f"ray{i}.png"))
    yy, xx = np.mgrid[0:64, 0:64] + 0.5
    r = np.sqrt((xx - 32) ** 2 + (yy - 32) ** 2) / 32
    d = np.clip(np.exp(-r * r * 3.2) - 0.04, 0, 1) / 0.96
    Image.fromarray((d * 255).astype(np.uint8)).save(os.path.join(OUT, "dust.png"))


# ---------------------------------------------------------------- ambient loop
def build_audio():
    SR, DUR = 44100, 32.0
    N = int(SR * DUR)
    t = np.arange(N) / SR
    q = lambda f: round(f * DUR) / DUR               # quantise so every partial loops seamlessly
    rng = np.random.default_rng(3)
    out = np.zeros((N, 2))

    def env_periodic(center, width):
        d = np.abs(((t - center) + DUR / 2) % DUR - DUR / 2)
        return np.clip(1 - (d / width), 0, 1) ** 2 * (3 - 2 * np.clip(1 - d / width, 0, 1))

    chords = [[110.0, 164.81, 220.0, 277.18, 329.63], [92.5, 138.59, 185.0, 220.0, 277.18],
              [123.47, 185.0, 246.94, 293.66, 369.99], [110.0, 164.81, 220.0, 277.18, 329.63]]
    for ci, chord in enumerate(chords):
        e = env_periodic(ci * 8 + 4, 7.0)
        for k, f in enumerate(chord):
            for ch, det in ((0, -0.09), (1, 0.09)):
                ff = q(f + det * (k + 1) * 0.5)
                ph = rng.uniform(0, 6.28)
                trem = 0.85 + 0.15 * np.sin(2 * np.pi * q(0.125 + k * 0.03) * t + ph)
                tone = np.sin(2 * np.pi * ff * t + ph) + 0.18 * np.sin(2 * np.pi * 2 * ff * t + ph)
                out[:, ch] += tone * e * trem * (0.05 / (1 + k * 0.35))

    # crickets: 3-pulse chirps, two individuals, panned
    for (fc, period, offs, pan, amp) in ((q(4380), 0.8, 0.13, 0.3, 0.012), (q(4730), 1.0, 0.57, 0.75, 0.009)):
        ph = (t - offs) % period
        pulses = np.zeros(N)
        for p in range(3):
            d = ph - p * 0.034
            pulses += np.where((d >= 0) & (d < 0.022), np.sin(np.pi * np.clip(d / 0.022, 0, 1)), 0)
        swell = 0.55 + 0.45 * np.sin(2 * np.pi * q(1 / 16) * t + pan * 4)
        sig = np.sin(2 * np.pi * fc * t) * pulses * swell * amp
        out[:, 0] += sig * (1 - pan)
        out[:, 1] += sig * pan

    # wind: circular FFT-filtered noise (loops seamlessly)
    for ch in range(2):
        nz = rng.normal(0, 1, N)
        F = np.fft.rfft(nz)
        f = np.fft.rfftfreq(N, 1 / SR)
        shape = np.exp(-((np.log((f + 1) / 420)) / 0.9) ** 2)
        w = np.fft.irfft(F * shape, N)
        w /= np.abs(w).max()
        swell = 0.5 + 0.5 * np.sin(2 * np.pi * q(1 / 32) * t + ch * 0.7)
        out[:, ch] += w * swell ** 2 * 0.05

    # soft distant chimes (pentatonic), tails wrap around the loop
    notes = [659.25, 739.99, 880.0, 987.77, 1108.73, 1318.5]
    for k in range(9):
        t0 = rng.uniform(0, DUR); f = q(notes[rng.integers(0, len(notes))])
        dt = (t - t0) % DUR
        e = np.exp(-dt * 1.4) * np.clip(dt / 0.004, 0, 1)
        sig = (np.sin(2 * np.pi * f * t) + 0.3 * np.sin(2 * np.pi * q(f * 2.76) * t)) * e * 0.035
        pan = rng.uniform(0.2, 0.8)
        out[:, 0] += sig * (1 - pan); out[:, 1] += sig * pan

    out /= np.abs(out).max() / 0.6
    # one extra second (periodic extension) so the decoder's priming never lands inside the loop
    ext = np.concatenate([out, out[:SR]])
    pcm = (ext * 32767).astype(np.int16)
    with wave.open(os.path.join(OUT, "ambient.wav"), "wb") as wf:
        wf.setnchannels(2); wf.setsampwidth(2); wf.setframerate(SR)
        wf.writeframes(pcm.tobytes())


if __name__ == "__main__":
    build_terrain()
    build_rays()
    build_audio()
    build_atlas()
    print("done")
