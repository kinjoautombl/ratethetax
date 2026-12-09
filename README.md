# RATETHETAX

国の税収と使い道（一般会計）を、登録なしで Good / Bad 評価できるサイト。

- 画面：`public/`（静的ファイル。データは `public/data.json`）
- 投票API：`src/worker.js`（Cloudflare Workers + D1）
- 自動チェック：`.github/workflows/check-mof.yml`（財務省の新しい公表を1日4回確認し、見つかれば Issue を作成）

## 仕組み

| API | 内容 |
|---|---|
| `GET /api/tally` | 全項目の Good/Bad 件数（10秒キャッシュ） |
| `GET /api/mine` | 自分の投票（Cookie の匿名ID） |
| `POST /api/vote` | `{id, v}`（v は 1 / -1 / 0=取り消し） |

## 投票結果のシェア

| URL | 内容 |
|---|---|
| `GET /r/<code>` | シェアされた評価のページ（OGP をその人の評価に書き換え） |
| `GET /r/<code>.png` | 評価をまとめた 1200×630 の画像（X などのカード画像） |

`<code>` は全項目の投票を data.json の順に並べて詰めたもの（`public/app.js` の `encodeVotes` / `src/worker.js` の `decodeVotes`）。
画像は WASM などを使わず、あらかじめ作った文字ビットマップ（`src/glyphs.bin`）を並べて PNG にしている（`src/card.js`）。
**data.json の項目名を変えたら、文字ビットマップを作り直す**（新しい漢字が空白になるため）：

```sh
# Zen Kaku Gothic New の Bold / Black の TTF（Google Fonts）と Playwright が必要
node scripts/build-glyphs.mjs ZenKakuGothicNew-Bold.ttf ZenKakuGothicNew-Black.ttf
```

## セキュリティ対策

- 投票できる項目IDは `data.json` にあるものだけ、値は +1 / -1 / 0 だけ。本文は256バイトまで
- 匿名IDは HMAC 署名つき HttpOnly / Secure / SameSite=Lax Cookie（改ざん不可）
- 同一サイトからの POST のみ受付（Origin 検査）
- 回数制限：同じアクセス元から新しい匿名IDは1日30個まで、1人1時間300操作、アクセス元ごと1時間1500操作
- IPは「日替わりの秘密鍵による HMAC」でのみ保存（生IPは保存しない）
- 集計は10秒キャッシュで D1 の読み取り回数を抑える。毎日 votes から再計算して整合性を保つ
- CSP（インラインスクリプト・インラインスタイル禁止）、HSTS、X-Frame-Options など（`public/_headers`）
- 画面に出す文字はすべてエスケープ

残る弱点：Cookie を消しつつ IP を変えれば複数票は可能（簡易対策で良いという方針）。荒らしが目立てば Cloudflare Turnstile（人間確認）を追加する。

## ローカル実行

```sh
npm ci
echo "SECRET=$(openssl rand -hex 32)" > .dev.vars
npx wrangler d1 execute ratethetax --local --file schema.sql
npx wrangler dev
```

## 本番デプロイ（初回）

```sh
npx wrangler login
npx wrangler d1 create ratethetax          # 出力された database_id を wrangler.jsonc に記入
npx wrangler d1 execute ratethetax --remote --file schema.sql
openssl rand -hex 32 | npx wrangler secret put SECRET
npx wrangler deploy
```

独自ドメインを使う場合は、`index.html` の `og:image` を絶対URL（`https://<ドメイン>/og.png`）に変更。

GitHub から自動デプロイする場合は、リポジトリの Secrets に `CLOUDFLARE_API_TOKEN` と `CLOUDFLARE_ACCOUNT_ID` を、Variables に `DEPLOY_ENABLED=true` を設定。

## データ更新の頻度（政府側）

| データ | 公表 |
|---|---|
| 当初予算 | 年1回（12月下旬に政府案、3月に成立） |
| 補正予算 | 不定期 |
| 税収の月次（租税及び印紙収入 収入額調） | 毎月、対象月の約2か月後 |
| 決算 | 年1回（7月ごろ） |

`check-mof.mjs` の予算ページURLは推測パターンのため、初回の予算公表時に要確認。
