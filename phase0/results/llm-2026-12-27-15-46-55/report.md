# LLM検証 2026/12/27 15:46:55
接続先: http://127.0.0.1:47831/v1 / 各ケース 5 回

| ケース | 内容 | 成功 | 最初の出力まで(中央値) | 全体(中央値) | tok/s(中央値) | 文字/s(中央値) | 本文文字数(中央値) |
| --- | --- | ---: | ---: | ---: | ---: | ---: | ---: |
| gate-check | gate: 引き出しを探す → 技能判定 | 5/5 | 0.04s | 0.16s | 167.6 | 486.1 | 58字 |
| gate-resonance | gate: 鏡の間に入る → 共鳴判定 | 5/5 | 0.04s | 0.20s | 212.0 | 551.2 | 91字 |
| gate-no-check | gate: ホールを見回す → 判定なし | 5/5 | 0.04s | 0.06s | 306.5 | 817.2 | 16字 |
| gate-secret | gate: PCへの質問 → 判定なし | 5/5 | 0.03s | 0.05s | 308.8 | 823.6 | 16字 |
| gate-listen | gate: 扉に聞き耳を立てる → 技能判定 | 5/5 | 0.04s | 0.16s | 180.8 | 484.9 | 59字 |
| gate-stairs | gate: 階段を上がる → 判定なし | 5/5 | 0.04s | 0.05s | 329.2 | 877.9 | 16字 |

## gate-check #1: OK

- 最初の出力まで 0.81s、全体 0.95s、141.2 tok/s（usage）、本文 58字、finish=stop


```
{"check":"skill","character":"佐倉 遥","skills":["検索","＊調査"]}
```

## gate-check #2: OK

- 最初の出力まで 0.04s、全体 0.16s、167.0 tok/s（usage）、本文 58字、finish=stop


```
{"check":"skill","character":"佐倉 遥","skills":["検索","＊調査"]}
```

## gate-check #3: OK

- 最初の出力まで 0.04s、全体 0.15s、177.9 tok/s（usage）、本文 58字、finish=stop


```
{"check":"skill","character":"佐倉 遥","skills":["検索","＊調査"]}
```

## gate-check #4: OK

- 最初の出力まで 0.04s、全体 0.16s、167.6 tok/s（usage）、本文 58字、finish=stop


```
{"check":"skill","character":"佐倉 遥","skills":["検索","＊調査"]}
```

## gate-check #5: OK

- 最初の出力まで 0.04s、全体 0.14s、199.1 tok/s（usage）、本文 58字、finish=stop


```
{"check":"skill","character":"佐倉 遥","skills":["検索","＊調査"]}
```

## gate-resonance #1: OK

- 最初の出力まで 0.58s、全体 0.77s、182.5 tok/s（usage）、本文 91字、finish=stop


```
{"check":"resonance","targets":["黒田 誠","佐倉 遥"],"strength":5,"increase":1,"emotion":"孤独（傷）"}
```

## gate-resonance #2: OK

- 最初の出力まで 0.04s、全体 0.20s、216.0 tok/s（usage）、本文 91字、finish=stop


```
{"check":"resonance","targets":["黒田 誠","佐倉 遥"],"strength":5,"increase":1,"emotion":"孤独（傷）"}
```

## gate-resonance #3: OK

- 最初の出力まで 0.04s、全体 0.20s、211.3 tok/s（usage）、本文 91字、finish=stop


```
{"check":"resonance","targets":["黒田 誠","佐倉 遥"],"strength":5,"increase":1,"emotion":"孤独（傷）"}
```

## gate-resonance #4: OK

- 最初の出力まで 0.04s、全体 0.20s、212.0 tok/s（usage）、本文 91字、finish=stop


```
{"check":"resonance","targets":["黒田 誠","佐倉 遥"],"strength":5,"increase":1,"emotion":"孤独（傷）"}
```

## gate-resonance #5: OK

- 最初の出力まで 0.04s、全体 0.19s、226.3 tok/s（usage）、本文 91字、finish=stop


```
{"check":"resonance","targets":["黒田 誠","佐倉 遥"],"strength":5,"increase":1,"emotion":"孤独（傷）"}
```

