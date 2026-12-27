# エモクロア AI-DL

ローカルLLMがディーラー（DL、ゲームマスター）を担当し、友人数名とオンラインで『エモクロアTRPG』を遊ぶためのWebアプリです。

ダイスと数値の計算はルールエンジンが受け持ち、LLMは物語の描写とNPCのセリフを担当します。DLとNPCのセリフは、別々の声で読み上げられます。

> [!NOTE]
> 個人が作った非公式のツールで、現在も制作中です。残りの作業は [ROADMAP.md](ROADMAP.md) にあります。

## 主な機能

### AIがDLを担当する

- 参加者の行動宣言を受けて、AI-DLが情景とNPCのセリフを書く
- 判定が必要かどうかをAI-DLが判断し、参加者に判定を依頼する
- それまでの出来事を要約と事実のメモに残し、続きの描写に使う
- 場面はキャラクターごとに切り替わり、背景画像も変わる
- ルールの質問に、公式ルールブックの節の名前を付けて答える（事前にルールブックの取得が必要）

### ルールの計算はアプリがする

- 技能判定、共鳴判定、憑依判定、対抗判定
- HP・MP、状態、ラウンド進行、［∞残響］の処理
- ダイスはサーバーが振り、結果を全員に表示する

### キャラクターを作って使い続ける

- 能力値、技能、共鳴感情の制約を確かめながら作れるウィザード
- JSONでの書き出しと読み込み
- ココフォリア駒の形式でのコピー（実際のココフォリアへの貼り付けは未確認）
- 練習用のダイスを振れるルール説明

### 声と画像で演出する

- [Irodori-TTS](https://github.com/Aratako/Irodori-TTS) による読み上げ。NPCの声は、文章で説明するか録音を渡して作る
- NPCの画像と表情差分、場面ごとの背景画像
- 音量とオンオフは、参加者がそれぞれ設定できる

### ホストが進行を直せる

- DLの発言の作り直しと書き換え、指定した発言までの巻き戻し
- HP・MPなどの数値の修正、DLへの非公開の指示
- 秘匿ハンドアウトの固有名詞が全体向けの描写に出たときの、表示前の確認
- 扱ってほしくない題材の登録と、展開を和らげる「ストップ」ボタン
- ログのHTML・テキストでの書き出し

## 必要なもの

| 要素 | 内容 |
| --- | --- |
| Node.js | 26で開発・動作確認 |
| LLM | ツール呼び出しに対応し、コンテキスト長が32kトークン以上あるOpenAI互換APIのサーバー |
| 読み上げ（任意） | [irodori-cpu](https://github.com/nyosegawa/irodori-cpu)。なければ文字だけで進む |
| シナリオ | `.txt`、`.md`、`.pdf` のいずれか。このリポジトリには含まれない |

開発に使っているPCは、Windows 11、Ryzen 7 5700X、RAM 64 GB、VRAM 10 GBです。LLMは [Strata](https://github.com/Niko1221/Strata) で Qwen4-35B-A3B を動かしています。`AI.bat` は作者のPC専用の起動ファイルで、ほかのPCではパスの書き換えが必要です。

## はじめかた

### 1. インストールする

```sh
git clone https://github.com/teamkller1200/emoklore-ai-dl.git
cd emoklore-ai-dl
npm install
npm run rulebook
```

`npm run rulebook` は、公式サイトからルールブックを取得し、手元の `data/rulebook.json` に保存します。ルールの質問への回答にだけ使われます。省略すると、アプリが持つルールの数値だけをもとに答えます。

### 2. シナリオを変換する

LLMサーバーを起動してから実行します。

PowerShell:

```powershell
$env:LLM_MODEL = "モデル名"
node scripts/scenario-convert.ts シナリオ.txt --id my_scenario --license "入手元、作者、利用条件"
```

bash:

```sh
LLM_MODEL="モデル名" node scripts/scenario-convert.ts シナリオ.txt --id my_scenario --license "入手元、作者、利用条件"
```

`scenarios/my_scenario.json` が作られます。内容を確かめて、間違いがあれば直してください。直したファイルは `node scripts/scenario-convert.ts --check scenarios` で検査できます。

変換するとき、シナリオの本文は `LLM_URL` のサーバーへ送られます。JSONの項目と画像の置き場所は [docs/scenario-pipeline.md](docs/scenario-pipeline.md) にあります。

### 3. 起動する

```sh
npm run build
npm start
```

1. ブラウザで `http://localhost:3000` を開き、表示名を入力する
2. ロビーの「LLM設定」で、LLMの接続先とモデル名を確かめる
3. シナリオを選んでルームを作り、ルームIDと合言葉を友人に伝える
4. 全員がそろったら「セッション開始」を押す

### 友人に接続してもらう

[Tailscale](https://tailscale.com/) などで、友人だけが接続できるようにしてください。

> [!WARNING]
> 誰でも開けるURLでは公開しないでください。アプリを開いた人は誰でも利用者登録ができ、ホストでなくてもLLMと読み上げの接続先を変更できます。

## 環境変数

| 変数 | 既定値 | 内容 |
| --- | --- | --- |
| `PORT` | `3000` | 待ち受けるポート |
| `HOST` | `0.0.0.0` | 待ち受けるアドレス。`127.0.0.1` にすると、このPCからだけ接続できる |
| `DATA_DIR` | `data` | データベース、アップロードした画像、ルールブックの保存先 |
| `SCENARIO_DIR` | `scenarios` | 変換済みシナリオの置き場所 |
| `LLM_URL` | `http://127.0.0.1:47831/v1` | LLMの接続先。アプリでは初回起動時だけ使われ、以降は設定画面で変える |
| `TTS_URL` | `http://127.0.0.1:8081/v1` | 読み上げの接続先。設定画面で保存した値が優先される |
| `LLM_MODEL` | なし | シナリオ変換で使うモデル名（変換時は必須） |
| `LLM_API_KEY` | なし | シナリオ変換で使うAPIキー |

## 開発

TypeScript、React、WebSocket、SQLiteで作っています。

```sh
npm run dev:server   # サーバー（ポート3000）
npm run dev:client   # 画面（ポート5173）。別のターミナルで実行する
npm test
npm run typecheck
```

| パス | 内容 |
| --- | --- |
| `src/rules/` | ルールエンジン |
| `src/server/` | サーバーとAI-DL |
| `src/client/` | 画面 |
| `scripts/` | シナリオの変換 |
| `phase0/` | LLMと読み上げの検証スクリプトと結果 |
| [spec.md](spec.md) | 仕様書 |

## 非公式のツールです

本アプリは、ダイスタス・チームが公開している「『エモクロアTRPG』二次創作ガイドライン」に従って個人が作った非公式のツールです。ダイスタス・チームは、本アプリの制作・監修に関わっていません。

- ルールブックの本文はリポジトリに含めていません。ルールは公式ルールブックを参照してください: https://emoklore.dicetous.com/rulebook/
- 二次創作ガイドライン: https://emoklore.dicetous.com/guideline

本作品は『エモクロアTRPG』の二次創作物です。
『エモクロアTRPG』は、ダイスタス・チームの著作物です。

## ダイスタス・コモンズ

本作品（spec.md のルールデータ、追加ルールを含む）の利用条件は次のとおりです。

| 項目 | 条件 |
| --- | --- |
| クレジット表示 | 要（制作：teamkller） |
| 改変利用 | 許可 |
| 公演利用 | 許可（収益化OK） |
| 営利利用 | 不可 |
