// 投票結果のシェア画像（1200×630 PNG）を Worker 内で描く。
// 外部ライブラリや WASM を使わず、あらかじめ作った文字ビットマップ（glyphs.bin）を
// パレット画像に並べて PNG にするので、CPU 時間は数ミリ秒で済む。
import G from "./glyphs.json";
import GB from "./glyphs.bin";

const BIN = new Uint8Array(GB);
const W = 1200, H = 630;
const C = { bg: "#ffffff", ink: "#101418", soft: "#5b6570", line: "#e3e6ea", hi: "#ffd84a", good: "#1d7a4a", bad: "#c8372a", goodBg: "#e9f5ee", badBg: "#fcecea" };
const rgb = h => [1, 3, 5].map(i => parseInt(h.slice(i, i + 2), 16));

class Canvas {
  constructor() { this.px = new Uint8Array(W * H); this.pal = []; this.keys = new Map(); this.px.fill(this.color(C.bg)); }
  // fg を bg の上に level/15 の濃さで重ねた色のパレット番号
  color(fg, bg = fg, level = 15) {
    const k = fg + bg + level; let i = this.keys.get(k);
    if (i === undefined) {
      const a = rgb(fg), b = rgb(bg), t = level / 15;
      i = this.pal.length; if (i > 255) return 0;
      this.pal.push(a.map((v, j) => Math.round(v * t + b[j] * (1 - t)))); this.keys.set(k, i);
    }
    return i;
  }
  rect(x, y, w, h, fill, bg = C.bg, r = 0) {
    x = Math.round(x); y = Math.round(y); w = Math.round(w); h = Math.round(h);
    const solid = this.color(fill), cov = corner(r);
    for (let yy = 0; yy < h; yy++) {
      const row = (y + yy) * W + x, cy = yy < r ? yy : yy >= h - r ? h - 1 - yy : -1;
      if (cy < 0) { this.px.fill(solid, row, row + w); continue; }
      this.px.fill(solid, row + r, row + w - r);
      // 角丸：縁はあらかじめ計算した被覆率で背景と混ぜる
      for (let xx = 0; xx < r; xx++) {
        const lv = cov[cy * r + xx]; if (!lv) continue;
        const col = lv === 15 ? solid : this.color(fill, bg, lv);
        this.px[row + xx] = col; this.px[row + w - 1 - xx] = col;
      }
    }
  }
  measure(s, style) { const g = G[style].glyphs; let w = 0; for (const ch of s) w += (g[ch] || g["・"] || [0])[0]; return w; }
  // 幅に収まらなければ末尾を … にする
  fit(s, style, max) {
    if (this.measure(s, style) <= max) return s;
    const a = [...s]; while (a.length && this.measure(a.join("") + "…", style) > max) a.pop();
    return a.join("") + "…";
  }
  text(s, x, y, style, fg, bg = C.bg, align = "left") {
    const g = G[style].glyphs;
    if (align !== "left") x -= this.measure(s, style) / (align === "right" ? 1 : 2);
    const lv = []; for (let l = 0; l < 16; l++) lv.push(l ? this.color(fg, bg, l) : -1);
    for (const ch of s) {
      const m = g[ch]; if (!m) { x += G[style].size; continue; } // 未知の文字は空白にする
      const [adv, ox, oy, w, h, off] = m, bx = Math.round(x + ox), by = Math.round(y + oy);
      for (let yy = 0; yy < h; yy++) {
        const py = by + yy; if (py < 0 || py >= H) continue;
        for (let xx = 0; xx < w; xx++) { const a = BIN[off + yy * w + xx], px = bx + xx; if (a && px >= 0 && px < W) this.px[py * W + px] = lv[a]; }
      }
      x += adv;
    }
    return x;
  }
  async png() {
    const raw = new Uint8Array((W + 1) * H);
    for (let y = 0; y < H; y++) raw.set(this.px.subarray(y * W, y * W + W), y * (W + 1) + 1);
    const z = new Uint8Array(await new Response(new Blob([raw]).stream().pipeThrough(new CompressionStream("deflate"))).arrayBuffer());
    const plte = new Uint8Array(this.pal.length * 3); this.pal.forEach((c, i) => plte.set(c, i * 3));
    const ihdr = new Uint8Array(13), dv = new DataView(ihdr.buffer);
    dv.setUint32(0, W); dv.setUint32(4, H); ihdr.set([8, 3, 0, 0, 0], 8);
    return concat([Uint8Array.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk("IHDR", ihdr), chunk("PLTE", plte), chunk("IDAT", z), chunk("IEND", new Uint8Array(0))]);
  }
}
const CORNERS = new Map();
// 半径 r の角の被覆率（0..15）。4×4 サンプリング
function corner(r) {
  if (!r) return null;
  let t = CORNERS.get(r); if (t) return t;
  t = new Uint8Array(r * r);
  for (let y = 0; y < r; y++) for (let x = 0; x < r; x++) {
    let n = 0; for (let i = 0; i < 4; i++) for (let j = 0; j < 4; j++) { const dx = x + (i + .5) / 4 - r, dy = y + (j + .5) / 4 - r; if (dx * dx + dy * dy <= r * r) n++; }
    t[y * r + x] = Math.round(n / 16 * 15);
  }
  CORNERS.set(r, t); return t;
}
const CRC = new Uint32Array(256).map((_, n) => { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; return c; });
function crc(buf) { let c = 0xffffffff; for (let i = 0; i < buf.length; i++) c = CRC[(c ^ buf[i]) & 255] ^ (c >>> 8); return (c ^ 0xffffffff) >>> 0; }
function chunk(type, data) {
  const out = new Uint8Array(12 + data.length), dv = new DataView(out.buffer);
  dv.setUint32(0, data.length); out.set([...type].map(c => c.charCodeAt(0)), 4); out.set(data, 8);
  dv.setUint32(8 + data.length, crc(out.subarray(4, 8 + data.length)));
  return out;
}
function concat(arr) { const out = new Uint8Array(arr.reduce((n, a) => n + a.length, 0)); let p = 0; for (const a of arr) { out.set(a, p); p += a.length; } return out; }

