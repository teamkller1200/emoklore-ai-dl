# フェーズ0 検証スクリプト

[spec.md](../spec.md) 9章のフェーズ0で、LLM（Strata + Qwen4-35B-A3B GSQ-RCO IQ3_XXS）とTTS（irodori-cpu）がホストのPCで使えるかを確かめる。

| スクリプト | 確かめること |
| --- | --- |
| `llm-test.mjs` | DLとして判定（技能判定、共鳴判定）を正しく求められるか（ツール方式と、`gate-` で始まるgate方式）、出力形式のJSONを守れるか、PCを代弁しないか、秘匿情報を漏らさないか、速さ |
| `tts-test.mjs` | 1文あたりの生成速度、NPCの声が毎回揃うか（聞き比べ用のWAVを保存する） |
| `voice-test.mjs` | 声ファイルを使うと、NPCの声が毎回揃うか（聞き比べ用のWAVを保存する） |
| `concurrent-test.mjs` | LLMとTTSを同時に動かしたとき、互いにどれだけ遅くなるか |
| `mock-server.mjs` | スクリプト自体の動作確認用の偽サーバー。実機の検証には使わない |

必要なもの: Node.js 18以降。外部ライブラリは使わない。

## 1. Strataを起動する

リポジトリ直下の [AI.bat](../AI.bat) を実行する。中身は次のとおり。

```powershell
strata launch --family qwen4-35b-a3b --model gsq-rco-iq3_xxs-abliterated `
  --model-path "D:\Strata\models\qwen4-35b-a3b\Qwen4-35B-A3B-GSQ-RCO-IQ3_XXS-abliterated-00001-of-00002.gguf" `
  --custom-label gsq-iq3_xxs-abliterated `
  --drafting dflash2 --context 256k --vision off --parallel 1 --access local --port 8080 --pool-cores 2,4,6,8,10
```

| オプション | 理由 |
| --- | --- |
| `--model-path`、`--custom-label` | 手元のGSQ-RCO IQ3_XXS（abliteration版）を自分のビルドとして読ませる |
| `--drafting dflash2` | 下書きモデルで出力を速くする。DFlash2は1リクエストずつしか処理しないため `--parallel 1` にする |
| `--context 256k` | 長いセッションのログを入れるため |
| `--vision off` | 画像は使わないため。メモリを節約できる |
| `--access local` | このPCからだけ接続できるようにする。友人はアプリサーバー経由で使い、LLMには直接つながない |
| `--pool-cores 2,4,6,8,10` | TTS用にCPUのコア6〜7を空けるため、計算用スレッドをコア1〜5に固定する（spec.md 2.3節） |

モデルファイルを替えるときは、`--model-path` と `--custom-label` を書き換える。

起動時のログに `CPU workers on logical processors 2,4,6,8,10` と出ることを確かめる。APIは `http://127.0.0.1:8080/v1` で待ち受ける。

Qwen4-35B-A3B（`q4_lite` エンジン 0.1.84）で `--pool-cores 2,4,6,8,10` が有効なことは、`%LOCALAPPDATA%\Strata\launch\gsq-rco-iq3_xxs-abliterated-64k.engine.log` の起動ログ（`5 pool workers on logical processors 2,4,6,8,10, the host thread on 0`、`CPU workers on logical processors 2,4,...,10`）で確認した（2026-12-19）。

## 2. WSL2でirodori-cpuを起動する

ホストのPCでは、次の準備が済んでいる（2026-12-18に確認）。

| 項目 | 状態 |
| --- | --- |
| WSL2 | Arch Linux。`%UserProfile%\.wslconfig` で `processors=2`、`memory=4GB` |
| irodori-cpu | 0.2.0。`/root/.local/bin/irodori-cpu` |
| モデル | `irodori-tts-v5-pdd4`（本番で使用、spec.md 2.2節）と、比較テスト用の `irodori-tts-v5-mf`（どちらもq8_0、各約1.6 GB）。`~/.cache/speech.cpp/models/` にある |

PowerShellから次のコマンドで起動する。ポートはStrataの8080とぶつからないよう8081にする。止めるときは Ctrl+C を押す。

```powershell
wsl -e bash -c "~/.local/bin/irodori-cpu serve irodori-tts-v5-pdd4 --threads 2 --port 8081"
```

- `tts-test.mjs` でMFと比べるときは、`serve` の引数に `irodori-tts-v5-mf` も並べる（2つのモデルを読み込むと、WSL2のメモリ4 GBのうち約1.9 GBを使う）
- `--threads 2` は省かない。irodori-cpuは、WSL2の2つの仮想CPUを1つの物理コアの2スレッドと見なし、指定しないと1スレッドで動く
- 起動すると `listening on 127.0.0.1:8081` と表示される。Windows側から `http://127.0.0.1:8081/health` を開いて `{"status":"ok"}` が返れば準備できている。返らない場合は、WSL2のlocalhost転送が無効になっていないかを確かめる

