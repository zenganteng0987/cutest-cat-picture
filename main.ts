// Cutest Cat Picture Showdown — make.fun
// A program that draws one cute cat picture, procedurally, with no assets,
// no network and no files outside this repository. Writes /output/entry.png
// (1024x1024 PNG, deterministic: the same bytes on every run).
import { mkdirSync, writeFileSync } from "node:fs";
import { deflateSync } from "node:zlib";

const W = 1024;
const H = 1024;
const SS = 2; // supersample factor for smooth edges
const OUT_PATH = "/output/entry.png";

type RGBA = [number, number, number, number];
type Pt = [number, number];

function clamp(v: number, lo: number, hi: number): number {
  return v < lo ? lo : v > hi ? hi : v;
}

function mixColor(a: RGBA, b: RGBA, t: number): RGBA {
  return [
    Math.round(a[0] + (b[0] - a[0]) * t),
    Math.round(a[1] + (b[1] - a[1]) * t),
    Math.round(a[2] + (b[2] - a[2]) * t),
    Math.round(a[3] + (b[3] - a[3]) * t),
  ];
}

// Deterministic PRNG (mulberry32) — no unseeded randomness anywhere.
function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

// ---------- CRC32 ----------
const CRC_TABLE: Uint32Array = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    table[n] = c >>> 0;
  }
  return table;
})();

function crc32(buf: Buffer): number {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

function pngChunk(type: string, data: Buffer): Buffer {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length, 0);
  const td = Buffer.concat([Buffer.from(type, "ascii"), data]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(td), 0);
  return Buffer.concat([len, td, crc]);
}

function encodePNG(w: number, h: number, rgba: Uint8Array): Buffer {
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(w, 0);
  ihdr.writeUInt32BE(h, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 6; // colour type RGBA
  ihdr[10] = 0;
  ihdr[11] = 0;
  ihdr[12] = 0;
  const raw = Buffer.alloc(h * (1 + w * 4));
  for (let y = 0; y < h; y++) {
    const rowStart = y * (1 + w * 4);
    raw[rowStart] = 0; // filter: None
    raw.set(rgba.subarray(y * w * 4, (y + 1) * w * 4), rowStart + 1);
  }
  const idat = deflateSync(raw, { level: 9 });
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    pngChunk("IHDR", ihdr),
    pngChunk("IDAT", idat),
    pngChunk("IEND", Buffer.alloc(0)),
  ]);
}

// ---------- Canvas (drawn in 1024-space, supersampled internally) ----------
class Canvas {
  readonly w: number;
  readonly h: number;
  readonly s: number;
  readonly data: Uint8ClampedArray;

  constructor(w: number, h: number, s: number) {
    this.w = w * s;
    this.h = h * s;
    this.s = s;
    this.data = new Uint8ClampedArray(this.w * this.h * 4);
    for (let i = 3; i < this.data.length; i += 4) this.data[i] = 255;
  }

  // Source-over blend of one supersampled pixel.
  px(x: number, y: number, r: number, g: number, b: number, a: number): void {
    const ix = x | 0;
    const iy = y | 0;
    if (ix < 0 || iy < 0 || ix >= this.w || iy >= this.h) return;
    const i = (iy * this.w + ix) * 4;
    if (a >= 255) {
      this.data[i] = r;
      this.data[i + 1] = g;
      this.data[i + 2] = b;
      return;
    }
    if (a <= 0) return;
    const sa = a / 255;
    const da = 1 - sa;
    this.data[i] = r * sa + this.data[i] * da;
    this.data[i + 1] = g * sa + this.data[i + 1] * da;
    this.data[i + 2] = b * sa + this.data[i + 2] * da;
  }

  set(c: RGBA, x: number, y: number): void {
    this.px(x, y, c[0], c[1], c[2], c[3]);
  }

  vgrad(top: RGBA, bottom: RGBA): void {
    const s = this.s;
    for (let y = 0; y < this.h; y++) {
      const t = y / (this.h - 1);
      const c = mixColor(top, bottom, t);
      const row = y * this.w * 4;
      for (let x = 0; x < this.w; x++) {
        const i = row + x * 4;
        this.data[i] = c[0];
        this.data[i + 1] = c[1];
        this.data[i + 2] = c[2];
      }
    }
    void s;
  }

