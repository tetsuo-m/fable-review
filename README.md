# fable-review：全アプリ共通の Fable 5.2 レビュー

各アプリの開発の要所で、Claude Fable 5.2 に「基準（法令・告示・規程）と合っているか」「式・単位・コードが正しいか」を見てもらう仕組みです。
中身はこのリポジトリ1か所にあり、各アプリには呼び出し用の小さなファイルを置くだけです。ここを直せば全アプリに反映されます。

- 費用は Anthropic の API キー（＝あなたの API クレジット）から払われます。Claude のサブスクリプションとは別です。
- **Fable の指摘は「見落としを拾う網」であって、合否の判定ではありません。** 基準との一致の最終確認は人が原文で行います。

## 仕組み

```
各アプリ（hinan-kensho、jwwkit …）
  .github/workflows/fable-review.yml   ← 呼び出すだけ（examples/caller.yml と同じ中身）。
                                          fable-review をコミットの番号（SHA）で固定して呼ぶ
  .github/fable-review.md              ← そのアプリの分野・照合する基準（アプリごとに書く）
  CLAUDE.md                            ← あれば自動で一緒に送る
          │ uses: tetsuo-m/fable-review@<コミットの番号>
          ▼
tetsuo-m/fable-review（ここ）
  action.yml                           ← 取得 → 見積もり・レビュー → 保存 → PR にコメント → ラベルを外す
  review.mjs                           ← 見積もり・送信・結果の保存
```

### コミットの番号で固定する理由と、新しい版への切り替え

各アプリは `@main` ではなく、コミットの番号（40桁の SHA）で fable-review を呼びます。ここを直しても、各アプリは番号を書き換えるまで前の版のまま動くので、
直した版が壊れていても全アプリが一度に止まることはありません。
新しい版を使うときは、そのアプリの `.github/workflows/fable-review.yml` の `uses: tetsuo-m/fable-review@…` の番号を、fable-review の main の最新のコミットの番号に書き換えます
（まず1つのアプリで mode: local か count を試してから、ほかのアプリも書き換える）。

## 動かし方（どちらも、しない限り費用はかからない）

1. **PR に `fable-review` ラベルを付ける**（持ち主本人が付けたときだけ動く）：その PR の差分をレビューし、結果を PR にコメントします。終わるとラベルは自動で外れるので、直した後にもう一度付ければ再レビューです。Claude や bot が付けたラベルでは動かないので、Claude には「要所に来たら知らせて」と頼み、ラベルは本人が付けます。
2. **Actions タブ → Fable レビュー → Run workflow**：ブランチ・ファイル・観点（focus）・深さ（effort）・費用の上限を指定できます。`mode` で、`count`＝トークン見積もりのみ（Anthropic に送信・レビュー生成なし・計数無料）、`local`＝ローカル概算（API を呼ばない・どこにも送らない）を選べます。結果は実行画面の Summary と Artifacts に出ます。

## はじめに一度だけ

### 1. このリポジトリを公開にする