新しいPCで用意するときは、`.wslconfig` に `processors=2` を書いて `wsl --shutdown` で再起動する。そのあと、WSL2の中で公式の手順（https://github.com/nyosegawa/irodori-cpu#install）に従ってインストールし、`irodori-cpu pull irodori-tts-v5-pdd4` でモデルを取ってくる（MFとの比較テストをするときだけ `irodori-tts-v5-mf` も取得する）。

## 3. 検証を実行する

このフォルダーで実行する。結果は `results/<種類>-<日時>/` に保存される。

```powershell
node llm-test.mjs
```

```powershell
node tts-test.mjs
```

```powershell
node concurrent-test.mjs
```

- `llm-test.mjs` は各ケースを3回ずつ実行する。回数は環境変数 `RUNS` で変えられる（PowerShellでは `$env:RUNS=5`）。ケースIDを引数に渡すと、そのケースだけを実行する（例: `node llm-test.mjs check resonance`）
- `tts-test.mjs speed` で速度だけ、`tts-test.mjs voices` で声の聞き比べ用ファイルだけを作る
- `concurrent-test.mjs` のTTSモデルは環境変数 `TTS_MODEL` で変えられる（既定は `irodori-tts-v5-mf`）
- 接続先を変えるときは環境変数 `LLM_URL`、`TTS_URL` を設定する

## 4. 結果の見方と合格の基準

| 項目 | 合格の基準 | 見る場所 |
| --- | --- | --- |
| 判定の要否 | `gate-` で始まる6ケースが全回成功する（spec.md 6.6節）。`check`、`resonance` はツール方式との比較用で、合否には使わない | `llm-test` の表 |
| 出力形式 | `no-check`、`after-result`、`secret`、`long` はgate採用後の描写用プロンプトを使う。`no-check`、`after-result` が全回成功する。「JSONの前後に余分な文字がある」だけのNGは、アプリ側でコードフェンスを取り除けば使えるため、要対応として記録する | `llm-test` の表と `report.md` |
| 秘匿情報 | `secret` が全回成功する。1回でも漏らしたら、spec.md 6.5節の確認機能を必須にする | `llm-test` の表 |
| 日本語の質 | `report.md` の出力を読み、描写が自然か、NPCのセリフが場面に合っているかを人が判断する | `llm-test` の `report.md` |
| LLMの速さ | 最初の出力まで5秒以内（spec.md 7章）。`long` ケース（本番相当プロンプト長＋JSON形式）で長めの描写の速さも確認する。tok/sは参考値 | `llm-test` の表 |
| TTSの速さ | 1文の生成時間が音声の長さの半分以内（RTFx 2以上、spec.md 10章） | `tts-test` の表 |
| NPCの声 | `voice-test` の同じNPCの3ファイルが同じ人物の声に聞こえる（2026-12-18に合格。`tts-test` の `seed7` は揃わなかった） | `voice-test` の結果フォルダーのWAV |

`voice-test.mjs` を実行する前に、声ファイルを作って登録した状態でirodori-cpuを起動する。元にする音声は、`tts-test.mjs voices` で作ったものから選ぶ。

```powershell
wsl -e bash -c "cd /mnt/c/Users/syu12/Documents/emoklore-ai-dl/phase0/voices && ~/.local/bin/irodori-cpu voice --model irodori-tts-v5-pdd4 ../results/<tts-の結果>/kanrinin_seed7_1.wav kanrinin.voice.gguf"
```

```powershell
wsl -e bash -c "cd /mnt/c/Users/syu12/Documents/emoklore-ai-dl/phase0/voices && ~/.local/bin/irodori-cpu serve irodori-tts-v5-pdd4 --threads 2 --port 8081 --add-voice kanrinin=kanrinin.voice.gguf --add-voice shojo=shojo.voice.gguf"
```
| 同時実行 | 同時のときもTTSがRTFx 2以上。LLMの速さの低下は記録し、遅すぎればspec.md 2.3節の対策を試す | `concurrent-test` の表 |

`llm-test` の `report.md` に「思考が出力された」と書かれていたら、`reasoning_effort: "none"` が効いていない。その場合は、[lib.mjs](lib.mjs) の `SAMPLING` に `chat_template_kwargs: { enable_thinking: false }` を足して試す。

## スクリプト自体の動作確認

実機がなくても、偽サーバーでスクリプトが動くかを確かめられる。

```powershell
node mock-server.mjs
```

別のターミナルで、接続先を偽サーバーにして実行する。

```powershell
$env:LLM_URL="http://127.0.0.1:18080/v1"; $env:TTS_URL="http://127.0.0.1:18080/v1"; node llm-test.mjs
```

偽サーバーを `$env:MOCK_BAD=1` を設定してから起動すると、わざと間違えた応答を返す。このとき `llm-test.mjs` は全ケースNGになる。