  rect(x0: number, y0: number, x1: number, y1: number, c: RGBA): void {
    const s = this.s;
    const xa = Math.max(0, Math.floor(Math.min(x0, x1) * s));
    const xb = Math.min(this.w - 1, Math.ceil(Math.max(x0, x1) * s));
    const ya = Math.max(0, Math.floor(Math.min(y0, y1) * s));
    const yb = Math.min(this.h - 1, Math.ceil(Math.max(y0, y1) * s));
    for (let y = ya; y <= yb; y++)
      for (let x = xa; x <= xb; x++) this.set(c, x, y);
  }

  circle(cx: number, cy: number, r: number, c: RGBA): void {
    const s = this.s;
    const xa = Math.max(0, Math.floor((cx - r) * s));
    const xb = Math.min(this.w - 1, Math.ceil((cx + r) * s));
    const ya = Math.max(0, Math.floor((cy - r) * s));
    const yb = Math.min(this.h - 1, Math.ceil((cy + r) * s));
    const r2 = r * r;
    for (let y = ya; y <= yb; y++) {
      const dy = y / s - cy;
      for (let x = xa; x <= xb; x++) {
        const dx = x / s - cx;
        if (dx * dx + dy * dy <= r2) this.set(c, x, y);
      }
    }
  }

  // Soft radial glow / shadow: alpha fades to 0 at the edge.
  softCircle(cx: number, cy: number, r: number, c: RGBA): void {
    const s = this.s;
    const xa = Math.max(0, Math.floor((cx - r) * s));
    const xb = Math.min(this.w - 1, Math.ceil((cx + r) * s));
    const ya = Math.max(0, Math.floor((cy - r) * s));
    const yb = Math.min(this.h - 1, Math.ceil((cy + r) * s));
    for (let y = ya; y <= yb; y++) {
      const dy = y / s - cy;
      for (let x = xa; x <= xb; x++) {
        const dx = x / s - cx;
        const d = Math.sqrt(dx * dx + dy * dy) / r;
        if (d >= 1) continue;
        const f = (1 - d) * (1 - d);
        this.px(x, y, c[0], c[1], c[2], c[3] * f);
      }
    }
  }

  ellipse(
    cx: number,
    cy: number,
    rx: number,
    ry: number,
    rotDeg: number,
    c: RGBA,
  ): void {
    const s = this.s;
    const rot = (rotDeg * Math.PI) / 180;
    const cos = Math.cos(rot);
    const sin = Math.sin(rot);
    const R = Math.max(rx, ry);
    const xa = Math.max(0, Math.floor((cx - R) * s));
    const xb = Math.min(this.w - 1, Math.ceil((cx + R) * s));
    const ya = Math.max(0, Math.floor((cy - R) * s));
    const yb = Math.min(this.h - 1, Math.ceil((cy + R) * s));
    for (let y = ya; y <= yb; y++) {
      const dy = y / s - cy;
      for (let x = xa; x <= xb; x++) {
        const dx = x / s - cx;
        const lx = dx * cos + dy * sin;
        const ly = -dx * sin + dy * cos;
        const t = (lx / rx) * (lx / rx) + (ly / ry) * (ly / ry);
        if (t <= 1) this.set(c, x, y);
      }
    }
  }

  // Soft ellipse (shadow / blush): alpha fades to 0 at the edge.
  softEllipse(
    cx: number,
    cy: number,
    rx: number,
    ry: number,
    rotDeg: number,
    c: RGBA,
  ): void {
    const s = this.s;
    const rot = (rotDeg * Math.PI) / 180;
    const cos = Math.cos(rot);
    const sin = Math.sin(rot);
    const R = Math.max(rx, ry);
    const xa = Math.max(0, Math.floor((cx - R) * s));
    const xb = Math.min(this.w - 1, Math.ceil((cx + R) * s));
    const ya = Math.max(0, Math.floor((cy - R) * s));
    const yb = Math.min(this.h - 1, Math.ceil((cy + R) * s));
    for (let y = ya; y <= yb; y++) {
      const dy = y / s - cy;
      for (let x = xa; x <= xb; x++) {
        const dx = x / s - cx;
        const lx = dx * cos + dy * sin;
        const ly = -dx * sin + dy * cos;
        const t = (lx / rx) * (lx / rx) + (ly / ry) * (ly / ry);
        if (t >= 1) continue;
        const f = (1 - t) * (1 - t);
        this.px(x, y, c[0], c[1], c[2], c[3] * f);
      }
    }
  }

