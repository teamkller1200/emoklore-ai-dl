# シナリオ変換パイプライン設計

## 目的

シナリオ本文の読み込み、PDFの文字抽出、LLMによる項目作成、権利メモの確認を、アプリの外で事前に行う。AIDLは変換済みのJSONだけをカタログとして読み、ホストは一覧から選んでルームを作る。

アプリ内では次を行わない。

- シナリオファイルの選択と本文の読み込み
- LLMによるシナリオ項目の下書き作成
- 変換済みJSONの登録、編集、削除

既存の `data/emoklore.sqlite` の `scenarios` 行は消さない。新規ルーム作成ではカタログのシナリオだけを選び、作成時にDBへ複製する。既存のセッションは保存済みの `scenario_id` のまま動かす。

## 全体の流れ

```
入力 (.txt / .md / .pdf)
  │
  ├─ 1. 文字抽出      テキストはそのまま、PDFは pdfjs-dist で抽出
  │
  ├─ 2. LLM下書き     title / summary / publicHandout / npcs / scenes / mysteries
  │
  ├─ 3. 検査          スキーマ、必須項目、感情名、共鳴表の長さ
  │
  ├─ 4. ホスト確認    出力JSONを手で直し、licenseNote を記入
  │
  └─ 5. カタログ配置  scenarios/<id>.json
                              │
                              ▼
                 AIDLサーバー GET /api/scenarios
                              │
                              ▼
                 ルーム作成時にDBへ複製して固定
```

## 入出力

### 入力

- `.txt` と `.md` はUTF-8として読む
- `.pdf` は `pdfjs-dist` の `getDocument` でページごとのテキストを連結する。`cMapUrl` と `standardFontDataUrl` を指定しないと日本語が抽出されない
- 抽出文字が200文字未満のPDFは、スキャン画像のPDFとみなしてエラーにする。OCRは対象外とし、テキスト化したファイルを入力し直す
- 出力先は `scenarios/<id>.json` とする。公式シナリオや有志シナリオの本文をリポジトリに入れないため、`scenarios/` と `scenario_original/` は `.gitignore` の対象にする

### 出力JSON

1シナリオを1ファイルにする。ファイル名は `<id>.json`、`id` は英小文字・数字・ハイフン・アンダースコアだけを使い、JSON内の `id` とファイル名を一致させる。

```json
{
  "schemaVersion": 1,
  "id": "toudai_no_ka",
  "title": "灯台の怪",
  "summary": "舞台・推奨人数・想定時間を1〜3文で",
  "body": "シナリオ本文",
  "publicHandout": "全PLに最初に見せてよい導入文",
  "secretHandouts": {
    "pc_1": "PC1用の秘匿ハンドアウト"
  },
  "npcs": [
    { "id": "npc_1", "name": "佐伯", "initial": "佐", "note": "設定メモ", "voice": "70代の男性。低くしわがれた声。" }
  ],
  "scenes": [
    { "name": "灯台の入口", "note": "セッション開始時" },
    { "name": "灯室", "note": "階段を上りきったとき" }
  ],
  "mysteries": [
    {
      "id": "m_1",
      "name": "怪異名",
      "emotion": "恐怖",
      "resonanceTable": ["1", "2", "3", "4", "5", "6"],
      "possessionNote": "憑依時の扱い"
    }
  ],
  "customSkills": [],
  "licenseNote": "入手元、作者、改変可否、配布条件"
}
```

- `schemaVersion` は1とする
- `title` と `body` は空にしない
- `mysteries[].emotion` は `src/rules/index.ts` の `findEmotion` で見つかる名前だけを許す。見つからない怪異は除外するか、ホストが名前を直す
- `mysteries[].resonanceTable` は空配列か6要素にする
- `secretHandouts` のキーは、部屋作成時にPCへ割り当てるIDとして使う
- `npcs[].voice` は読み上げの声の説明で、性別・年代・高さ・声質を1文で書く。省略すると、名前と `note` から声が作られる。PLには送られない
- `scenes` は背景画像を切り替える単位で、登場順に並べる。先頭がセッション開始時の場面になる
  - `name` は背景画像のファイル名とPLの画面に使う。重複とファイル名に使えない文字は検査でエラーになる。真相や結末が分かる名前にしない
  - `note` には、いつその場面に切り替えるかを書く。AI-DLだけが読む
  - `scenes` を省略したJSONも読める。その場合は背景画像のファイル名が場面の一覧になる
- 判定指定一覧は、セッション側が読む形式を決めてから `schemaVersion` を上げて追加する

### 画像

ホストはNPCと背景の画像を、JSONと同じ場所の `<id>` フォルダーに置く。JSONには何も書かなくてよい。

```
scenarios/
├─ toudai_no_ka.json
└─ toudai_no_ka/
   ├─ npc/佐伯.png      NPCの name（または id）をファイル名にする
   ├─ npc/佐伯_怒.png   表情差分（任意）。末尾に _喜、_怒、_哀、_驚 を付ける
   └─ bg/灯台の入口.png  scenesのnameをファイル名にする
```

