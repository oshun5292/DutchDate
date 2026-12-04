# DutchDate

2人専用の割り勘・精算アプリ。  
デートや旅行の立替をサクッと記録して、2人の精算額を自動計算。リンク共有だけでそのまま同期できます。

- **公開URL**: https://dutchdate.dutchdate-ashun.workers.dev

---

## 主な機能

- **文章感覚の立替入力**  
  「誰が」「誰の分」の「〇〇代金として、」「△△円支払った」の順で迷わず入力できます。
- **精算額の自動計算**  
  どちらがどちらにいくら支払うかをリアルタイムに算出。「1つ戻す」「リセット」もワンタップです。
- **今回・過去の精算履歴**  
  精算をリセットすると、その時点の内訳と精算結果を「過去の精算」としてアーカイブ保存します。
- **ログイン不要の 2人同期**  
  「メンバー」モーダルから同期リンクをコピーして相手に送るだけで、立替データ・メンバー名・過去履歴を 2人で同期できます（ローカル単体利用にも自動フォールバック）。

---

## 使い方

1. [DutchDate](https://dutchdate.dutchdate-ashun.workers.dev) を開きます。
2. 右上の **「メンバー」** から2人の名前を設定し、**「2人の同期リンクをコピー」** をタップして LINE 等で相手に共有します。
3. お互いにそのURLから開くと、以降の立替入力・削除・精算リセットが同期されます。

---

## 技術構成・インフラ備忘録

### 使用スタック
- **フロントエンド**: HTML / Tailwind CSS (CDN) / Vanilla JavaScript（`public/`）
- **バックエンド・静的配信**: **Cloudflare Workers**（`src/worker.js` + `ASSETS` バインディング）
- **データベース**: **Cloudflare D1**（SQLite、リージョン: `apac`）

### Cloudflare 無料枠メモ
本アプリは **Cloudflare（Workers Free / D1 Free）の無料枠** を利用して運用しています。

| サービス | 無料枠の上限（目安） | 備考 |
| --- | --- | --- |
| **Cloudflare Workers (Free)** | 100,000 リクエスト / 日 | 静的アセット配信＋API処理 |
| **Cloudflare D1 (Free)** | 読み取り 500万行 / 日・書き込み 10万行 / 日・容量 5 GB | ルーム・精算回・立替明細を永続化 |

2人での日常利用・旅行利用では無料枠内で十分余裕をもって運用できます。

### リソース・ファイル構成メモ
- **Worker 名**: `dutchdate`（設定: `cloudflare.config.ts`）
- **D1 データベース名**: `dutchdate-db`（DB ID: `7024548e-2dc3-472a-b228-47408d39bd8c`）
- **ディレクトリ構成**:
  - `public/index.html` — メイン画面・OGP設定
  - `public/style.css` — カスタムスタイル・トグル/モーダルアニメーション
  - `public/app.js` — 精算ロジック・UI制御・Cloud D1 / `localStorage` 同期
  - `public/ogp.jpg` — LINE 等のリンク共有用 OGP サムネイル（1200×630）
  - `src/worker.js` — REST API（`/api/health`, `/api/rooms*`）と静的アセット配信
  - `migrations/0001_init.sql` — D1 スキーマ（`rooms`, `settlements`, `entries`）
  - `cloudflare.config.ts` — Cloudflare Workers / D1 バインディング設定