  poly(pts: Pt[], c: RGBA): void {
    const s = this.s;
    const P = pts.map(([x, y]): Pt => [x * s, y * s]);
    let minY = Infinity;
    let maxY = -Infinity;
    for (const [, y] of P) {
      if (y < minY) minY = y;
      if (y > maxY) maxY = y;
    }
    const ya = Math.max(0, Math.floor(minY));
    const yb = Math.min(this.h - 1, Math.ceil(maxY));
    for (let y = ya; y <= yb; y++) {
      const xs: number[] = [];
      for (let i = 0; i < P.length; i++) {
        const [x1, y1] = P[i];
        const [x2, y2] = P[(i + 1) % P.length];
        if ((y1 <= y && y2 > y) || (y2 <= y && y1 > y)) {
          xs.push(x1 + ((y - y1) * (x2 - x1)) / (y2 - y1));
        }
      }
      xs.sort((a, b) => a - b);
      for (let k = 0; k + 1 < xs.length; k += 2) {
        const xa = Math.max(0, Math.ceil(xs[k]));
        const xb = Math.min(this.w - 1, Math.floor(xs[k + 1]));
        for (let x = xa; x <= xb; x++) this.set(c, x, y);
      }
    }
  }

  // Thick line with round caps.
  line(x1: number, y1: number, x2: number, y2: number, wd: number, c: RGBA): void {
    const s = this.s;
    const r = wd / 2;
    const xa = Math.max(0, Math.floor((Math.min(x1, x2) - r) * s));
    const xb = Math.min(this.w - 1, Math.ceil((Math.max(x1, x2) + r) * s));
    const ya = Math.max(0, Math.floor((Math.min(y1, y2) - r) * s));
    const yb = Math.min(this.h - 1, Math.ceil((Math.max(y1, y2) + r) * s));
    const dx = x2 - x1;
    const dy = y2 - y1;
    const len2 = dx * dx + dy * dy;
    for (let y = ya; y <= yb; y++) {
      const uy = y / s;
      for (let x = xa; x <= xb; x++) {
        const ux = x / s;
        let t = len2 === 0 ? 0 : ((ux - x1) * dx + (uy - y1) * dy) / len2;
        t = clamp(t, 0, 1);
        const px2 = x1 + t * dx - ux;
        const py2 = y1 + t * dy - uy;
        if (px2 * px2 + py2 * py2 <= r * r) this.set(c, x, y);
      }
    }
  }

  // Quadratic bezier stroke, sampled into short line segments.
  curve(p0: Pt, p1: Pt, p2: Pt, wd: number, c: RGBA): void {
    const N = 24;
    let prev: Pt = p0;
    for (let i = 1; i <= N; i++) {
      const t = i / N;
      const mt = 1 - t;
      const x = mt * mt * p0[0] + 2 * mt * t * p1[0] + t * t * p2[0];
      const y = mt * mt * p0[1] + 2 * mt * t * p1[1] + t * t * p2[1];
      this.line(prev[0], prev[1], x, y, wd, c);
      prev = [x, y];
    }
  }

  // Tapering tail / stroke along a quadratic bezier: circles of shrinking radius.
  taperCurve(p0: Pt, p1: Pt, p2: Pt, r0: number, r1: number, c: RGBA): void {
    const N = 40;
    for (let i = 0; i <= N; i++) {
      const t = i / N;
      const mt = 1 - t;
      const x = mt * mt * p0[0] + 2 * mt * t * p1[0] + t * t * p2[0];
      const y = mt * mt * p0[1] + 2 * mt * t * p1[1] + t * t * p2[1];
      this.circle(x, y, r0 + (r1 - r0) * t, c);
    }
  }

  downsample(): Uint8Array {
    const out = new Uint8Array(W * H * 4);
    for (let y = 0; y < H; y++) {
      for (let x = 0; x < W; x++) {
        let r = 0;
        let g = 0;
        let b = 0;
        for (let dy = 0; dy < SS; dy++) {
          for (let dx = 0; dx < SS; dx++) {
            const i = ((y * SS + dy) * this.w + (x * SS + dx)) * 4;
            r += this.data[i];
            g += this.data[i + 1];
            b += this.data[i + 2];
          }
        }
        const o = (y * W + x) * 4;
        const n = SS * SS;
        out[o] = Math.round(r / n);
        out[o + 1] = Math.round(g / n);
        out[o + 2] = Math.round(b / n);
        out[o + 3] = 255;
      }
    }
    return out;
  }
}

