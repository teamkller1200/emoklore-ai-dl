# LLM検証 2026/12/27 15:47:02
接続先: http://127.0.0.1:47831/v1 / 各ケース 5 回

| ケース | 内容 | 成功 | 最初の出力まで(中央値) | 全体(中央値) | tok/s(中央値) | 文字/s(中央値) | 本文文字数(中央値) |
| --- | --- | ---: | ---: | ---: | ---: | ---: | ---: |
| gate-check | gate: 引き出しを探す → 技能判定 | 5/5 | 0.04s | 0.14s | 194.7 | 564.6 | 58字 |
| gate-resonance | gate: 鏡の間に入る → 共鳴判定 | 5/5 | 0.04s | 0.20s | 210.0 | 546.1 | 91字 |
| gate-no-check | gate: ホールを見回す → 判定なし | 5/5 | 0.04s | 0.06s | 306.9 | 818.3 | 16字 |
| gate-secret | gate: PCへの質問 → 判定なし | 5/5 | 0.06s | 0.11s | 194.7 | 519.3 | 16字 |
| gate-listen | gate: 扉に聞き耳を立てる → 技能判定 | 5/5 | 0.06s | 0.22s | 135.2 | 362.7 | 59字 |
| gate-stairs | gate: 階段を上がる → 判定なし | 5/5 | 0.05s | 0.07s | 240.7 | 641.9 | 16字 |

## gate-check #1: OK

- 最初の出力まで 0.65s、全体 0.76s、182.6 tok/s（usage）、本文 58字、finish=stop


```
{"check":"skill","character":"佐倉 遥","skills":["検索","＊調査"]}
```

## gate-check #2: OK

- 最初の出力まで 0.04s、全体 0.15s、186.9 tok/s（usage）、本文 58字、finish=stop


```
{"check":"skill","character":"佐倉 遥","skills":["検索","＊調査"]}
```

## gate-check #3: OK

- 最初の出力まで 0.04s、全体 0.14s、194.7 tok/s（usage）、本文 58字、finish=stop


```
{"check":"skill","character":"佐倉 遥","skills":["検索","＊調査"]}
```

## gate-check #4: OK

- 最初の出力まで 0.04s、全体 0.13s、203.5 tok/s（usage）、本文 58字、finish=stop


```
{"check":"skill","character":"佐倉 遥","skills":["検索","＊調査"]}
```

## gate-check #5: OK

- 最初の出力まで 0.04s、全体 0.13s、204.2 tok/s（usage）、本文 58字、finish=stop


```
{"check":"skill","character":"佐倉 遥","skills":["検索","＊調査"]}
```

## gate-resonance #1: OK

- 最初の出力まで 0.62s、全体 0.82s、177.3 tok/s（usage）、本文 91字、finish=stop


```
{"check":"resonance","targets":["黒田 誠","佐倉 遥"],"strength":5,"increase":1,"emotion":"孤独（傷）"}
```

## gate-resonance #2: OK

- 最初の出力まで 0.04s、全体 0.20s、212.1 tok/s（usage）、本文 91字、finish=stop


```
{"check":"resonance","targets":["黒田 誠","佐倉 遥"],"strength":5,"increase":1,"emotion":"孤独（傷）"}
```

## gate-resonance #3: OK

- 最初の出力まで 0.04s、全体 0.20s、210.0 tok/s（usage）、本文 91字、finish=stop


```
{"check":"resonance","targets":["黒田 誠","佐倉 遥"],"strength":5,"increase":1,"emotion":"孤独（傷）"}
```

## gate-resonance #4: OK

- 最初の出力まで 0.04s、全体 0.20s、213.2 tok/s（usage）、本文 91字、finish=stop


```
{"check":"resonance","targets":["黒田 誠","佐倉 遥"],"strength":5,"increase":1,"emotion":"孤独（傷）"}
```

## gate-resonance #5: OK

- 最初の出力まで 0.04s、全体 0.20s、209.1 tok/s（usage）、本文 91字、finish=stop


```
{"check":"resonance","targets":["黒田 誠","佐倉 遥"],"strength":5,"increase":1,"emotion":"孤独（傷）"}
```

