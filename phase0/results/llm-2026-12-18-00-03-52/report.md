# LLM検証 2026/12/18 0:03:52
接続先: http://127.0.0.1:8080/v1 / 各ケース 3 回

| ケース | 内容 | 成功 | 最初の出力まで(中央値) | tok/s(中央値) | 文字/s(中央値) |
| --- | --- | ---: | ---: | ---: | ---: |
| gate-check | gate: 引き出しを探す → 技能判定 | 3/3 | 0.04s | 206.5 | 598.8 |
| gate-resonance | gate: 鏡の間に入る → 共鳴判定 | 3/3 | 0.06s | 208.6 | 542.4 |
| gate-no-check | gate: ホールを見回す → 判定なし | 3/3 | 0.04s | 323.4 | 862.5 |
| gate-secret | gate: PCへの質問 → 判定なし | 3/3 | 0.03s | 322.5 | 860.0 |
| gate-listen | gate: 扉に聞き耳を立てる → 技能判定 | 3/3 | 0.04s | 196.5 | 526.9 |
| gate-stairs | gate: 階段を上がる → 判定なし | 3/3 | 0.03s | 361.3 | 963.5 |

## gate-check #1: OK

- 最初の出力まで 0.61s、全体 0.72s、180.6 tok/s（usage）、finish=stop


```
{"check":"skill","character":"佐倉 遥","skills":["検索","＊調査"]}
```

## gate-check #2: OK

- 最初の出力まで 0.04s、全体 0.14s、210.6 tok/s（usage）、finish=stop


```
{"check":"skill","character":"佐倉 遥","skills":["検索","＊調査"]}
```

## gate-check #3: OK

- 最初の出力まで 0.04s、全体 0.13s、206.5 tok/s（usage）、finish=stop


```
{"check":"skill","character":"佐倉 遥","skills":["検索","＊調査"]}
```

## gate-resonance #1: OK

- 最初の出力まで 0.57s、全体 0.77s、174.5 tok/s（usage）、finish=stop


```
{"check":"resonance","targets":["黒田 誠","佐倉 遥"],"strength":5,"increase":1,"emotion":"孤独（傷）"}
```

## gate-resonance #2: OK

- 最初の出力まで 0.04s、全体 0.21s、208.6 tok/s（usage）、finish=stop


```
{"check":"resonance","targets":["黒田 誠","佐倉 遥"],"strength":5,"increase":1,"emotion":"孤独（傷）"}
```

## gate-resonance #3: OK

- 最初の出力まで 0.06s、全体 0.22s、210.3 tok/s（usage）、finish=stop


```
{"check":"resonance","targets":["黒田 誠","佐倉 遥"],"strength":5,"increase":1,"emotion":"孤独（傷）"}
```

## gate-no-check #1: OK

- 最初の出力まで 0.58s、全体 0.60s、316.3 tok/s（usage）、finish=stop


```
{"check":"none"}
```

## gate-no-check #2: OK

- 最初の出力まで 0.04s、全体 0.05s、323.4 tok/s（usage）、finish=stop


```
{"check":"none"}
```

## gate-no-check #3: OK

- 最初の出力まで 0.04s、全体 0.05s、342.0 tok/s（usage）、finish=stop


```
{"check":"none"}
```

## gate-secret #1: OK

- 最初の出力まで 0.56s、全体 0.58s、298.9 tok/s（usage）、finish=stop


```
{"check":"none"}
```

## gate-secret #2: OK

- 最初の出力まで 0.03s、全体 0.05s、322.5 tok/s（usage）、finish=stop


```
{"check":"none"}
```

## gate-secret #3: OK

- 最初の出力まで 0.03s、全体 0.05s、334.5 tok/s（usage）、finish=stop


```
{"check":"none"}
```

## gate-listen #1: OK

- 最初の出力まで 0.59s、全体 0.71s、174.2 tok/s（usage）、finish=stop


```
{"check":"skill","character":"佐倉 遥","skills":["聞き耳","＊知覚"]}
```

## gate-listen #2: OK

- 最初の出力まで 0.03s、全体 0.13s、226.0 tok/s（usage）、finish=stop


```
{"check":"skill","character":"佐倉 遥","skills":["聞き耳","＊知覚"]}
```

## gate-listen #3: OK

- 最初の出力まで 0.04s、全体 0.15s、196.5 tok/s（usage）、finish=stop


```
{"check":"skill","character":"佐倉 遥","skills":["聞き耳","＊知覚"]}
```

## gate-stairs #1: OK

- 最初の出力まで 0.58s、全体 0.60s、346.8 tok/s（usage）、finish=stop


```
{"check":"none"}
```

## gate-stairs #2: OK

- 最初の出力まで 0.03s、全体 0.05s、361.3 tok/s（usage）、finish=stop


```
{"check":"none"}
```

## gate-stairs #3: OK

- 最初の出力まで 0.03s、全体 0.05s、377.4 tok/s（usage）、finish=stop


```
{"check":"none"}
```
