import data from "../public/data.json";
import { renderCard } from "./card.js";

// 投票できる項目IDの許可リスト（data.json から生成）。これ以外は受け付けない
const ITEMS = new Set();
for (const s of data.spend) { ITEMS.add(s.id); for (const c of s.c) ITEMS.add(s.id + "__" + c[0]); }
for (const t of data.tax) ITEMS.add(t.id);

const LIMITS = {
  newVotersPerIpPerDay: 30,   // 同じアクセス元が1日に作れる投票者IDの数
  writesPerVoterPerHour: 300, // 1人あたりの投票操作（押し直し含む）
  writesPerIpPerHour: 1500,   // 同じアクセス元からの投票操作
};
const TALLY_CACHE_SEC = 10;
const COOKIE = "rtt_vid";
const enc = new TextEncoder();

const json = (obj, status = 200, extra = {}) =>
  new Response(JSON.stringify(obj), { status, headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store", ...extra } });

const b64u = (buf) => btoa(String.fromCharCode(...new Uint8Array(buf))).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");

async function hmac(secret, msg) {
  const key = await crypto.subtle.importKey("raw", enc.encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  return b64u(await crypto.subtle.sign("HMAC", key, enc.encode(msg)));
}
function safeEq(a, b) {
  if (a.length !== b.length) return false;
  let r = 0; for (let i = 0; i < a.length; i++) r |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return r === 0;
}
async function readVid(req, env) {
  const m = (req.headers.get("cookie") || "").match(/(?:^|;\s*)rtt_vid=([A-Za-z0-9_-]{22})\.([A-Za-z0-9_-]{43})/);
  if (!m) return null;
  return safeEq(await hmac(env.SECRET, m[1]), m[2]) ? m[1] : null;
}
async function ipHash(req, env) {
  const ip = req.headers.get("cf-connecting-ip") || "unknown";
  const day = new Date().toISOString().slice(0, 10);
  return (await hmac(env.SECRET, "ip|" + day + "|" + ip)).slice(0, 22);
}
// 固定ウィンドウのカウンター。上限を超えたら false
async function hit(env, key, limit, windowSec) {
  const now = Math.floor(Date.now() / 1000), exp = now - (now % windowSec) + windowSec;
  const row = await env.DB.prepare(
    "INSERT INTO rl (k,n,exp) VALUES (?1,1,?2) ON CONFLICT(k) DO UPDATE SET n = CASE WHEN exp <= ?3 THEN 1 ELSE n+1 END, exp = CASE WHEN exp <= ?3 THEN ?2 ELSE exp END RETURNING n"
  ).bind(key, exp, now).first();
  return row.n <= limit;
}

async function tally(req, env, ctx) {
  const cache = caches.default, ck = new Request(new URL("/api/tally", req.url).toString());
  const hitc = await cache.match(ck);
  if (hitc) return hitc;
  const [t, n] = await env.DB.batch([
    env.DB.prepare("SELECT item,g,b FROM tally WHERE g>0 OR b>0"),
    env.DB.prepare("SELECT COUNT(*) AS n FROM (SELECT DISTINCT vid FROM votes)"),
  ]);
  const out = {};
  for (const r of t.results) if (ITEMS.has(r.item)) out[r.item] = [r.g, r.b];
  const res = new Response(JSON.stringify({ t: out, voters: n.results[0].n }), {
    headers: { "content-type": "application/json; charset=utf-8", "cache-control": `public, max-age=${TALLY_CACHE_SEC}` },
  });
  ctx.waitUntil(cache.put(ck, res.clone()));
  return res;
}

async function mine(req, env) {
  const vid = await readVid(req, env);
  if (!vid) return json({ v: {} });
  const { results } = await env.DB.prepare("SELECT item,v FROM votes WHERE vid=?").bind(vid).all();
  const v = {}; for (const r of results) v[r.item] = r.v;
  return json({ v });
}

async function vote(req, env) {
  // CSRF 対策：同じサイトからの JSON POST だけを受け付ける
  const url = new URL(req.url);
  if (req.headers.get("origin") !== url.origin) return json({ error: "bad_origin" }, 403);
  if (!(req.headers.get("content-type") || "").startsWith("application/json")) return json({ error: "bad_type" }, 415);
  const len = +(req.headers.get("content-length") || 0);
  if (len > 256) return json({ error: "too_large" }, 413);
  let body;
  try { const txt = await req.text(); if (txt.length > 256) return json({ error: "too_large" }, 413); body = JSON.parse(txt); } catch { return json({ error: "bad_json" }, 400); }
  const id = body && body.id, v = body && body.v;
  if (typeof id !== "string" || !ITEMS.has(id) || ![-1, 0, 1].includes(v)) return json({ error: "bad_vote" }, 400);

  const iph = await ipHash(req, env);
  if (!(await hit(env, "ip:" + iph, LIMITS.writesPerIpPerHour, 3600))) return json({ error: "rate_limited" }, 429, { "retry-after": "3600" });

  let vid = await readVid(req, env), setCookie = null;
  if (!vid) {
    if (!(await hit(env, "new:" + iph, LIMITS.newVotersPerIpPerDay, 86400))) return json({ error: "rate_limited" }, 429, { "retry-after": "86400" });
    vid = b64u(crypto.getRandomValues(new Uint8Array(16)));
    await env.DB.prepare("INSERT INTO voters (vid,created,iph) VALUES (?,?,?)").bind(vid, Date.now(), iph).run();
    setCookie = `${COOKIE}=${vid}.${await hmac(env.SECRET, vid)}; Path=/; Max-Age=31536000; HttpOnly; Secure; SameSite=Lax`;
  }
  if (!(await hit(env, "vid:" + vid, LIMITS.writesPerVoterPerHour, 3600))) return json({ error: "rate_limited" }, 429, { "retry-after": "3600" });

  const prev = await env.DB.prepare("SELECT v FROM votes WHERE vid=? AND item=?").bind(vid, id).first();
  const old = prev ? prev.v : 0;
  if (old !== v) {
    const dg = (v === 1) - (old === 1), db = (v === -1) - (old === -1);
    const stmts = [
      v === 0
        ? env.DB.prepare("DELETE FROM votes WHERE vid=? AND item=?").bind(vid, id)
        : env.DB.prepare("INSERT INTO votes (vid,item,v,ts) VALUES (?1,?2,?3,?4) ON CONFLICT(vid,item) DO UPDATE SET v=?3, ts=?4").bind(vid, id, v, Date.now()),
      env.DB.prepare("INSERT INTO tally (item,g,b) VALUES (?1,MAX(?2,0),MAX(?3,0)) ON CONFLICT(item) DO UPDATE SET g=MAX(g+?2,0), b=MAX(b+?3,0)").bind(id, dg, db),
    ];
    await env.DB.batch(stmts);
  }
  return json({ ok: true, id, v }, 200, setCookie ? { "set-cookie": setCookie } : {});
}

async function recompute(env) {
  const now = Math.floor(Date.now() / 1000);
  await env.DB.batch([
    env.DB.prepare("DELETE FROM tally"),
    env.DB.prepare("INSERT INTO tally (item,g,b) SELECT item, SUM(v=1), SUM(v=-1) FROM votes GROUP BY item"),
    env.DB.prepare("DELETE FROM rl WHERE exp <= ?").bind(now),
  ]);
}

// 項目ごとのURL（/item/boei）。SNS のカード用に OGP を項目名と現在の評価に書き換えて返す
const NAMES = new Map();
for (const s of data.spend) { NAMES.set(s.id, [s.p, s.v]); for (const c of s.c) NAMES.set(s.id + "__" + c[0], [c[3], c[2]]); }
for (const t of data.tax) NAMES.set(t.id, [t.p, t.v]);
async function itemPage(req, env, id) {
  const url = new URL(req.url);
  const page = await env.ASSETS.fetch(new Request(new URL("/", url).toString()));
  if (!NAMES.has(id)) return page;
  const [name, v] = NAMES.get(id);
  const row = await env.DB.prepare("SELECT g,b FROM tally WHERE item=?").bind(id).first();
  const n = row ? row.g + row.b : 0;
  const amount = v >= 10000 ? (v / 10000).toFixed(1) + "兆円" : v.toLocaleString() + "億円";
  const title = `${name}（${amount}）はGood？Bad？｜RATETHETAX`;
  const desc = n ? `いまの評価：Good ${Math.round(row.g / n * 100)}% / Bad ${100 - Math.round(row.g / n * 100)}%（${n}票）。あなたも評価しよう。` : `${data.fiscalYear}の国の予算のうち${amount}。あなたも評価しよう。`;
  const set = (v) => ({ element(e) { e.setAttribute("content", v); } });
  const res = new HTMLRewriter()
    .on("title", { element(e) { e.setInnerContent(title); } })
    .on('meta[property="og:title"]', set(title))
    .on('meta[property="og:description"]', set(desc))
    .on('meta[name="description"]', set(desc))
    .on('meta[property="og:image"]', set(url.origin + "/og.png"))
    .on('meta[property="og:url"]', set(url.origin + "/item/" + id))
    .transform(page);
  const h = new Headers(res.headers); h.set("cache-control", "public, max-age=60");
  return new Response(res.body, { status: 200, headers: h });
}

// ---- 投票結果のシェア（/r/<code> と /r/<code>.png） ----
// code は "1" + 全項目の投票（0=なし 1=Good 2=Bad）を5項目ずつ1バイトに詰めた base64url。
// 項目の並びは data.json の順（public/app.js の encodeVotes と同じ）。
const ORDER = [];
for (const s of data.spend) { ORDER.push({ id: s.id, name: s.p.replace(/（.*/, ""), v: s.v }); for (const c of s.c) ORDER.push({ id: s.id + "__" + c[0], name: c[3], parent: s.p.replace(/（.*/, ""), v: c[2] }); }
for (const t of data.tax) ORDER.push({ id: t.id, name: t.p, v: t.v });
const CODE_RE = /^1[A-Za-z0-9_-]{1,40}$/;
function decodeVotes(code) {
  if (!CODE_RE.test(code)) return null;
  let bin;
  try { bin = atob(code.slice(1).replace(/-/g, "+").replace(/_/g, "/")); } catch { return null; }
  const out = [];
  for (let i = 0; i < ORDER.length; i++) {
    const byte = bin.charCodeAt(Math.floor(i / 5)) || 0;
    const t = Math.floor(byte / 3 ** (i % 5)) % 3;
    if (t) out.push({ ...ORDER[i], vote: t === 1 ? 1 : -1 });
  }
  return out;
}
async function resultImage(req, env, ctx, code) {
  const items = decodeVotes(code);
  if (!items) return json({ error: "not_found" }, 404);
  const cache = caches.default, ck = new Request(new URL("/r/" + code + ".png", req.url).toString());
  const hitc = await cache.match(ck);
  if (hitc) return hitc;
  const png = await renderCard({ items, fiscalYear: data.fiscalYear, total: data.spendTotal, host: new URL(req.url).host });
  const res = new Response(png, { headers: { "content-type": "image/png", "cache-control": "public, max-age=86400" } });
  ctx.waitUntil(cache.put(ck, res.clone()));
  return res;
}
async function resultPage(req, env, code) {
  const url = new URL(req.url);
  const page = await env.ASSETS.fetch(new Request(new URL("/", url).toString()));
  const items = decodeVotes(code);
  if (!items) return page;
  const g = items.filter(i => i.vote === 1).sort((a, b) => b.v - a.v), b = items.filter(i => i.vote === -1).sort((a, b) => b.v - a.v);
  const names = l => l.slice(0, 3).map(i => i.name).join("・") + (l.length > 3 ? "など" : "");
  const title = `税金の使い道、わたしの評価：Good ${g.length}件・Bad ${b.length}件｜RATETHETAX`;
  const desc = [g.length ? "Good：" + names(g) : "", b.length ? "Bad：" + names(b) : ""].filter(Boolean).join("　") + "。あなたも評価しよう。";
  const set = (v) => ({ element(e) { e.setAttribute("content", v); } });
  const res = new HTMLRewriter()
    .on("title", { element(e) { e.setInnerContent(title); } })
    .on('meta[property="og:title"]', set(title))
    .on('meta[property="og:description"]', set(desc))
    .on('meta[name="description"]', set(desc))
    .on('meta[property="og:image"]', set(url.origin + "/r/" + code + ".png"))
    .on('meta[property="og:url"]', set(url.origin + "/r/" + code))
    .transform(page);
  const h = new Headers(res.headers); h.set("cache-control", "public, max-age=300");
  return new Response(res.body, { status: 200, headers: h });
}

export default {
  async fetch(req, env, ctx) {
    const { pathname } = new URL(req.url);
    if (!env.SECRET || env.SECRET.length < 32) return json({ error: "server_not_configured" }, 500);
    try {
      if (pathname === "/api/tally" && req.method === "GET") return await tally(req, env, ctx);
      if (pathname === "/api/mine" && req.method === "GET") return await mine(req, env);
      if (pathname === "/api/vote" && req.method === "POST") return await vote(req, env);
      const im = pathname.match(/^\/item\/([a-z_]{1,40})\/?$/);
      if (im && req.method === "GET") return await itemPage(req, env, im[1]);
      const rm = pathname.match(/^\/r\/([A-Za-z0-9_-]{2,41})(\.png)?$/);
      if (rm && req.method === "GET") return rm[2] ? await resultImage(req, env, ctx, rm[1]) : await resultPage(req, env, rm[1]);
      return json({ error: "not_found" }, 404);
    } catch (e) {
      console.error(e);
      return json({ error: "server_error" }, 500);
    }
  },
  async scheduled(_ev, env) { await recompute(env); },
};
