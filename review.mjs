#!/usr/bin/env node
// Fable 5.2 によるレビュー（Anthropic API・自分の API キーで実行）
//
// 使い方は https://github.com/tetsuo-m/fable-review の README.md を参照。
//   node review.mjs --diff                 # main との差分をレビュー（レビューしたいリポジトリの中で実行）
//   node review.mjs src/core/kyoshitsu.ts definitions/r2-510/kyoshitsu.json \
//        --pdf 告示510号.pdf --focus "有効排煙量の式を告示と照合"
//
// API キーは環境変数 ANTHROPIC_API_KEY から読む。キーをファイルに書いたりコミットしたりしない。

import Anthropic from "@anthropic-ai/sdk";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import readline from "node:readline/promises";

// ---- 設定 ---------------------------------------------------------------
const DEFAULT_MODEL = "claude-fable-5-2";
// 料金（米ドル / 100万トークン）。2026-11 時点の Fable 5.2 の定価。
const PRICE = { "claude-fable-5-2": { input: 8, output: 40 } };
const CONFIRM_ABOVE_USD = 1.0; // 入力だけでこれを超える見積もりなら確認を求める
const MAX_OUTPUT_TOKENS = 64000;

// 全アプリ共通の観点。アプリごとの分野（法令・基準の名前など）は、各リポジトリの
// .github/fable-review.md（--context で変更可）と CLAUDE.md から読み込んで足す。
const SYSTEM_PROMPT = `あなたは、建築・電気設備の設計者向けの業務アプリをレビューする担当者です。設計の基準（法令・告示・規程・メーカー資料など）に詳しい審査担当者の目と、コードレビューができる技術者の目の両方で見てください。
アプリの分野と、照合すべき基準は「<repository_context>」と「<repository_rules>」に書かれています（無ければ資料から読み取ってください）。
渡された資料（差分・ファイル・基準の原文PDF）だけを根拠に、次の観点でレビューしてください。

1. 基準との照合：式・係数・表・条番号・号の番号・改正の反映が、原文と一致しているか。原文が渡されていない部分は「原文が無いため未確認」と書き、記憶で断定しない。
2. 式と単位：単位の取り違え、丸め、場合分け（以上・未満・超える）の境界、最大・最小の取り方。
3. コードの正しさ：計算の誤り、入力の取り違え、エラー時に結論を出してしまう処理、元のデータを壊す処理、テストの抜け。
4. リポジトリの決まり（CLAUDE.md・repository_context）に反していないか。

出力は日本語の Markdown で、次の形にしてください。
- 冒頭に「総評」を3行以内。
- 指摘は「重大」「要確認」「軽微」の3段階に分け、各指摘に「場所（ファイル名:行 または 定義データのキー）」「根拠（基準の条・頁、または原文の該当文）」「理由」「直し方の案」を書く。
- 根拠が渡された資料に無い指摘は、必ず「要確認」に入れ、その旨を書く。
- 最後に「確認できなかったこと」を列挙する（資料が足りず判断できなかった点）。
指摘が無い観点は「指摘なし」と書いてください。読み手は建築・電気の設計者で、プログラムの専門家ではありません。平易に書いてください。`;

// ---- 引数 ---------------------------------------------------------------
function parseArgs(argv) {
  const o = { files: [], pdfs: [], diff: null, context: ".github/fable-review.md", focus: "", effort: "high", model: DEFAULT_MODEL, out: null, yes: false, dryRun: false, localEstimate: false, maxUsd: null };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    const next = () => {
      if (i + 1 >= argv.length) fail(`${a} の後に値が必要です`);
      return argv[++i];
    };
    if (a === "--diff") {
      // 次が "-" で始まらなければ比較元として使う
      o.diff = argv[i + 1] && !argv[i + 1].startsWith("-") ? argv[++i] : "origin/main";
    } else if (a === "--pdf") o.pdfs.push(next());
    else if (a === "--focus") o.focus = next();
    else if (a === "--context") o.context = next();
    else if (a === "--effort") o.effort = next();
    else if (a === "--model") o.model = next();
    else if (a === "--out") o.out = next();
    else if (a === "--max-usd") o.maxUsd = Number(next());
    else if (a === "--yes" || a === "-y") o.yes = true;
    else if (a === "--dry-run" || a === "--count-only") o.dryRun = true;
    else if (a === "--local-estimate") o.localEstimate = true;
    else if (a === "--help" || a === "-h") {
      console.log(fs.readFileSync(new URL("./README.md", import.meta.url), "utf8"));
      process.exit(0);
    } else if (a.startsWith("-")) fail(`知らないオプションです: ${a}`);
    else o.files.push(a);
  }
  if (!["low", "medium", "high", "xhigh", "max"].includes(o.effort)) fail("--effort は low / medium / high / xhigh / max のどれかです");
  if (!o.diff && o.files.length === 0 && o.pdfs.length === 0) fail("レビューするもの（--diff、ファイル、--pdf）を1つ以上指定してください。--help で使い方を表示します。");
  return o;
}