- 形式はPNG、JPEG、WebP、1枚5 MBまで。読めない画像は飛ばされ、ファイル名と理由がサーバーログに出る
- 画像はルームを作るときに `data/uploads/` へ複製される。あとから置いた画像は、作成済みのルームには反映されない
- `npcs` にも `scenes` にもない名前の画像は読まれず、サーバーログに警告が出る
- ルーム作成で「最初の場面名」を空欄にすると、`scenes` の先頭の場面から始まる。`scenes` がなければ「導入」になる
- 以降は、行動宣言のたびにgate（spec.md 6.6節）が `note` の条件を見てPCごとに切り替えるか、ホストが操作パネルの「DL描写」で場面を選ぶと切り替わる
- NPCの画像は、そのNPCのセリフと話者の一覧に表示される。セリフの表情に合う差分があれば、差分が表示される。PLの画面には、最初のセリフが公開されてから出る
- 話す《怪異》にも画像を付けるときは、`npcs` に加える
- 場面名は複製後のURLに含まれず、PLには現在の場面の画像だけが送られる

## CLI

変換はNode.jsのスクリプトで行い、アプリのHTTPサーバーからは呼ばない。

### 変換

```
node scripts/scenario-convert.ts <入力ファイル> --id <id> [--title <題名>] [--license <権利メモ>] [--out <出力パス>]
```

1. 入力を読み、文字を抽出する
2. 既存の `src/server/ai/scenario-draft.ts` の `draftScenarioFromText` と同じ処理でLLMに項目を作らせる
3. `normalizeScenarioDraft` と同じ規則でLLMの出力を整える
4. 検査に通ったらJSONを書く。LLMの呼び出しに失敗した場合は何も書かず、終了コード1で終わる。旧UIにあった「本文だけ登録」のフォールバックは行わない

LLMの接続先は環境変数で指定する。

| 環境変数 | 既定値 | 内容 |
| --- | --- | --- |
| `LLM_URL` | `http://127.0.0.1:47831/v1` | OpenAI互換APIのベースURL |
| `LLM_MODEL` | なし（必須） | リクエストの `model` |
| `LLM_API_KEY` | 空 | `Authorization: Bearer` で送るキー |

出力先の既定値は `scenarios/<id>.json` とする。

### 検査

```
node scripts/scenario-convert.ts --check <JSONファイルまたはディレクトリ>
```

- ホストが手で直したJSONを検査する
- エラーがある場合はファイル名と項目名を1行ずつ出して終了コード1で終わる
- 警告は終了コード0のまま出す。`licenseNote` が空の場合は警告にする

## サーバー側の変更

1. `createAppServer` の設定に `scenarioCatalogDir` を足す。既定値は `join(dirname(dbPath), 'scenarios')`、`src/server/index.ts` は `SCENARIO_DIR` または `cwd/scenarios` を渡す
2. `GET /api/scenarios` はカタログディレクトリの `*.json` を読み、検査に通ったものだけを返す。壊れたファイルはファイル名と理由をサーバーログに出し、一覧には出さない
3. 一覧のレスポンスは秘密を漏らさないよう、本文と秘匿ハンドアウトを除く。返す項目は `id`、`title`、`summary`、`npcCount`、`mysteryCount`、`bodyLength`、`licenseNote` とする
4. `POST /api/rooms` の `scenarioId` はカタログから探し、未指定または見つからない場合は400を返す。見つかったら `scenarios` テーブルへ新しい内部IDで複製し、`owner_id` をホストのプレイヤーIDにして、そのIDを `sessions.scenario_id` に入れる
   - 複製した行は部屋ごとに独立する。セッション準備画面の編集でカタログJSONを書き換えない
   - カタログ側のファイルを書き換えても、作成済みの部屋の内容は変わらない
5. `/api/scenarios/draft` と、`POST`・`PUT`・`DELETE /api/scenarios` を削除する
6. ルーム作成画面のシナリオ選択は、一覧APIが返すメタデータだけで表示できるようにする。本文と秘匿ハンドアウトは部屋作成後にホストだけが取得する

## 権利と秘密の扱い

- `licenseNote` に入手元、作者、改変可否、配布条件を記入する。空のままにしない
- 変換済みJSONは `scenarios/` に置き、gitへ追加しない
- 一覧APIは認証済みの全プレイヤーが呼べるため、本文と秘匿ハンドアウトを一覧に含めない
- シナリオ本文をLLMへ送るのは事前変換時だけとする。セッション中に本文を外部のLLMへ送らない

## テスト

- 検査関数に `assert` の自己チェックを付け、正常なJSON、`schemaVersion` 違い、`title` 空、感情名の誤り、共鳴表の長さ違いを確かめる
- 偽LLMサーバーを `phase0/mock-server.mjs` のように立て、CLIの成功と失敗、失敗時にファイルを書かないことを確かめる
- サーバーテストで、カタログの読み込み、壊れたファイルの除外、ルーム作成時の複製、一覧に本文と秘匿ハンドアウトが含まれないことを確かめる
- e2e テストは一時カタログへJSONを書いてから `scenarioId` を渡す

## 今回のUI変更との関係

`src/client/views/ScenarioManager.tsx` は変換済みシナリオを表示するだけにする。`src/client/views/LobbyView.tsx` のルーム作成では、一覧からシナリオを選ぶことを必須にし、その場での簡易作成の入力欄を外した。