const cho = v => v >= 10000 ? (v / 10000).toFixed(1) + "兆円" : Math.round(v).toLocaleString() + "億円";

// items: [{name, parent, v, vote}]  vote は 1 / -1
export async function renderCard({ items, fiscalYear, total, host }) {
  const c = new Canvas();
  const good = items.filter(i => i.vote === 1).sort((a, b) => b.v - a.v);
  const bad = items.filter(i => i.vote === -1).sort((a, b) => b.v - a.v);

  // 見出し
  c.text("RATETHETAX", 64, 62, "meta", C.ink);
  c.text(`${fiscalYear} 国の予算 ${cho(total)}`, 1136, 62, "meta", C.soft, C.bg, "right");
  const title = "税金の使い道、わたしの評価";
  const tw = c.measure(title, "title");
  c.rect(52, 86, tw + 28, 78, C.hi, C.bg, 10);
  c.text(title, 66, 145, "title", C.ink, C.hi);

  // Good / Bad の割合バー
  const n = good.length + bad.length, gw = n ? Math.round(1072 * good.length / n) : 536;
  c.text(` Good ${good.length}件`, 64, 222, "label", C.good);
  c.text(`Bad ${bad.length}件 `, 1136, 222, "label", C.bad, C.bg, "right");
  c.rect(64, 238, 1072, 18, C.line, C.bg, 9);
  if (gw > 0) c.rect(64, 238, gw, 18, C.good, C.line, 9);
  if (gw < 1072) c.rect(64 + gw, 238, 1072 - gw, 18, C.bad, C.line, 9);
  if (gw > 0 && gw < 1072) c.rect(64 + gw - 1, 238, 3, 18, C.bg);

  // 2列の一覧
  const col = (list, x, fg, bg) => {
    c.rect(x, 280, 524, 268, bg, C.bg, 16);
    const MAX = 5, shown = list.length > MAX ? list.slice(0, MAX - 1) : list;
    let y = 326;
    if (!list.length) c.text("まだなし", x + 28, y, "name", C.soft, bg);
    for (const it of shown) {
      const amt = cho(it.v), aw = c.measure(amt, "meta");
      c.rect(x + 26, y - 17, 8, 8, fg, bg, 4);
      const nm = c.fit(it.name, "name", 524 - 76 - aw - 24);
      const ex = c.text(nm, x + 46, y, "name", C.ink, bg);
      // 内訳の項目は、収まるときだけ親の分類を小さく添える（例：船（国の守り））
      const sub = it.parent ? `（${it.parent}）` : "";
      if (sub && ex + 4 + c.measure(sub, "meta") <= x + 524 - 28 - aw - 16) c.text(sub, ex + 4, y, "meta", C.soft, bg);
      c.text(amt, x + 524 - 28, y, "meta", C.soft, bg, "right");
      y += 48;
    }
    if (list.length > shown.length) c.text(`ほか${list.length - shown.length}件`, x + 46, y, "name", C.soft, bg);
  };
  col(good, 64, C.good, C.goodBg);
  col(bad, 612, C.bad, C.badBg);

  c.text("あなたも評価しよう", 64, 598, "meta", C.ink);
  c.text(host, 1136, 598, "meta", C.soft, C.bg, "right");
  return c.png();
}