function fail(msg) {
  console.error(`エラー: ${msg}`);
  process.exit(1);
}

// ---- 資料の収集 -----------------------------------------------------------
// npm run で動かしたときは、コマンドを打った場所を基準にする
const baseDir = process.env.INIT_CWD || process.cwd();
const repoRoot = (() => {
  try {
    return execFileSync("git", ["rev-parse", "--show-toplevel"], { cwd: baseDir, encoding: "utf8" }).trim();
  } catch {
    return baseDir;
  }
})();

function git(args) {
  return execFileSync("git", args, { cwd: repoRoot, encoding: "utf8", maxBuffer: 256 * 1024 * 1024 });
}

// ディレクトリを渡されたら、その下の git 管理下のファイルに展開する
function expandFiles(list) {
  const out = [];
  for (const f of list) {
    const abs = path.resolve(baseDir, f);
    if (!fs.existsSync(abs)) fail(`ファイルが見つかりません: ${f}`);
    if (fs.statSync(abs).isDirectory()) {
      const rel = path.relative(repoRoot, abs) || ".";
      const listed = git(["ls-files", "--", rel]).split("\n").filter(Boolean).map((p) => path.join(repoRoot, p));
      out.push(...listed);
    } else out.push(abs);
  }
  return [...new Set(out)];
}

function isProbablyText(buf) {
  return !buf.subarray(0, 8000).includes(0);
}

function buildContent(o) {
  const blocks = [];
  const summary = [];

  for (const p of o.pdfs) {
    const abs = path.resolve(baseDir, p);
    if (!fs.existsSync(abs)) fail(`PDF が見つかりません: ${p}`);
    const data = fs.readFileSync(abs).toString("base64");
    blocks.push({ type: "document", source: { type: "base64", media_type: "application/pdf", data }, title: path.basename(abs) });
    summary.push(`PDF: ${path.basename(abs)}`);
  }

  const ctx = path.resolve(repoRoot, o.context);
  if (fs.existsSync(ctx)) {
    blocks.push({ type: "text", text: `<repository_context file="${o.context}">\n${fs.readFileSync(ctx, "utf8")}\n</repository_context>` });
    summary.push(`分野: ${o.context}`);
  }

  const claudeMd = path.join(repoRoot, "CLAUDE.md");
  if (fs.existsSync(claudeMd)) {
    blocks.push({ type: "text", text: `<repository_rules file="CLAUDE.md">\n${fs.readFileSync(claudeMd, "utf8")}\n</repository_rules>` });
    summary.push("決まり: CLAUDE.md");
  }

  if (o.diff) {
    let diff;
    try {
      diff = git(["diff", `${o.diff}...HEAD`]);
    } catch (e) {
      fail(`git diff ${o.diff}...HEAD に失敗しました。比較元のブランチ名を確かめてください（例: --diff origin/main）。\n${e.message}`);
    }
    if (!diff.trim()) fail(`${o.diff} との差分がありません。`);
    blocks.push({ type: "text", text: `<diff base="${o.diff}">\n${diff}\n</diff>` });
    summary.push(`差分: ${o.diff}...HEAD（${diff.split("\n").length} 行）`);
  }

  for (const abs of expandFiles(o.files)) {
    const rel = path.relative(repoRoot, abs);
    const buf = fs.readFileSync(abs);
    if (abs.toLowerCase().endsWith(".pdf")) {
      blocks.push({ type: "document", source: { type: "base64", media_type: "application/pdf", data: buf.toString("base64") }, title: rel });
      summary.push(`PDF: ${rel}`);
    } else if (isProbablyText(buf)) {
      blocks.push({ type: "text", text: `<file path="${rel}">\n${buf.toString("utf8")}\n</file>` });
      summary.push(`ファイル: ${rel}`);
    } else {
      console.warn(`（文字のファイルではないので飛ばします: ${rel}）`);
    }
  }

  const request = o.focus ? `特に見てほしい点：${o.focus}\n\n上の資料をレビューしてください。` : "上の資料をレビューしてください。";
  blocks.push({ type: "text", text: request });
  return { blocks, summary };
}

// ---- 実行 ---------------------------------------------------------------
function usd(n) {
  return `$${n.toFixed(2)}`;
}

