// シェア画像用の文字ビットマップ（src/glyphs.bin / src/glyphs.json）を作る。
// data.json の項目名が変わったら実行する：
//   node scripts/build-glyphs.mjs <ZenKakuGothicNew-Bold.ttf> <ZenKakuGothicNew-Black.ttf>
// フォント：Zen Kaku Gothic New（SIL Open Font License）。Playwright の Chromium で描画する。
import { readFileSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
const { chromium } = createRequire(import.meta.url)("playwright"); // 開発時のみ使用

const [bold, black] = process.argv.slice(2);
if (!bold || !black) { console.error("usage: node scripts/build-glyphs.mjs <Bold.ttf> <Black.ttf>"); process.exit(1); }
const root = new URL("..", import.meta.url);
const data = JSON.parse(readFileSync(new URL("public/data.json", root), "utf8"));

const ascii = Array.from({ length: 95 }, (_, i) => String.fromCharCode(32 + i)).join("");
let dataChars = data.fiscalYear;
for (const s of data.spend) { dataChars += s.p; for (const c of s.c) dataChars += c[3]; }
for (const t of data.tax) dataChars += t.p;
const common = ascii + "兆億円・、（）…ほか件まだなしあなたも評価しよう令和年度国の予算使い道税金わたしの種類";
const uniq = s => [...new Set(s)].join("");
// 用途ごとの書体・大きさと、含める文字
const STYLES = {
  title: { font: "900 56px ZK", chars: uniq("税金の使い道、わたしの評価" + common) },
  label: { font: "900 34px ZK", chars: uniq("GoodBad0123456789件 ") , icons: true },
  name: { font: "700 28px ZK", chars: uniq(common + dataChars) },
  meta: { font: "700 21px ZK", chars: uniq(common + dataChars) },
};
const ICONS = { // 親指アイコン（public/index.html の sprite と同じ形）
  "": "M1 21h4V9H1v12zm22-11c0-1.1-.9-2-2-2h-6.31l.95-4.57.03-.32c0-.41-.17-.79-.44-1.06L14.17 1 7.59 7.59C7.22 7.95 7 8.45 7 9v10c0 1.1.9 2 2 2h9c.83 0 1.54-.5 1.84-1.22l3.02-7.05c.09-.23.14-.47.14-.73v-2z",
  "": "M15 3H6c-.83 0-1.54.5-1.84 1.22l-3.02 7.05c-.09.23-.14.47-.14.73v2c0 1.1.9 2 2 2h6.31l-.95 4.57-.03.32c0 .41.17.79.44 1.06L9.83 23l6.59-6.59c.36-.36.58-.86.58-1.41V5c0-1.1-.9-2-2-2zm4 0v12h4V3h-4z",
};

const browser = await chromium.launch();
const page = await browser.newPage();
const out = await page.evaluate(async ({ fonts, STYLES, ICONS }) => {
  const toBuf = b64 => Uint8Array.from(atob(b64), c => c.charCodeAt(0)).buffer;
  for (const [w, b64] of fonts) { const f = new FontFace("ZK", toBuf(b64), { weight: w }); await f.load(); document.fonts.add(f); }
  const res = {};
  for (const [name, st] of Object.entries(STYLES)) {
    const size = +st.font.match(/(\d+)px/)[1], S = size * 2, base = Math.round(size * 1.4);
    const cv = new OffscreenCanvas(S, S), ctx = cv.getContext("2d", { willReadFrequently: true });
    const glyphs = {}, bytes = [];
    const chars = [...st.chars].concat(st.icons ? Object.keys(ICONS) : []);
    for (const ch of chars) {
      ctx.clearRect(0, 0, S, S); ctx.fillStyle = "#000";
      let adv;
      if (ICONS[ch]) {
        const k = size * 0.9 / 24; ctx.save(); ctx.translate(4, base - size * 0.82); ctx.scale(k, k); ctx.fill(new Path2D(ICONS[ch])); ctx.restore(); adv = size * 0.9 + 4;
      } else { ctx.font = st.font; ctx.fillText(ch, 4, base); adv = ctx.measureText(ch).width; }
      const img = ctx.getImageData(0, 0, S, S).data;
      let x0 = S, y0 = S, x1 = -1, y1 = -1;
      for (let y = 0; y < S; y++) for (let x = 0; x < S; x++) if (img[(y * S + x) * 4 + 3] > 8) { if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; if (y > y1) y1 = y; }
      if (x1 < 0) { glyphs[ch] = [Math.round(adv * 10) / 10, 0, 0, 0, 0, 0]; continue; }
      const w = x1 - x0 + 1, h = y1 - y0 + 1, off = bytes.length;
      for (let y = y0; y <= y1; y++) for (let x = x0; x <= x1; x++) bytes.push(Math.round(img[(y * S + x) * 4 + 3] / 17)); // 0..15
      glyphs[ch] = [Math.round(adv * 10) / 10, x0 - 4, y0 - base, w, h, off];
    }
    res[name] = { size, glyphs, bytes };
  }
  return res;
}, { fonts: [[700, readFileSync(bold).toString("base64")], [900, readFileSync(black).toString("base64")]], STYLES, ICONS });
await browser.close();

// すべての用途の bytes を1つのバイナリにまとめる
const meta = {}, parts = []; let pos = 0;
for (const [name, st] of Object.entries(out)) {
  for (const g of Object.values(st.glyphs)) g[5] += pos;
  meta[name] = { size: st.size, glyphs: st.glyphs };
  parts.push(Uint8Array.from(st.bytes)); pos += st.bytes.length;
}
const bin = new Uint8Array(pos); let p = 0; for (const a of parts) { bin.set(a, p); p += a.length; }
writeFileSync(new URL("src/glyphs.bin", root), bin);
writeFileSync(new URL("src/glyphs.json", root), JSON.stringify(meta));
console.log("glyphs.bin", bin.length, "bytes;", Object.entries(meta).map(([k, v]) => k + ":" + Object.keys(v.glyphs).length).join(" "));
