"use strict";
(() => {
const $ = s => document.querySelector(s);
const esc = s => String(s).replace(/[&<>"']/g, c => ({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"}[c]));
const ic = id => `<svg viewBox="0 0 24 24"><use href="#${id}"/></svg>`;
let D, POP, mode = "spend", sort = "amt", tallies = {}, mine = {}, voters = 0, online = false;
const open = new Set();
const cho = v => v >= 10000 ? (v / 10000).toFixed(1) + "兆円" : Math.round(v).toLocaleString() + "億円";
const per = v => { const m = v * 1e8 / POP; return m >= 1e4 ? (m >= 1e5 ? Math.round(m / 1e4) : (m / 1e4).toFixed(1)) + "万円" : Math.round(m).toLocaleString() + "円"; };
// CSP で style 属性を禁止しているので、幅などは data-* から JS で設定する
function applyStyles(root) {
  root.querySelectorAll("[data-w]").forEach(e => e.style.width = e.dataset.w + "%");
  root.querySelectorAll("[data-flex]").forEach(e => e.style.flex = e.dataset.flex);
  root.querySelectorAll("[data-left]").forEach(e => e.style.left = e.dataset.left + "%");
}
function score(id) { const t = tallies[id] || [0, 0]; return { g: t[0], b: t[1], n: t[0] + t[1] }; }
const rate = (id, k) => { const s = score(id); return s.n ? (k === "g" ? s.g : s.b) / s.n : -1; };
function srt(a) { a = a.slice(); if (sort === "amt") a.sort((x, y) => y.v - x.v); else a.sort((x, y) => rate(y.id, sort[0]) - rate(x.id, sort[0]) || y.v - x.v); return a; }

function row(s, base, max, expandable, hint) {
  const sc = score(s.id), gp = sc.n ? Math.round(sc.g / sc.n * 100) : 0, v = mine[s.id] || 0;
  const meter = sc.n
    ? `<div class="bar"><i data-w="${gp}"></i><i data-w="${100 - gp}"></i></div><div class="lbl"><span class="g">${gp}%</span><span>${sc.n}票</span><span class="b">${100 - gp}%</span></div>`
    : `<div class="bar"></div><div class="lbl"><span>0票</span></div>`;
  const n = esc(s.p || s.n);
  return `<div class="row">
    <button class="name${expandable ? " x" : ""}" ${expandable ? `data-open="${esc(s.id)}" aria-expanded="${open.has(s.id)}"` : 'tabindex="-1"'}>
      ${expandable ? `<span class="chev">${ic("chev")}</span>` : `<span class="dot"></span>`}
      <span class="flex1"><span class="h3">${n}</span>${s.d ? `<span class="desc">${esc(s.d)}</span>` : ""}${s.n && s.n !== s.p ? `<span class="off">${esc(s.n)}</span>` : ""}<span class="amt"><b>${cho(s.v)}</b><span>${(s.v / base * 100).toFixed(1)}%</span><span>1人 ${per(s.v)}</span></span><span class="share"><i data-w="${(s.v / max * 100).toFixed(1)}"></i></span></span>
    </button>
    <div class="meter">${meter}</div>
    <div class="vote${hint ? " hint" : ""}" role="group" aria-label="${n}を評価"><button class="g" data-id="${esc(s.id)}" data-v="1" aria-pressed="${v === 1}" aria-label="Good">${ic("up")}</button><button class="b" data-id="${esc(s.id)}" data-v="-1" aria-pressed="${v === -1}" aria-label="Bad">${ic("dn")}</button></div>
  </div>`;
}
function render() {
  const top = mode === "spend" ? D.spend : D.tax, base = mode === "spend" ? D.spendTotal : D.taxTotal;
  const max = Math.max(...top.map(x => x.v)), hint = !Object.keys(mine).length;
  const L = $("#list");
  L.innerHTML = srt(top).map((s, i) => {
    const subs = (s.c || []).map(c => ({ id: s.id + "__" + c[0], n: c[1], v: c[2], p: c[3], d: c[4] }));
    const ex = subs.length > 0, op = ex && open.has(s.id);
    return `<div class="item${op ? " open" : ""}" id="it-${esc(s.id)}">${row(s, base, max, ex, hint && i === 0)}${op ? `<div class="sub">${srt(subs).map(c => row(c, base, s.v, false, false)).join("")}</div>` : ""}</div>`;
  }).join("");
  applyStyles(L);
  $("#status").textContent = voters ? voters.toLocaleString() + "人が評価" : "";
  renderMine();
}

// ---- 自分の評価をシェア ----
// 全項目の投票を data.json の順に 0/1(Good)/2(Bad) で並べ、5項目ずつ1バイトに詰めて base64url にする（src/worker.js の decodeVotes と対）
function allIds() { const a = []; for (const s of D.spend) { a.push(s.id); for (const c of s.c) a.push(s.id + "__" + c[0]); } for (const t of D.tax) a.push(t.id); return a; }
function encodeVotes() {
  const ids = allIds(), bytes = new Uint8Array(Math.ceil(ids.length / 5));
  ids.forEach((id, i) => { const v = mine[id]; if (v) bytes[Math.floor(i / 5)] += (v === 1 ? 1 : 2) * 3 ** (i % 5); });
  let n = bytes.length; while (n > 1 && !bytes[n - 1]) n--;
  return "1" + btoa(String.fromCharCode(...bytes.subarray(0, n))).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}
function myCounts() { let g = 0, b = 0; for (const v of Object.values(mine)) { if (v === 1) g++; else if (v === -1) b++; } return { g, b }; }
function renderMine() {
  const { g, b } = myCounts(), bar = $("#mybar");
  bar.hidden = !(g + b);
  $("#myG").textContent = g; $("#myB").textContent = b;
}
function openShare() {
  const { g, b } = myCounts(); if (!(g + b)) return;
  const code = encodeVotes(), url = location.origin + "/r/" + code, img = "/r/" + code + ".png";
  const text = `税金の使い道を評価しました。Good ${g}件・Bad ${b}件\nあなたはどう思う？ #RATETHETAX`;
  $("#shareImg").src = img; $("#shareImgLink").href = img; $("#mySave").href = img;
  $("#myX").href = "https://x.com/intent/post?text=" + encodeURIComponent(text) + "&url=" + encodeURIComponent(url);
  $("#myLine").href = "https://social-plugins.line.me/lineit/share?url=" + encodeURIComponent(url);
  $("#myCopy").textContent = "リンクをコピー";
  $("#myCopy").onclick = async () => { try { await navigator.clipboard.writeText(url); $("#myCopy").textContent = "コピーしました"; } catch { prompt("このリンクをコピーしてください", url); } };
  // スマホなどでは画像ファイルごと他のアプリ（Instagram など）へ送れる
  const f = $("#myFile"); f.hidden = true;
  if (navigator.canShare) fetch(img).then(r => r.blob()).then(bl => {
    const file = new File([bl], "ratethetax.png", { type: "image/png" });
    if (!navigator.canShare({ files: [file] })) return;
    f.hidden = false;
    f.onclick = () => navigator.share({ files: [file], text, url }).catch(() => {});
  }).catch(() => {});
  $("#shareDlg").showModal();
}
function setMode(m) { mode = m; $("#tabSpend").setAttribute("aria-pressed", m === "spend"); $("#tabTax").setAttribute("aria-pressed", m === "tax"); render(); }

async function loadTally() {
  try { const r = await fetch("/api/tally"); if (!r.ok) throw 0; const j = await r.json(); tallies = j.t || {}; voters = j.voters || 0; online = true; }
  catch { online = false; }
}
async function loadMine() {
  try { const r = await fetch("/api/mine", { credentials: "same-origin" }); if (r.ok) mine = (await r.json()).v || {}; } catch {}
}
let queue = Promise.resolve();
function send(id, v, prev) {
  queue = queue.then(async () => {
    try {
      const r = await fetch("/api/vote", { method: "POST", credentials: "same-origin", headers: { "content-type": "application/json" }, body: JSON.stringify({ id, v }) });
      if (!r.ok) throw r.status;
    } catch (e) {
      // 失敗したら画面を元に戻す
      if (v === 0) mine[id] = prev; else if (prev) mine[id] = prev; else delete mine[id];
      bump(id, prev, v);
      $("#status").textContent = e === 429 ? "短時間に操作が多すぎます。少し時間をおいてください。" : "通信できませんでした。もう一度お試しください。";
      render(); return;
    }
  });
}
// 楽観的更新：old→new の票を手元の集計に反映
function bump(id, from, to) {
  const t = tallies[id] = (tallies[id] || [0, 0]).slice();
  if (from === 1) t[0]--; if (from === -1) t[1]--;
  if (to === 1) t[0]++; if (to === -1) t[1]++;
  t[0] = Math.max(0, t[0]); t[1] = Math.max(0, t[1]);
}

async function boot() {
  D = await (await fetch("/data.json")).json();
  POP = D.population;
  $("#total").textContent = (D.spendTotal / 10000).toFixed(1) + "兆円";
  $("#fy").textContent = D.fiscalYear;
  $("#perCap").textContent = "1人あたり 約" + Math.round(D.spendTotal * 1e8 / POP / 1e4) + "万円";
  $("#stack").innerHTML = D.spend.map(s => { const p = s.v / D.spendTotal, nm = esc(s.p), short = esc(s.p.replace(/（.*/, "")); return `<button class="seg" role="listitem" data-id="${esc(s.id)}" data-flex="${s.v}" title="${nm} ${cho(s.v)}" aria-label="${nm} ${cho(s.v)}">${p > .06 ? `<span>${short}</span>${(p * 100).toFixed(0)}%` : ""}</button>`; }).join("");
  const rc = ["r-ink", "r-bad", "r-soft"];
  $("#rev").innerHTML = D.revenue.map((r, i) => `<div class="${rc[i] || "r-soft"}" data-flex="${+r[1]}" title="財源：${esc(r[0])} ${+r[1]}%">${i ? "" : "財源："}${esc(r[0])} ${+r[1]}%</div>`).join("");
  const P = D.progress, tot = P.rows[0];
  $("#progTotal").innerHTML = (tot[1] / 1e6).toFixed(1) + "<span>兆円</span>";
  $("#progAsOf").textContent = P.asOf + "までの累計";
  $("#progYoy").textContent = (P.yoyPct >= 0 ? "+" : "") + P.yoyPct + "%";
  $("#prog").innerHTML = P.rows.map(p => { const pct = p[1] / p[2] * 100; return `<div class="prog"><div class="t"><span>${esc(p[0])}</span><b>${(p[1] / 1e6).toFixed(1)} / ${(p[2] / 1e6).toFixed(1)}兆円</b></div><div class="bar" title="予算に対して ${pct.toFixed(1)}%"><i data-w="${pct.toFixed(1)}"></i><u data-left="${+p[3]}"></u></div></div>`; }).join("");
  $("#reflected").textContent = D.reflected;
  const src = $("#sources");
  D.sources.forEach((s, i) => { if (i) src.append("、"); if (!/^https:\/\//.test(s[1])) return; const a = document.createElement("a"); a.href = s[1]; a.rel = "noopener"; a.textContent = s[0]; src.append(a); });
  applyStyles(document);

  $("#stack").addEventListener("click", e => {
    const b = e.target.closest(".seg"); if (!b) return;
    if (mode !== "spend") setMode("spend");
    open.add(b.dataset.id); history.replaceState(null, "", "/item/" + b.dataset.id); render();
    const r = document.getElementById("it-" + b.dataset.id);
    if (r) { r.scrollIntoView({ behavior: "smooth", block: "start" }); const rw = r.querySelector(".row"); rw.classList.add("flash"); setTimeout(() => rw.classList.remove("flash"), 1400); }
  });
  $("#openShare").onclick = openShare;
  $("#closeShare").onclick = () => $("#shareDlg").close();
  $("#shareDlg").addEventListener("click", e => { if (e.target === $("#shareDlg")) $("#shareDlg").close(); });
  // シェアされた評価（/r/<code>）から来た人には、その画像と「あなたも評価しよう」を見せる
  const rm = location.pathname.match(/^\/r\/([A-Za-z0-9_-]{2,41})$/);
  if (rm) {
    const box = document.createElement("section"); box.className = "band shared";
    box.innerHTML = `<div class="wrap shared-in"><img src="/r/${esc(rm[1])}.png" alt="シェアされた評価" width="1200" height="630"><div><p class="shared-k">シェアされた評価</p><p class="shared-t">あなたはどう思う？<br>Good / Bad を押すだけ。</p><a class="btn x-btn" href="#list">評価をはじめる</a></div></div>`;
    document.querySelector("main").prepend(box);
  }
  $("#tabSpend").onclick = () => setMode("spend");
  $("#tabTax").onclick = () => setMode("tax");
  document.querySelectorAll("[data-sort]").forEach(b => b.onclick = () => { sort = b.dataset.sort; document.querySelectorAll("[data-sort]").forEach(x => x.setAttribute("aria-pressed", x === b)); render(); });
  $("#list").addEventListener("click", e => {
    const o = e.target.closest("[data-open]");
    if (o) { const id = o.dataset.open; if (open.has(id)) open.delete(id); else { open.add(id); history.replaceState(null, "", "/item/" + id); } render(); return; }
    const b = e.target.closest("button[data-v]"); if (!b) return;
    const id = b.dataset.id, want = +b.dataset.v, prev = mine[id] || 0, next = prev === want ? 0 : want;
    if (next) mine[id] = next; else delete mine[id];
    bump(id, prev, next); render(); send(id, next, prev);
  });

  const shareText = "国の予算" + (D.spendTotal / 10000).toFixed(1) + "兆円の使い道、あなたはGood？Bad？ #RATETHETAX";
  const here = () => location.origin + (location.pathname.startsWith("/r/") ? "/" : location.pathname);
  const setShare = () => { $("#shareX").href = "https://x.com/intent/post?text=" + encodeURIComponent(shareText) + "&url=" + encodeURIComponent(here()); $("#shareLine").href = "https://social-plugins.line.me/lineit/share?url=" + encodeURIComponent(here()); };
  setShare(); document.addEventListener("click", () => setTimeout(setShare, 0));
  // 項目ごとのURL（例 /#boei）
  const fromHash = () => { const pm = location.pathname.match(/^\/item\/([a-z_]+)/); const id = pm ? pm[1] : decodeURIComponent(location.hash.slice(1)); const top = D.spend.find(s => s.id === id) || D.tax.find(s => s.id === id); if (!top) return; if (D.tax.includes(top)) setMode("tax"); else { setMode("spend"); open.add(id); render(); } const r = document.getElementById("it-" + id); if (r) r.scrollIntoView({ block: "start" }); };
  window.addEventListener("hashchange", fromHash);
  render(); fromHash();
  await Promise.all([loadTally(), loadMine()]);
  render();
  if (!online) $("#status").textContent = "集計を読み込めませんでした。";
  // 15秒ごと（画面が表示されている間だけ）集計を更新
  setInterval(async () => { if (document.visibilityState === "visible") { await loadTally(); render(); } }, 15000);
}
boot().catch(() => { $("#status").textContent = "データを読み込めませんでした。"; });
})();