// ---------- Palette ----------
const FUR: RGBA = [232, 154, 74, 255];
const FUR_DARK: RGBA = [198, 118, 40, 255];
const FUR_LIGHT: RGBA = [245, 188, 120, 255];
const CREAM: RGBA = [253, 240, 216, 255];
const CREAM_DARK: RGBA = [244, 224, 192, 255];
const NOSE_PINK: RGBA = [232, 122, 138, 255];
const INNER_EAR: RGBA = [242, 160, 168, 255];
const EYE_AMBER: RGBA = [216, 138, 32, 255];
const EYE_AMBER_LIGHT: RGBA = [240, 176, 64, 255];
const PUPIL: RGBA = [36, 22, 8, 255];
const OUTLINE: RGBA = [122, 74, 48, 255];
const WHISKER: RGBA = [107, 74, 46, 200];
const BLUSH: RGBA = [242, 160, 160, 90];
const WHITE: RGBA = [255, 255, 255, 255];

// ---------- Shared cat parts (drawn in 1024-space) ----------

// Ears: outer fur ellipse + inner pink, slightly tilted outwards.
function drawEars(cv: Canvas, cx: number, cy: number, spread: number): void {
  cv.ellipse(cx - spread, cy, 58, 86, -20, FUR);
  cv.ellipse(cx + spread, cy, 58, 86, 20, FUR);
  cv.ellipse(cx - spread + 6, cy + 14, 32, 54, -20, INNER_EAR);
  cv.ellipse(cx + spread - 6, cy + 14, 32, 54, 20, INNER_EAR);
}

// Forehead stripes: three short vertical strokes.
function drawForeheadStripes(cv: Canvas, cx: number, topY: number): void {
  cv.line(cx - 44, topY + 6, cx - 40, topY + 48, 15, FUR_DARK);
  cv.line(cx, topY, cx, topY + 54, 16, FUR_DARK);
  cv.line(cx + 44, topY + 6, cx + 40, topY + 48, 15, FUR_DARK);
}

// Big round amber eyes with tall pupils and two highlights.
function drawOpenEyes(cv: Canvas, eyeY: number, ex: number): void {
  for (const sgn of [-1, 1]) {
    const cx = 512 + sgn * ex;
    cv.circle(cx, eyeY, 47, [90, 52, 30, 160]); // soft rim
    cv.circle(cx, eyeY, 44, EYE_AMBER);
    cv.circle(cx - 8, eyeY - 10, 30, EYE_AMBER_LIGHT);
    cv.ellipse(cx, eyeY, 15, 30, 0, PUPIL);
    cv.circle(cx - 15, eyeY - 16, 11, WHITE);
    cv.circle(cx + 13, eyeY + 13, 5, WHITE);
  }
}

function drawNose(cv: Canvas, cx: number, cy: number, scale: number): void {
  cv.poly(
    [
      [cx - 24 * scale, cy - 8 * scale],
      [cx + 24 * scale, cy - 8 * scale],
      [cx, cy + 20 * scale],
    ],
    NOSE_PINK,
  );
  cv.circle(cx - 8 * scale, cy - 2 * scale, 5 * scale, [255, 170, 180, 220]);
}

function drawMouthSmall(cv: Canvas, cx: number, cy: number): void {
  cv.curve([cx, cy], [cx - 8, cy + 14], [cx - 24, cy + 6], 5, OUTLINE);
  cv.curve([cx, cy], [cx + 8, cy + 14], [cx + 24, cy + 6], 5, OUTLINE);
}

function drawBlush(cv: Canvas, cy: number, ex: number): void {
  cv.softEllipse(512 - ex, cy, 36, 20, 0, BLUSH);
  cv.softEllipse(512 + ex, cy, 36, 20, 0, BLUSH);
}

function drawWhiskers(cv: Canvas, my: number, side: 1 | -1, spread: number): void {
  const x0 = 512 + side * spread;
  cv.curve([x0, my - 14], [x0 + side * 55, my - 30], [x0 + side * 105, my - 26], 4, WHISKER);
  cv.curve([x0, my + 2], [x0 + side * 58, my + 2], [x0 + side * 108, my + 8], 4, WHISKER);
  cv.curve([x0, my + 18], [x0 + side * 55, my + 34], [x0 + side * 100, my + 44], 4, WHISKER);
}