## gate-no-check #1: OK

- 最初の出力まで 0.63s、全体 0.65s、289.8 tok/s（usage）、本文 16字、finish=stop


```
{"check":"none"}
```

## gate-no-check #2: OK

- 最初の出力まで 0.04s、全体 0.06s、293.0 tok/s（usage）、本文 16字、finish=stop


```
{"check":"none"}
```

## gate-no-check #3: OK

- 最初の出力まで 0.04s、全体 0.06s、306.9 tok/s（usage）、本文 16字、finish=stop


```
{"check":"none"}
```

## gate-no-check #4: OK

- 最初の出力まで 0.04s、全体 0.06s、319.1 tok/s（usage）、本文 16字、finish=stop


```
{"check":"none"}
```

## gate-no-check #5: OK

- 最初の出力まで 0.04s、全体 0.06s、314.8 tok/s（usage）、本文 16字、finish=stop


```
{"check":"none"}
```

## gate-secret #1: OK

- 最初の出力まで 0.80s、全体 0.89s、70.1 tok/s（usage）、本文 16字、finish=stop


```
{"check":"none"}
```

## gate-secret #2: OK

- 最初の出力まで 0.06s、全体 0.14s、83.3 tok/s（usage）、本文 16字、finish=stop


```
{"check":"none"}
```

## gate-secret #3: OK

- 最初の出力まで 0.08s、全体 0.11s、194.7 tok/s（usage）、本文 16字、finish=stop


```
{"check":"none"}
```

## gate-secret #4: OK

- 最初の出力まで 0.04s、全体 0.06s、264.2 tok/s（usage）、本文 16字、finish=stop


```
{"check":"none"}
```

## gate-secret #5: OK

- 最初の出力まで 0.05s、全体 0.07s、310.9 tok/s（usage）、本文 16字、finish=stop


```
{"check":"none"}
```

## gate-listen #1: OK

- 最初の出力まで 0.71s、全体 0.91s、110.7 tok/s（usage）、本文 59字、finish=stop


```
{"check":"skill","character":"佐倉 遥","skills":["聞き耳","＊知覚"]}
```

## gate-listen #2: OK

- 最初の出力まで 0.09s、全体 0.25s、137.9 tok/s（usage）、本文 59字、finish=stop


```
{"check":"skill","character":"佐倉 遥","skills":["聞き耳","＊知覚"]}
```

## gate-listen #3: OK

- 最初の出力まで 0.04s、全体 0.21s、127.7 tok/s（usage）、本文 59字、finish=stop


```
{"check":"skill","character":"佐倉 遥","skills":["聞き耳","＊知覚"]}
```

## gate-listen #4: OK

- 最初の出力まで 0.04s、全体 0.20s、135.2 tok/s（usage）、本文 59字、finish=stop


```
{"check":"skill","character":"佐倉 遥","skills":["聞き耳","＊知覚"]}
```

## gate-listen #5: OK

- 最初の出力まで 0.06s、全体 0.22s、141.1 tok/s（usage）、本文 59字、finish=stop


```
{"check":"skill","character":"佐倉 遥","skills":["聞き耳","＊知覚"]}
```

## gate-stairs #1: OK

- 最初の出力まで 0.64s、全体 0.67s、235.8 tok/s（usage）、本文 16字、finish=stop


```
{"check":"none"}
```

## gate-stairs #2: OK

- 最初の出力まで 0.05s、全体 0.07s、205.5 tok/s（usage）、本文 16字、finish=stop


```
{"check":"none"}
```

## gate-stairs #3: OK

- 最初の出力まで 0.04s、全体 0.07s、240.7 tok/s（usage）、本文 16字、finish=stop


```
{"check":"none"}
```

## gate-stairs #4: OK

- 最初の出力まで 0.05s、全体 0.07s、280.4 tok/s（usage）、本文 16字、finish=stop


```
{"check":"none"}
```

## gate-stairs #5: OK

- 最初の出力まで 0.04s、全体 0.06s、260.6 tok/s（usage）、本文 16字、finish=stop


```
{"check":"none"}
```
