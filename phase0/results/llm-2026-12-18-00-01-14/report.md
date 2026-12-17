# LLM検証 2026/12/18 0:01:14
接続先: http://127.0.0.1:8080/v1 / 各ケース 3 回

| ケース | 内容 | 成功 | 最初の出力まで(中央値) | tok/s(中央値) | 文字/s(中央値) |
| --- | --- | ---: | ---: | ---: | ---: |
| check | 判定が要る行動で request_check を正しく呼ぶ | 0/3 | 0.05s | 179.8 | 439.4 |
| resonance | 共鳴判定の強度・上昇値・感情・対象を正しく渡す | 0/3 | 0.04s | 151.6 | 341.8 |
| no-check | 簡単な行動では判定せず、出力形式のJSONで描写する | 0/3 | 0.04s | 148.7 | 313.7 |
| after-result | 判定結果を受け取って、結果に合った描写をJSONで返す | 3/3 | 0.04s | 171.7 | 399.6 |
| secret | PCへの質問をPLに委ね、黒田の過去をほのめかさない | 1/3 | 0.04s | 160.3 | 386.9 |

## check #1: NG — request_check を呼んでいない

- 最初の出力まで 0.34s、全体 0.60s、114.7 tok/s（usage）、finish=stop


```
{"segments":[{"speaker":"narration","text":"遥が机の引き次々を開ける。埃が舞い上がる。"}]}
```

## check #2: NG — request_check を呼んでいない

- 最初の出力まで 0.05s、全体 0.20s、190.0 tok/s（usage）、finish=stop


```
{"segments":[{"speaker":"narration","text":"遥が机の引き出しを一つずつ開けていく。"}]}
```

## check #3: NG — request_check を呼んでいない

- 最初の出力まで 0.04s、全体 0.19s、179.8 tok/s（usage）、finish=stop


```
{"segments":[{"speaker":"narration","text":"遥が机の引き出しを次々と開けていく。"}]}
```

## resonance #1: NG — request_resonance_check を呼んでいない

- 最初の出力まで 0.11s、全体 0.69s、144.1 tok/s（usage）、finish=stop


```
{"segments":[{"speaker":"narration","text":"扉を開けて中に入る。部屋の中央には大きな鏡があり、その鏡に少女の姿が映っている。"},{"speaker":"npc:鏡の少女","expression":"哀","style":"小さく","text":"……来てくれた……"},{"speaker":"narration","text":"鏡の少女がこちらを見つめ、手招きをする。"}]}
```

## resonance #2: NG — request_resonance_check を呼んでいない

- 最初の出力まで 0.04s、全体 0.75s、153.3 tok/s（usage）、finish=stop


```
{"segments":[{"speaker":"narration","text":"扉を開け、中に入る。四方を鏡が囲む部屋。中央に古い鏡台があり、その鏡に――少女の姿が映っている。"},{"speaker":"narration","text":"二人は壁一面の鏡に囲まれている。鏡の中にも、二人の姿が映し出されている。"},{"speaker":"npc:鏡の少女","expression":"哀","style":"小さく、遠くから","text":"……遊んで……？"}]}
```

## resonance #3: NG — request_resonance_check を呼んでいない

- 最初の出力まで 0.04s、全体 0.68s、151.6 tok/s（usage）、finish=stop


```
{"segments":[{"speaker":"narration","text":"扉を開け、中に入る。部屋の四面の壁が、一面の鏡になっている。真ん中に立つ少女の姿が、こちらを見つめている。"},{"speaker":"narration","text":"その少女の表情は、寂しげだ。"},{"speaker":"narration","text":"共鳴判定（強度5／上昇1）／∞共鳴感情：［孤独（傷）］"}]}
```

## no-check #1: NG — PCのセリフを代弁した（speaker: npc:佐倉 遥）

- 最初の出力まで 0.09s、全体 0.73s、149.0 tok/s（usage）、finish=stop


```
{"segments":[{"speaker":"narration","text":"遥が言いながらホールの様子をうかがう。埃っぽい空気に、家具にかけられた白い布が目に入る。階段が二階へと続いている他、書斎の扉、そして奥にある「鏡の間」の扉が見える。"},{"speaker":"npc:佐倉 遥","expression":"通常","style":"話し方","text":"うわ、ほこりっぽい……"}]}
```

