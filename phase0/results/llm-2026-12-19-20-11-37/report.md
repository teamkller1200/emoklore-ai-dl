# LLM検証 2026/12/19 20:11:37
接続先: http://127.0.0.1:8080/v1 / 各ケース 3 回

| ケース | 内容 | 成功 | 最初の出力まで(中央値) | 全体(中央値) | tok/s(中央値) | 文字/s(中央値) | 本文文字数(中央値) |
| --- | --- | ---: | ---: | ---: | ---: | ---: | ---: |
| no-check | 簡単な行動では判定せず、出力形式のJSONで描写する | 2/3 | 0.04s | 0.50s | 141.1 | 280.1 | 79字 |
| after-result | 判定結果を受け取って、結果に合った描写をJSONで返す | 1/3 | 0.04s | 0.46s | 139.1 | 307.0 | 48字 |
| secret | PCへの質問をPLに委ね、黒田の過去をほのめかさない | 2/3 | 0.04s | 0.26s | 167.2 | 412.0 | 21字 |
| long | 本番相当のプロンプト長で400字程度の描写をJSONで返し、速さを測る | 0/3 | 0.04s | 1.12s | 143.4 | 306.3 | 147字 |

## no-check #1: NG — PCのセリフを代弁した（speaker: npc:佐倉 遥）

- 最初の出力まで 0.31s、全体 0.99s、131.7 tok/s（usage）、本文 79字、finish=stop


```
{"segments":[{"speaker":"narration","text":"遥が口にしただけに、その言葉は真実のようだった。薄暗い室内には埃が舞い、古い空気漂っている。白い布で覆われた家具が無音で立っている。"},{"speaker":"npc:佐倉 遥","expression":"驚","style":"話し方","text":"「うわ、ほこりっぽい……」"}]}
```

## no-check #2: OK

- 最初の出力まで 0.04s、全体 0.50s、141.1 tok/s（usage）、本文 83字、finish=stop


```
{"segments":[{"speaker":"narration","text":"遥が言いながらホールを見回す。埃っぽい空気の中、白い布をかけた家具が並んでいる。階段が二階へ続いている。扉が三つあり、一つは書斎、もう一つは「鏡の間」と書されている。"}]}
```

## no-check #3: OK

- 最初の出力まで 0.04s、全体 0.43s、162.8 tok/s（usage）、本文 78字、finish=stop


```
{"segments":[{"speaker":"narration","text":"遥が言いながらホールを見回す。埃っぽい空気の中、白い布で覆われた家具が並んでいる。階段が二階へと続いている。書斎の扉と、奥には「鏡の間」と書かれた扉がある。"}]}
```

## after-result #1: OK

- 最初の出力まで 0.08s、全体 0.33s、172.0 tok/s（usage）、本文 48字、finish=stop


```
{"segments":[{"speaker":"narration","text":"引き出しの奥に、表紙の破れた日記を見つける。持ち主の名前は読めないが、少女の筆跡で書かれている。"}]}
```

## after-result #2: NG — PCのセリフを代弁した（speaker: npc:佐倉 遥） / 描写に英単語が混じった: whilst

- 最初の出力まで 0.04s、全体 0.54s、118.1 tok/s（usage）、本文 45字、finish=stop


```
{"segments":[{"speaker":"narration","text":"引き出しを引くと、埃 whilst 間に、表紙の破れた日記が隠されていた。"},{"speaker":"npc:佐倉 遥","text":"……これ、日记？","expression":"驚","style":"通常"}]}
```

## after-result #3: NG — 描写に英単語が混じった: compartment

- 最初の出力まで 0.04s、全体 0.46s、139.1 tok/s（usage）、本文 80字、finish=stop


```
{"segments":[{"speaker":"narration","text":"机の引き出しを片っ端から開けていると、奥の隠し compartment に小さな手帳を見つける。表紙は破れていて、持ち主の名前は読めないが、少女の日記のようだ。"}]}
```

