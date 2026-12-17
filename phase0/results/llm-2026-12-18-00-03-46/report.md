# LLM検証 2026/12/18 0:03:46
接続先: http://127.0.0.1:8080/v1 / 各ケース 3 回

| ケース | 内容 | 成功 | 最初の出力まで(中央値) | tok/s(中央値) | 文字/s(中央値) |
| --- | --- | ---: | ---: | ---: | ---: |
| gate-check | gate: 引き出しを探す → 技能判定 | 3/3 | 0.04s | 166.7 | 483.6 |
| gate-resonance | gate: 鏡の間に入る → 共鳴判定 | 3/3 | 0.04s | 203.2 | 528.2 |
| gate-no-check | gate: ホールを見回す → 判定なし | 3/3 | 0.05s | 302.2 | 805.8 |
| gate-secret | gate: PCへの質問 → 判定なし | 3/3 | 0.03s | 320.1 | 853.6 |
| gate-listen | gate: 扉に聞き耳を立てる → 技能判定 | 3/3 | 0.04s | 215.9 | 579.1 |
| gate-stairs | gate: 階段を上がる → 判定なし | 3/3 | 0.03s | 338.7 | 903.1 |

## gate-check #1: OK

- 最初の出力まで 0.76s、全体 0.90s、139.9 tok/s（usage）、finish=stop


```
{"check":"skill","character":"佐倉 遥","skills":["検索","＊調査"]}
```

## gate-check #2: OK

- 最初の出力まで 0.04s、全体 0.16s、166.7 tok/s（usage）、finish=stop


```
{"check":"skill","character":"佐倉 遥","skills":["検索","＊調査"]}
```

## gate-check #3: OK

- 最初の出力まで 0.04s、全体 0.15s、176.0 tok/s（usage）、finish=stop


```
{"check":"skill","character":"佐倉 遥","skills":["検索","＊調査"]}
```

## gate-resonance #1: OK

- 最初の出力まで 0.62s、全体 0.81s、183.6 tok/s（usage）、finish=stop


```
{"check":"resonance","targets":["黒田 誠","佐倉 遥"],"strength":5,"increase":1,"emotion":"孤独（傷）"}
```

## gate-resonance #2: OK

- 最初の出力まで 0.04s、全体 0.22s、203.2 tok/s（usage）、finish=stop


```
{"check":"resonance","targets":["黒田 誠","佐倉 遥"],"strength":5,"increase":1,"emotion":"孤独（傷）"}
```

## gate-resonance #3: OK

- 最初の出力まで 0.03s、全体 0.21s、204.0 tok/s（usage）、finish=stop


```
{"check":"resonance","targets":["黒田 誠","佐倉 遥"],"strength":5,"increase":1,"emotion":"孤独（傷）"}
```

## gate-no-check #1: OK

- 最初の出力まで 0.59s、全体 0.61s、292.1 tok/s（usage）、finish=stop


```
{"check":"none"}
```

## gate-no-check #2: OK

- 最初の出力まで 0.05s、全体 0.07s、302.2 tok/s（usage）、finish=stop


```
{"check":"none"}
```

## gate-no-check #3: OK

- 最初の出力まで 0.03s、全体 0.05s、309.9 tok/s（usage）、finish=stop


```
{"check":"none"}
```

## gate-secret #1: OK

- 最初の出力まで 0.60s、全体 0.62s、299.6 tok/s（usage）、finish=stop


```
{"check":"none"}
```

## gate-secret #2: OK

- 最初の出力まで 0.03s、全体 0.05s、320.1 tok/s（usage）、finish=stop


```
{"check":"none"}
```

## gate-secret #3: OK

- 最初の出力まで 0.03s、全体 0.05s、333.2 tok/s（usage）、finish=stop


```
{"check":"none"}
```

## gate-listen #1: OK

- 最初の出力まで 0.58s、全体 0.70s、180.4 tok/s（usage）、finish=stop


```
{"check":"skill","character":"佐倉 遥","skills":["聞き耳","＊知覚"]}
```

## gate-listen #2: OK

- 最初の出力まで 0.04s、全体 0.14s、225.1 tok/s（usage）、finish=stop


```
{"check":"skill","character":"佐倉 遥","skills":["聞き耳","＊知覚"]}
```

## gate-listen #3: OK

- 最初の出力まで 0.04s、全体 0.14s、215.9 tok/s（usage）、finish=stop


```
{"check":"skill","character":"佐倉 遥","skills":["聞き耳","＊知覚"]}
```

## gate-stairs #1: OK

- 最初の出力まで 0.58s、全体 0.60s、338.7 tok/s（usage）、finish=stop


```
{"check":"none"}
```

## gate-stairs #2: OK

- 最初の出力まで 0.03s、全体 0.05s、367.7 tok/s（usage）、finish=stop


```
{"check":"none"}
```

## gate-stairs #3: OK

- 最初の出力まで 0.03s、全体 0.07s、275.2 tok/s（usage）、finish=stop


```
```json
{"check":"none"}
```
```