公開のアプリ（jwwkit）からも呼べるように、このリポジトリは公開（Public）にします。
[Settings → General](https://github.com/tetsuo-m/fable-review/settings) のいちばん下 **Danger Zone → Change repository visibility → Make public**。

### 2. API キーを作り、使いすぎの上限を付ける

1. https://platform.claude.com/settings/keys → **Create Key**（名前は `fable-review` など）。`sk-ant-…` はその画面でしか見られません。
2. Console の **Settings → Limits** で月の上限（例 $100）を付けます。全アプリが同じクレジットから払うので、ここでまとめて管理します。
3. キーはパスワードと同じです。チャット・メール・ファイルに貼らないでください。漏れたら削除して作り直し、下の登録をやり直します。

### 3. キーを各アプリのリポジトリに登録する

個人アカウントでは、キー（Secret）を全リポジトリで共有する機能がありません。アプリごとに同じキーを登録します。
各リンクを開き、Name に `ANTHROPIC_API_KEY`、Secret にキーを貼って **Add secret**。

| アプリ | 登録する場所 |
|---|---|
| hinan-kensho | https://github.com/tetsuo-m/hinan-kensho/settings/secrets/actions/new |
| jwwkit | https://github.com/tetsuo-m/jwwkit/settings/secrets/actions/new |
| douryoku-ban | https://github.com/tetsuo-m/douryoku-ban/settings/secrets/actions/new |
| shoene-shien | https://github.com/tetsuo-m/shoene-shien/settings/secrets/actions/new |
| jww-ai-viewer | https://github.com/tetsuo-m/jww-ai-viewer/settings/secrets/actions/new |
| juhenden-sekkei | https://github.com/tetsuo-m/juhenden-sekkei/settings/secrets/actions/new |

GitHub CLI（`gh`）が入っていれば、まとめて登録もできます（キーは画面に表示されません）。

PowerShell（Windows）:
```powershell
$k = Read-Host "APIキー" -AsSecureString
$p = [Runtime.InteropServices.Marshal]::PtrToStringAuto([Runtime.InteropServices.Marshal]::SecureStringToBSTR($k))
foreach ($r in "hinan-kensho","jwwkit","douryoku-ban","shoene-shien","jww-ai-viewer","juhenden-sekkei") { $p | gh secret set ANTHROPIC_API_KEY -R "tetsuo-m/$r" }
```

Mac / Linux:
```bash
read -rs -p "APIキー: " K; echo
for r in hinan-kensho jwwkit douryoku-ban shoene-shien jww-ai-viewer juhenden-sekkei; do printf %s "$K" | gh secret set ANTHROPIC_API_KEY -R "tetsuo-m/$r"; done
```

（キーの共有を1回で済ませたいなら、無料の GitHub Organization を作ってリポジトリを移し、Organization の Secret に1回登録する方法もあります。ただしリポジトリの URL が変わります。）

## 新しいアプリに足すとき

1. `examples/caller.yml` を、そのアプリの `.github/workflows/fable-review.yml` に写し、`COMMIT_SHA` を fable-review の main の最新のコミットの番号（40桁）に書き換える。
2. `.github/fable-review.md` に、分野と照合する基準を数行で書く（例は各アプリのものを参照）。
3. そのアプリに `ANTHROPIC_API_KEY` を登録する（上の 3）。
4. 呼び出しファイルが既定のブランチ（main）に入ると、ラベルと Actions タブが使えるようになります。

## 費用の目安

Fable 5.2 の料金は入力 100万トークンあたり $8、出力 100万トークンあたり $40 です（2026年11月時点）。

| レビューの内容 | 入力の目安 | 1回の費用の目安 |
|---|---|---|
| 小さな差分（数ファイル） | 2〜5万トークン | $0.5〜1 |
| 計算エンジン＋定義データ＋基準PDF 1本 | 10〜20万トークン | $1.5〜3 |
| PR 全体（大きい差分＋基準PDF） | 30万トークン以上 | $3〜5 |

レビューの前に必ずトークン数を数え、入力分の見積もりが上限 `max_usd`（既定 $3）を超えたらレビューを頼まずに止めます。

### 見積もりの2つの方法（送信の有無が違う）

| mode（手元では） | Anthropic に送るか | 費用 | 正確さ |
|---|---|---|---|
| `count`（`--count-only`、旧 `--dry-run`） | **送る**（トークンを数えるため。レビューは作らない） | 無料 | 正確 |
| `local`（`--local-estimate`） | **送らない**（API を呼ばない。キーも使わない） | 無料 | ±30% 程度 |

**外部に出せない資料（顧客の図面・非公開の資料など）は、見積もりでも `count` を使わず `local` にしてください。** `count` もレビューと同じ資料を Anthropic に送ります（[トークン計数の仕様](https://platform.claude.com/docs/en/build-with-claude/token-counting)）。
`local` の概算は、日本語など1文字≒1トークン、英数字 3.5文字≒1トークン、PDF 1ページ≒3,000トークンで数えます。

## 自分のパソコンで動かす

Node.js 22 以上と git が必要です。

```bash
git clone https://github.com/tetsuo-m/fable-review ~/fable-review
cd ~/fable-review && npm ci
# レビューしたいリポジトリのフォルダで
cd ~/path/to/app
export ANTHROPIC_API_KEY="sk-ant-..."     # PowerShell: $env:ANTHROPIC_API_KEY = "sk-ant-..."
node ~/fable-review/review.mjs --diff --local-estimate   # 概算（どこにも送らない）
node ~/fable-review/review.mjs --diff --count-only       # トークン計数（Anthropic に送る・無料）
node ~/fable-review/review.mjs --diff                # main との差分をレビュー
node ~/fable-review/review.mjs src/core --pdf 告示.pdf --focus "式を告示と照合"
```

| オプション | 意味 |
|---|---|
| `--diff [比較元]` | 比較元（既定 `origin/main`）と今のブランチの差分を送る |
| ファイル・フォルダ | そのまま送る（フォルダは git 管理下のファイル全部。PDF は PDF として送る） |
| `--pdf ファイル` | 基準などの PDF を原文として送る |
| `--focus "…"` | 特に見てほしい点 |
| `--context ファイル` | 分野の説明（既定 `.github/fable-review.md`） |
| `--effort high` | 考える深さ：`low` `medium` `high`（既定）`xhigh` `max` |
| `--count-only` | トークン数を数えて止める（資料は Anthropic に送る・レビューは作らない・無料）。旧 `--dry-run` |
| `--local-estimate` | API を呼ばずに文字数から概算する（どこにも送らない・キー不要・±30%） |
| `--max-usd 3` | 入力分の見積もりがこれを超えたら送らない |
| `--yes` | $1 超の確認を飛ばす |
| `--out フォルダ` | 保存先（既定はリポジトリの `reviews/`） |

## うまくいかないとき

| 表示 | 原因と対処 |
|---|---|
| 実行が「Skipped」になる | 持ち主以外が付けたラベル・実行。持ち主のアカウントで付け直す |
| `ANTHROPIC_API_KEY が登録されていません` | そのアプリにキーを登録する（はじめに 3） |
| `Unable to resolve action` / `not accessible` / `not found` | このリポジトリを公開にする（はじめに 1）。番号の写し間違いでも出る |
| `401` | キーの写し間違い・削除済み。作り直して登録し直す |
| `400`（credit / balance を含む） | クレジット残高が無い・期限切れ。Console の Billing を確認 |
| `403` | そのキーの組織で Fable 5.2 が使えない。Console で確認 |
| `429` | 利用上限・混雑。少し待つか、Limits の上限を確認 |
| 「モデルがこの依頼を断りました」 | 資料を分ける・focus を言い換える（通常は別モデルが自動で引き継ぐ） |

## 注意

- このリポジトリは公開です。GitHub では、公開のリポジトリ（jwwkit）から非公開のリポジトリの action を呼べないためです。
  中身はレビューの手順と指示文だけで、キーや図面は入っていません。キーは各アプリの Secret にだけ置きます。
- 費用が持ち主の API クレジットから出るので、呼び出しファイルは**持ち主（tetsuo-m）本人がラベルを付けた・実行したときだけ**動きます
  （`github.triggering_actor` と `github.event.sender.login` で判定。Claude や bot のアカウントが付けたラベルでは動きません）。
  外部からの PR（fork）には GitHub がキーを渡さないので、そこから費用がかかることもありません。

- 送った資料は Anthropic の API に送られます。顧客の図面や個人情報を含むファイルを `targets` に入れないでください。
- 似た公式の仕組みに **Claude Code GitHub Actions**（`anthropics/claude-code-action`）があります。PR 上で `@claude` と対話しながら直させたくなったら乗り換えられますが、自由に動くぶん1回の費用は読みにくくなります。この仕組みは「決まった資料を1回送って1回答える」だけなので、費用が事前に見積もれます。