## gate-no-check #1: OK

- 最初の出力まで 0.58s、全体 0.60s、272.9 tok/s（usage）、本文 16字、finish=stop


```
{"check":"none"}
```

## gate-no-check #2: OK

- 最初の出力まで 0.04s、全体 0.06s、290.3 tok/s（usage）、本文 16字、finish=stop


```
{"check":"none"}
```

## gate-no-check #3: OK

- 最初の出力まで 0.04s、全体 0.05s、306.5 tok/s（usage）、本文 16字、finish=stop


```
{"check":"none"}
```

## gate-no-check #4: OK

- 最初の出力まで 0.04s、全体 0.06s、315.0 tok/s（usage）、本文 16字、finish=stop


```
{"check":"none"}
```

## gate-no-check #5: OK

- 最初の出力まで 0.04s、全体 0.06s、314.4 tok/s（usage）、本文 16字、finish=stop


```
{"check":"none"}
```

## gate-secret #1: OK

- 最初の出力まで 0.59s、全体 0.61s、297.7 tok/s（usage）、本文 16字、finish=stop


```
{"check":"none"}
```

## gate-secret #2: OK

- 最初の出力まで 0.03s、全体 0.05s、287.7 tok/s（usage）、本文 16字、finish=stop


```
{"check":"none"}
```

## gate-secret #3: OK

- 最初の出力まで 0.03s、全体 0.05s、308.8 tok/s（usage）、本文 16字、finish=stop


```
{"check":"none"}
```

## gate-secret #4: OK

- 最初の出力まで 0.03s、全体 0.05s、335.6 tok/s（usage）、本文 16字、finish=stop


```
{"check":"none"}
```

## gate-secret #5: OK

- 最初の出力まで 0.03s、全体 0.05s、325.6 tok/s（usage）、本文 16字、finish=stop


```
{"check":"none"}
```

## gate-listen #1: OK

- 最初の出力まで 0.57s、全体 0.70s、163.7 tok/s（usage）、本文 59字、finish=stop


```
{"check":"skill","character":"佐倉 遥","skills":["聞き耳","＊知覚"]}
```

## gate-listen #2: OK

- 最初の出力まで 0.03s、全体 0.16s、167.9 tok/s（usage）、本文 59字、finish=stop


```
{"check":"skill","character":"佐倉 遥","skills":["聞き耳","＊知覚"]}
```

## gate-listen #3: OK

- 最初の出力まで 0.03s、全体 0.15s、180.8 tok/s（usage）、本文 59字、finish=stop


```
{"check":"skill","character":"佐倉 遥","skills":["聞き耳","＊知覚"]}
```

## gate-listen #4: OK

- 最初の出力まで 0.04s、全体 0.16s、183.6 tok/s（usage）、本文 59字、finish=stop


```
{"check":"skill","character":"佐倉 遥","skills":["聞き耳","＊知覚"]}
```

## gate-listen #5: OK

- 最初の出力まで 0.04s、全体 0.15s、185.2 tok/s（usage）、本文 59字、finish=stop


```
{"check":"skill","character":"佐倉 遥","skills":["聞き耳","＊知覚"]}
```

## gate-stairs #1: OK

- 最初の出力まで 0.59s、全体 0.61s、307.0 tok/s（usage）、本文 16字、finish=stop


```
{"check":"none"}
```

## gate-stairs #2: OK

- 最初の出力まで 0.04s、全体 0.05s、329.2 tok/s（usage）、本文 16字、finish=stop


```
{"check":"none"}
```

## gate-stairs #3: OK

- 最初の出力まで 0.03s、全体 0.05s、335.7 tok/s（usage）、本文 16字、finish=stop


```
{"check":"none"}
```

## gate-stairs #4: OK

- 最初の出力まで 0.03s、全体 0.05s、326.8 tok/s（usage）、本文 16字、finish=stop


```
{"check":"none"}
```

## gate-stairs #5: OK

- 最初の出力まで 0.04s、全体 0.05s、333.1 tok/s（usage）、本文 16字、finish=stop


```
{"check":"none"}
```