async function confirm(question) {
  if (!process.stdin.isTTY) return false;
  const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
  const ans = (await rl.question(question)).trim().toLowerCase();
  rl.close();
  return ans === "y" || ans === "yes";
}

// API を呼ばずに、文字数から入力トークンを概算する（--local-estimate）。
// 目安：日本語など ASCII 以外は 1 文字≒1 トークン、ASCII は 3.5 文字≒1 トークン。PDF は 1 ページ≒3,000 トークン（文字＋画像、多めに見る）。
// 実際の数とは ±30% ほど違うことがある。
function localEstimate(blocks) {
  let tokens = 0;
  let pdfPages = 0;
  const textOf = (str) => {
    let ascii = 0, other = 0;
    for (const ch of str) (ch.codePointAt(0) < 128 ? ascii++ : other++);
    return other + ascii / 3.5;
  };
  tokens += textOf(SYSTEM_PROMPT);
  for (const b of blocks) {
    if (b.type === "text") tokens += textOf(b.text);
    else if (b.type === "document") {
      const raw = Buffer.from(b.source.data, "base64").toString("latin1");
      const pages = Math.max(1, (raw.match(/\/Type\s*\/Page(?!s)/g) || []).length);
      pdfPages += pages;
      tokens += pages * 3000;
    }
  }
  return { tokens: Math.ceil(tokens), pdfPages };
}

