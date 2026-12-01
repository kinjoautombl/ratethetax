// 財務省の新しい公表を毎日チェックし、見つかったら GitHub Issue を作る。
// 数字の取り込みは人（または Claude）が確認してから data.json を更新する運用。
import { readFile } from "node:fs/promises";

const data = JSON.parse(await readFile(new URL("../public/data.json", import.meta.url), "utf8"));
const UA = { "user-agent": "ratethetax-update-checker" };

async function exists(url) {
  try { const r = await fetch(url, { method: "HEAD", headers: UA, redirect: "follow" }); return r.ok; }
  catch { return false; }
}
function nextMonth(yyyymm) {
  let y = +yyyymm.slice(0, 4), m = +yyyymm.slice(4) + 1;
  if (m > 12) { m = 1; y++; }
  return `${y}${String(m).padStart(2, "0")}`;
}

const found = [];
// 1) 税収の月次（租税及び印紙収入 収入額調）
const nm = nextMonth(data.progress.month);
const monthly = `https://www.mof.go.jp/tax_policy/reference/taxes_and_stamp_revenues/${nm}.pdf`;
if (await exists(monthly)) found.push({ key: `monthly-${nm}`, title: `税収の月次データ（${nm.slice(0, 4)}年${+nm.slice(4)}月末）が公表されました`, url: monthly });
// 2) 翌年度の予算（政府案・成立）
const ny = data.budgetYear + 1;
const budget = `https://www.mof.go.jp/policy/budget/budger_workflow/budget/fy${ny}/seifuan${String(ny - 2018).padStart(2, "0")}/index.html`;
if (await exists(budget)) found.push({ key: `budget-${ny}`, title: `${ny}年度予算（政府案）が公表されました`, url: budget });

if (!found.length) { console.log("新しい公表はありません"); process.exit(0); }

const repo = process.env.GITHUB_REPOSITORY, token = process.env.GITHUB_TOKEN;
for (const f of found) {
  console.log("見つかりました:", f.title, f.url);
  if (!repo || !token) continue;
  const h = { authorization: `Bearer ${token}`, accept: "application/vnd.github+json", ...UA };
  const q = await (await fetch(`https://api.github.com/repos/${repo}/issues?state=all&labels=data-update&per_page=100`, { headers: h })).json();
  if (Array.isArray(q) && q.some(i => i.body && i.body.includes(`key:${f.key}`))) continue;
  await fetch(`https://api.github.com/repos/${repo}/issues`, {
    method: "POST", headers: h,
    body: JSON.stringify({ title: f.title, labels: ["data-update"], body: `${f.url}\n\npublic/data.json を更新してください。\n\n<!-- key:${f.key} -->` }),
  });
}