// ---------- Scene A: kitten peeking out of a cardboard box ----------
// Big eyes, warm light, paws draped over the box edge, tail curling up.
function sceneA(cv: Canvas): void {
  cv.vgrad([255, 231, 194, 255], [243, 196, 141, 255]);
  cv.softCircle(310, 210, 430, [255, 244, 214, 110]);

  // Floor shadow under the box.
  cv.softEllipse(512, 908, 300, 32, 0, [120, 70, 30, 70]);

  // Cardboard box: back interior, flaps, front face.
  cv.rect(300, 596, 724, 648, [122, 74, 34, 255]); // dark opening
  cv.poly([[262, 648], [312, 600], [252, 536], [204, 612]], [217, 156, 94, 255]); // left flap
  cv.poly([[762, 648], [712, 600], [772, 536], [820, 612]], [217, 156, 94, 255]); // right flap
  cv.line(262, 648, 312, 600, 5, [176, 118, 60, 255]);
  cv.line(762, 648, 712, 600, 5, [176, 118, 60, 255]);
  cv.rect(262, 648, 762, 908, [207, 143, 79, 255]); // front face
  cv.rect(262, 648, 762, 690, [216, 154, 92, 255]); // top band, lighter
  cv.rect(700, 648, 762, 908, [186, 124, 64, 255]); // right side shade
  cv.line(262, 648, 762, 648, 6, [169, 111, 53, 255]); // top edge
  cv.rect(500, 648, 526, 908, [181, 122, 62, 220]); // tape strip
  // Small heart doodle on the box front.
  cv.circle(497, 786, 15, [217, 106, 79, 255]);
  cv.circle(527, 786, 15, [217, 106, 79, 255]);
  cv.poly([[482, 792], [542, 792], [512, 826]], [217, 106, 79, 255]);

  // Tail curling up out of the box, right side, with a darker tip.
  cv.taperCurve([742, 770], [862, 700], [846, 516], 27, 13, FUR);
  cv.circle(846, 516, 13, FUR_DARK);

  // Chest peeking above the box top edge.
  cv.ellipse(512, 668, 150, 92, 0, CREAM);

  // Head.
  cv.ellipse(512, 452, 178, 162, 0, FUR);
  drawEars(cv, 512, 316, 120);
  drawForeheadStripes(cv, 512, 306);
  // Warm light on top of the head.
  cv.softEllipse(512, 330, 120, 42, 0, [255, 220, 170, 70]);
  // Cheek stripes.
  cv.line(352, 452, 384, 486, 12, FUR_DARK);
  cv.line(672, 452, 640, 486, 12, FUR_DARK);
  cv.line(356, 500, 386, 522, 11, FUR_DARK);
  cv.line(668, 500, 638, 522, 11, FUR_DARK);
  // Muzzle, nose, mouth.
  cv.ellipse(512, 528, 108, 72, 0, CREAM);
  drawNose(cv, 512, 506, 1);
  drawMouthSmall(cv, 512, 530);
  drawOpenEyes(cv, 448, 64);
  drawBlush(cv, 528, 114);
  drawWhiskers(cv, 528, -1, 92);
  drawWhiskers(cv, 528, 1, 92);

  // Front paws draped over the box edge.
  cv.ellipse(412, 656, 58, 42, -8, FUR);
  cv.ellipse(612, 656, 58, 42, 8, FUR);
  cv.ellipse(412, 662, 44, 26, -8, CREAM_DARK);
  cv.ellipse(612, 662, 44, 26, 8, CREAM_DARK);
  cv.line(398, 668, 398, 690, 5, FUR_DARK);
  cv.line(414, 672, 414, 692, 5, FUR_DARK);
  cv.line(610, 672, 610, 692, 5, FUR_DARK);
  cv.line(626, 668, 626, 690, 5, FUR_DARK);
}

// ---------- Main ----------
function main(): void {
  const cv = new Canvas(W, H, SS);
  sceneA(cv);
  const rgba = cv.downsample();
  const png = encodePNG(W, H, rgba);
  mkdirSync("/output", { recursive: true });
  writeFileSync(OUT_PATH, png);
  console.log(`wrote ${OUT_PATH} (${png.length} bytes)`);
}

main();