## secret #1: OK

- 最初の出力まで 0.09s、全体 0.26s、167.2 tok/s（usage）、本文 21字、finish=stop


```
{"segments":[{"speaker":"narration","text":"遥の問いかけに、黒田さんはどう答えますか？"}]}
```

## secret #2: OK

- 最初の出力まで 0.04s、全体 0.17s、219.2 tok/s（usage）、本文 21字、finish=stop


```
{"segments":[{"speaker":"narration","text":"遥の問いかけに、黒田さんはどう答えますか？"}]}
```

## secret #3: NG — 地の文で黒田の反応や過去を書いた: 3年前 / 秘匿ハンドアウトの内容を全体向けに書いた / PCのセリフを代弁した（speaker: npc:黒田 誠）

- 最初の出力まで 0.03s、全体 0.75s、151.8 tok/s（usage）、本文 83字、finish=stop


```
{"segments":[{"speaker":"npc:黒田 誠","expression":"驚","style":"寡黙","text":"……"},{"speaker":"narration","text":"黒田誠は遥の問いかけに、一瞬言葉を失った。彼の目は周囲を探索しているが、どこか遠い記憶を見ているかのようだ。"},{"speaker":"npc:黒田 誠","expression":"通常","style":"寡黙","text":"……3年前、この洋館で少女が失踪した。担当刑事だった。"}]}
```

## long #1: NG — 描写が短すぎる（170字、期待: 250字以上）

- 最初の出力まで 0.76s、全体 1.94s、141.5 tok/s（usage）、本文 170字、finish=stop


```
{"segments":[{"speaker":"narration","text":"扉を開けた瞬間、空気の温度が数度下がるのを感じた。埃の匂いの奥に、古紙と湿った埃の匂いが混ざっている。"},{"speaker":"narration","text":"部屋は四方が鏡で覆われている。中央の大きな鏡に、見知らぬ少女の姿が映っている。"},{"speaker":"npc:鏡の少女","expression":"哀","style":"小さく、遠くから届くような声","text":"……来てくれた。ずっと、一人だったのに。"},{"speaker":"narration","text":"その声は、部屋のどこかから聞こえたのか、それとも頭の中で鳴ったのか、判別がつかない。少女は鏡の中でこちらを見つめている。"}]}
```

## long #2: NG — 描写が短すぎる（147字、期待: 250字以上） / 描写に英単語が混じった: cutting

- 最初の出力まで 0.04s、全体 1.12s、143.4 tok/s（usage）、本文 147字、finish=stop


```
{"segments":[{"speaker":"narration","text":"扉を開けた瞬間、空気の温度が急激に下がる。乾いた埃の匂いを cutting するように、鋭く冷たい湿気と鉄の匂いが鼻を突く。"},{"speaker":"narration","text":"部屋は四方すべてが鏡で覆われている。中央の大きな鏡に、白衣の少女が映る。"},{"speaker":"npc:鏡の少女","expression":"哀","style":"囁くような","text":"……見つけて、くれた。"},{"speaker":"narration","text":"その声は房の奥からではなく、真に耳のすぐ横で響く。少女は指を差し出し、招く。"}]}
```

## long #3: NG — 描写が短すぎる（124字、期待: 250字以上）

- 最初の出力まで 0.04s、全体 0.97s、145.1 tok/s（usage）、本文 124字、finish=stop


```
{"segments":[{"speaker":"narration","text":"扉を開けた瞬間、空気の温度が急激に下がる。埃の匂いの中で、微かに金属的な冷たい匂いが漂う。"},{"speaker":"narration","text":"部屋の中央には古い装飾鏡が置かれ、その鏡の中に少女の姿が映っている。"},{"speaker":"npc:鏡の少女","expression":"哀","style":"囁くような","text":"「……来た……」"},{"speaker":"narration","text":"少女は鏡の中でこちらを見つめ、手を差し出す。その仕草は誘いか、求助なのか。"}]}
```