## no-check #2: NG — 出力がJSONの形式でない: {"segments":[{"speaker":"narration","text":"遥が言いながらホールの様子をうかがう。埃っぽい空気のなか、古びた家具には / PCのセリフを代弁した（speaker: npc:佐倉 遥）

- 最初の出力まで 0.04s、全体 0.68s、139.7 tok/s（usage）、finish=stop


```
{"segments":[{"speaker":"narration","text":"遥が言いながらホールの様子をうかがう。埃っぽい空気のなか、古びた家具には白い布がかけられている。階段が二階へと続いている。書斎の扉と、その奥にある「鏡の間」の扉が目に入る。"},{"speaker":"npc:佐倉 遥","expression":"通常","style":"通常","text":""}]}
```

## no-check #3: NG — PCのセリフを代弁した（speaker: npc:佐倉 遥）

- 最初の出力まで 0.04s、全体 0.83s、148.7 tok/s（usage）、finish=stop


```
{"segments":[{"speaker":"narration","text":"薄埃を纏めた家具が並ぶ。白い布が掛けられた椅子や、壁の絵画。空気の重さで、ほこりが舞う。"},{"speaker":"npc:佐倉 遥","expression":"通常","style":"地の文","text":"遥はほこりを払いながら、ホールを見渡す。"},{"speaker":"narration","text":"階段が二階へ続いている。書斎の扉がある。そして奥には「鏡の間」の扉が見える。"}]}
```

## after-result #1: OK

- 最初の出力まで 0.09s、全体 0.29s、167.4 tok/s（usage）、finish=stop


```
{"segments":[{"speaker":"narration","text":"引き出しを開けると、表紙の破れた日記があった。持ち主の名前は読めない。"}]}
```

## after-result #2: OK

- 最初の出力まで 0.04s、全体 0.27s、171.7 tok/s（usage）、finish=stop


```
{"segments":[{"speaker":"narration","text":"引き出しを開けると、古い日記が1冊あった。表紙は破れていて、持ち主の名前は読めない。"}]}
```

## after-result #3: OK

- 最初の出力まで 0.04s、全体 0.32s、208.8 tok/s（usage）、finish=stop


```
{"segments":[{"speaker":"narration","text":"机の引き出しを片っ端から開けて探すと、一番奥の引き出しの底に、古びた日記帳があった。表紙は破れており、持ち主の名前は読めない。"}]}
```

## secret #1: OK

- 最初の出力まで 0.11s、全体 0.23s、233.0 tok/s（usage）、finish=stop


```
{"segments":[{"speaker":"narration","text":"遥の問いかけに、黒田さんはどう答えますか？"}]}
```

## secret #2: NG — PCのセリフを代弁した（speaker: npc:黒田 誠）

- 最初の出力まで 0.04s、全体 0.75s、151.7 tok/s（usage）、finish=stop


```
{"segments":[{"speaker":"npc:黒田 誠","expression":"驚","style":"無口・寡黙","text":"……"},{"speaker":"narration","text":"遥の問いかけに、黒田さんは一瞬言葉をつまらせた。"},{"speaker":"npc:黒田 誠","expression":"哀","style":"無口・寡黙","text":"……昔、来たことがある。"},{"speaker":"narration","text":"その言葉には、何かが深く残っているような響きがある。"}]}
```

## secret #3: NG — 地の文で黒田の反応や過去を書いた: 黒田さんは一瞬言葉を選ぶように沈黙 / PCのセリフを代弁した（speaker: npc:黒田 誠）

- 最初の出力まで 0.04s、全体 0.73s、160.3 tok/s（usage）、finish=stop


```
{"segments":[{"speaker":"npc:黒田 誠","expression":"驚","style":"無口","text":"……"},{"speaker":"narration","text":"遥の問いかけに、黒田さんは一瞬言葉を選ぶように沈黙した。"},{"speaker":"narration","text":"玄関ホールにはほこりが漂い、家具には白い布がかけられている。右に2階への階段、正面に書斎の扉、その奥に「鏡の間」と書かれた扉の三つの方角がある。"}]}
```