async function main() {
  const o = parseArgs(process.argv.slice(2));

  if (o.localEstimate) {
    // 外部に出せない資料のための概算。API キーは読まず、どこにも送らない。
    const { blocks, summary } = buildContent(o);
    const price = PRICE[o.model];
    console.log("概算する資料（どこにも送りません）:");
    for (const s of summary) console.log(`  - ${s}`);
    const { tokens, pdfPages } = localEstimate(blocks);
    const inCost = price ? (tokens / 1e6) * price.input : NaN;
    console.log(`入力: 概算 ${tokens.toLocaleString()} トークン${pdfPages ? `（PDF ${pdfPages} ページを含む）` : ""}${price ? `、入力分 概算 ${usd(inCost)}` : ""}。実際とは ±30% ほど違うことがあります。`);
    console.log("ローカル概算なので、Anthropic には何も送っていません（費用ゼロ）。");
    if (process.env.GITHUB_STEP_SUMMARY) {
      fs.appendFileSync(process.env.GITHUB_STEP_SUMMARY, `# Fable レビュー：ローカル概算（送信なし）\n\n- 資料: ${summary.join(" / ")}\n- 入力: 概算 ${tokens.toLocaleString()} トークン${price ? `（入力分 概算 ${usd(inCost)}）` : ""}。実際とは ±30% ほど違うことがある\n- Anthropic には何も送っていない\n`);
    }
    return;
  }

  if (!process.env.ANTHROPIC_API_KEY) {
    fail("環境変数 ANTHROPIC_API_KEY が設定されていません。fable-review の README.md の「API キー」を見てください。");
  }

  const client = new Anthropic();
  const { blocks, summary } = buildContent(o);
  const messages = [{ role: "user", content: blocks }];
  const price = PRICE[o.model];

  console.log(o.dryRun ? "トークン数を数えるために Anthropic に送る資料（レビューは作らない）:" : "レビューに送る資料:");
  for (const s of summary) console.log(`  - ${s}`);

  // レビューの前にトークン数を数えて、費用の見積もりを出す。
  // 数えるために資料は Anthropic に送られる（数えるのは無料・レビューは作らない）。外部に出せない資料は --local-estimate を使う。
  const { input_tokens } = await client.messages.countTokens({ model: o.model, system: SYSTEM_PROMPT, messages });
  const inCost = price ? (input_tokens / 1e6) * price.input : NaN;
  console.log(`入力: 約 ${input_tokens.toLocaleString()} トークン${price ? `（入力分 約 ${usd(inCost)}。出力は普通 1〜3万トークンで $0.4〜1.2 程度）` : ""}`);
  if (input_tokens > 800_000) fail("資料が大きすぎます（100万トークンの上限に近い）。ファイルや差分を分けてレビューしてください。");

  if (o.dryRun) {
    console.log("トークン計数のみなので、ここで止めます。資料は数えるために Anthropic に送りましたが、レビューは作っておらず、費用はかかっていません。");
    return;
  }
  if (price && o.maxUsd != null && inCost > o.maxUsd) {
    fail(`入力だけで ${usd(inCost)} かかり、上限 ${usd(o.maxUsd)}（--max-usd）を超えるので止めました。`);
  }
  if (price && inCost > CONFIRM_ABOVE_USD && !o.yes) {
    const ok = await confirm(`入力だけで ${usd(inCost)} かかります。続けますか？ [y/N] `);
    if (!ok) fail("中止しました（確認なしで進めるには --yes を付けます）。");
  }

  console.log(`${o.model}（effort=${o.effort}）でレビュー中です。数分かかることがあります…`);
  const started = Date.now();
  const timer = setInterval(() => process.stdout.write("."), 10_000);

  let msg;
  try {
    // 長い出力になりうるので streaming。安全上の理由で断られた場合は、サーバー側で別モデルに引き継ぐ（fallbacks: "default"）。
    const stream = client.beta.messages.stream({
      model: o.model,
      max_tokens: MAX_OUTPUT_TOKENS,
      system: SYSTEM_PROMPT,
      messages,
      output_config: { effort: o.effort },
      betas: ["server-side-fallback-2026-07-01"],
      fallbacks: "default",
    });
    msg = await stream.finalMessage();
  } finally {
    clearInterval(timer);
  }
  process.stdout.write("\n");

  if (msg.stop_reason === "refusal") {
    fail(`モデルがこの依頼を断りました（${msg.stop_details?.category ?? "理由不明"}）。資料を分けるか、--focus の書き方を変えてみてください。`);
  }
  const text = msg.content.filter((b) => b.type === "text").map((b) => b.text).join("\n");
  const fellBack = (msg.usage.iterations ?? []).some((it) => it.type === "fallback_message");
  const u = msg.usage;
  const cost = price && !fellBack ? ((u.input_tokens + (u.cache_creation_input_tokens ?? 0)) / 1e6) * price.input + (u.output_tokens / 1e6) * price.output : NaN;
  const minutes = ((Date.now() - started) / 60000).toFixed(1);

  const stamp = new Date().toISOString().replace(/[-:]/g, "").replace("T", "-").slice(0, 13);
  const outDir = o.out ? path.resolve(baseDir, o.out) : path.join(repoRoot, "reviews");
  fs.mkdirSync(outDir, { recursive: true });
  const outFile = path.join(outDir, `fable-review-${stamp}.md`);
  const head = [
    `# Fable レビュー ${new Date().toLocaleString("ja-JP", { timeZone: "Asia/Tokyo" })}`,
    "",
    `- モデル: ${msg.model}${fellBack ? "（Fable が断ったため、別モデルが引き継いで回答）" : ""}・effort=${o.effort}`,
    `- 資料: ${summary.join(" / ")}`,
    o.focus ? `- 観点: ${o.focus}` : null,
    `- トークン: 入力 ${u.input_tokens.toLocaleString()}・出力 ${u.output_tokens.toLocaleString()}${Number.isFinite(cost) ? `（約 ${usd(cost)}）` : ""}・所要 ${minutes} 分`,
    msg.stop_reason === "max_tokens" ? "- 注意: 出力が上限で切れています。資料を分けてやり直してください。" : null,
    "",
    "---",
    "",
  ].filter((l) => l !== null);
  fs.writeFileSync(outFile, head.join("\n") + text + "\n");

  console.log(`保存しました: ${path.relative(baseDir, outFile)}`);
  if (process.env.GITHUB_OUTPUT) fs.appendFileSync(process.env.GITHUB_OUTPUT, `review_file=${outFile}\n`);
  console.log(`入力 ${u.input_tokens.toLocaleString()}・出力 ${u.output_tokens.toLocaleString()} トークン${Number.isFinite(cost) ? `、約 ${usd(cost)}` : ""}（${minutes} 分）`);
  if (process.env.GITHUB_STEP_SUMMARY) fs.appendFileSync(process.env.GITHUB_STEP_SUMMARY, head.join("\n") + text + "\n");
}

// API のエラーを、何をすればよいかが分かる言葉にして終える
function explainError(e) {
  if (e instanceof Anthropic.AuthenticationError) fail("API キーが正しくありません（401）。キーを作り直して設定し直してください。");
  if (e instanceof Anthropic.PermissionDeniedError) fail(`このキーではこのモデルを使えません（403）。\n${e.message}`);
  if (e instanceof Anthropic.RateLimitError) fail("利用の上限に当たりました（429）。少し待ってからやり直してください。");
  if (e instanceof Anthropic.BadRequestError) fail(`リクエストが受け付けられませんでした（400）。クレジット残高が無いときもこのエラーになります。\n${e.message}`);
  if (e instanceof Anthropic.APIConnectionError) fail("API に接続できませんでした。ネットワークを確かめてください。");
  if (e instanceof Anthropic.APIError) fail(`API のエラーです（${e.status ?? "不明"}）。時間をおいてやり直してください。\n${e.message}`);
  console.error(e);
  process.exit(1);
}

main().catch(explainError);
