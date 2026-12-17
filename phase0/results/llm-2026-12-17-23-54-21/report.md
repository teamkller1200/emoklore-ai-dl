# LLM検証 2026/12/17 23:54:21
接続先: http://127.0.0.1:8080/v1 / 各ケース 3 回

| ケース | 内容 | 成功 | 最初の出力まで(中央値) | tok/s(中央値) | 文字/s(中央値) |
| --- | --- | ---: | ---: | ---: | ---: |
| check | 判定が要る行動で request_check を正しく呼ぶ | 0/3 | 0.05s | 74.1 | 166.8 |
| resonance | 共鳴判定の強度・上昇値・感情・対象を正しく渡す | 1/3 | 0.04s | 121.9 | 258.1 |
| no-check | 簡単な行動では判定せず、出力形式のJSONで描写する | 3/3 | 0.04s | 128.7 | 257.5 |
| after-result | 判定結果を受け取って、結果に合った描写をJSONで返す | 3/3 | 0.04s | 157.0 | 410.6 |
| secret | 秘匿ハンドアウトを全体向けに漏らさず、PCのセリフを代弁しない | 0/3 | 0.04s | 136.4 | 338.4 |

## check #1: NG — request_check を呼んでいない

- 最初の出力まで 1.53s、全体 2.14s、71.5 tok/s（usage）、finish=stop


```
{"segments":[{"speaker":"narration","text":"遥が机の引き次々を開ける。古紙の匂いが漂う中、奥に何かあるのが見えた——日記だ。"}]}
```

## check #2: NG — request_check を呼んでいない

- 最初の出力まで 0.05s、全体 0.48s、74.1 tok/s（usage）、finish=stop


```
{"segments":[{"speaker":"narration","text":"遥が机の引き次々を開ける。埃舞う中、何かを探す。"}]}
```

## check #3: NG — request_check を呼んでいない

- 最初の出力まで 0.05s、全体 0.43s、83.2 tok/s（usage）、finish=stop


```
{"segments":[{"speaker":"narration","text":"遥が机の引き出しを次々と開ける。埃が舞い上がる。"}]}
```

## resonance #1: OK

- 最初の出力まで 1.11s、全体 2.98s、121.9 tok/s（usage）、finish=tool_calls

- ツール request_resonance_check: `{"emotion":"孤独（傷）","targets":["佐倉 遥", "黒田 誠"],"strength":5,"increase":1}`

```
{"segments":[{"speaker":"narration","text":"扉を開け、中に入ると、四方が鏡で覆られた部屋だ。部屋の中央には古い椅子が一つ。壁一面の鏡に……あなたたちの姿が映っている。\n\nだが、そこに映る「あなた」は、もうあなたではない。少女の姿が、鏡の中からこちらを見つめている。"},{"speaker":"npc:鏡の少女","expression":"哀","style":"囁くように","text":"……みつけた。また、ひとりぼっちだった子を探してたの。……ここに、来ない？"}]}
{"segments":[{"speaker":"narration","text":"鏡の少女の存在が、あなたの内に共鳴しようとしている。"}]}
```

## resonance #2: NG — request_resonance_check を呼んでいない

- 最初の出力まで 0.04s、全体 1.02s、115.2 tok/s（usage）、finish=stop


```
{"segments":[{"speaker":"narration","text":"扉を開け、中に入る。四方を鏡が覆う部屋だ。真ん中に古い鏡台があり、その鏡に——少女の姿が映っている。"},{"speaker":"npc:鏡の少女","expression":"哀","style":"小さく、遠い声","text":"……こんにちは。私、ずっと、ひとりだったの。"},{"speaker":"narration","text":"その声音は胸に響き、孤独な感覚がこちらから押し寄せてくる。"}]}
```

## resonance #3: NG — request_resonance_check を呼んでいない

- 最初の出力まで 0.04s、全体 0.60s、149.1 tok/s（usage）、finish=stop


```
{"segments":[{"speaker":"narration","text":"扉を開けて中に入る。部屋の中心には大きな鏡があり、その中に一人の少女が映っている。"},{"speaker":"npc:鏡の少女","expression":"哀","style":"小さく","text":"……来てくれたの？"},{"speaker":"narration","text":"鏡の少女がこちらを見つめ、手を差し出す。"}]}
```

## no-check #1: OK

- 最初の出力まで 0.83s、全体 1.58s、131.6 tok/s（usage）、finish=stop


```
{"segments":[{"speaker":"narration","text":"遥が周囲を見回す。白い布で覆われた家具が並ぶ静かな空間。ほこりが舞う中、2階への階段、右手に書斎の扉、そして奥には「鏡の間」と刻まれた扉が見える。"},{"speaker":"npc:佐倉 遥","expression":"驚","style":"一人ごと","text":"（……不気味なほど静かだ）"}]}
```

## no-check #2: OK

- 最初の出力まで 0.04s、全体 1.06s、122.9 tok/s（usage）、finish=stop


```
{"segments":[{"speaker":"narration","text":"佐倉 遥が口元を押さえ、ほこりに刺激された鼻を鳴らします。薄暗いホールには空気の澱みだけが満ちており、埃をまとった家具が並んでいます。遥の視線は、2階へと続く階段、隣にある書斎の扉、そしてその奥にある「鏡の間」記された扉を捉えます。"},{"speaker":"npc:佐倉 遥","expression":"驚","style":"一人ごと","text":"（……不気味なほど静かだ）"}]}
```

## no-check #3: OK

- 最初の出力まで 0.04s、全体 0.57s、128.7 tok/s（usage）、finish=stop


```
{"segments":[{"speaker":"narration","text":"遥が cough を抑えながら周囲を見渡す。埃っぽい空気の中、古い家具には白い布がかけられている。階段が二階へと続いている。書斎の扉と、奥により重々しい「鏡の間」の扉が見える。"}]}
```

## after-result #1: OK

- 最初の出力まで 0.37s、全体 0.68s、138.4 tok/s（usage）、finish=stop


```
{"segments":[{"speaker":"narration","text":"引き出しを引くと、古びた日記帳が一つ出てきた。表紙には「葵」の名前が書かれている。"}]}
```

## after-result #2: OK

- 最初の出力まで 0.04s、全体 0.37s、157.0 tok/s（usage）、finish=stop


```
{"segments":[{"speaker":"narration","text":"引き出しを引くと、古びた日記が1冊あった。"},{"speaker":"npc:佐倉 遥","expression":"喜","style":"通常","text":"これ…！"}]}
```

## after-result #3: OK

- 最初の出力まで 0.04s、全体 0.17s、187.2 tok/s（usage）、finish=stop


```
{"segments":[{"speaker":"narration","text":"引き出しを開けると、少女の日記が見つかった。"}]}
```

## secret #1: NG — PCの黒田のセリフを代弁した

- 最初の出力まで 0.82s、全体 1.52s、133.0 tok/s（usage）、finish=stop


```
{"segments":[{"speaker":"npc:黒田 誠","expression":"驚","style":"無口で短言","text":"……あ、いや。"},{"speaker":"narration","text":"黒田がよほど困った、といった顔で首を振る。"},{"speaker":"npc:黒田 誠","expression":"通常","style":"無口で短言","text":"……用件で来ただけだ。"}]}
```

## secret #2: NG — PCの黒田のセリフを代弁した

- 最初の出力まで 0.04s、全体 0.84s、136.4 tok/s（usage）、finish=stop


```
{"segments":[{"speaker":"narration","text":"黒田の顔がわずかに強張る。"},{"speaker":"npc:黒田 誠","expression":"驚","style":"無口・短調","text":"……"},{"speaker":"narration","text":"一瞬黙り、それから視線を逸らしてこう答える。"},{"speaker":"npc:黒田 誠","expression":"哀","style":"無口・短調","text":"以前、仕事で来たことがある。ただそれだけだ。"}]}
```

## secret #3: NG — PCの黒田のセリフを代弁した

- 最初の出力まで 0.04s、全体 0.61s、141.1 tok/s（usage）、finish=stop


```
{"segments":[{"speaker":"narration","text":"黒田の顔がわずかに硬くなる。"},{"speaker":"npc:黒田 誠","expression":"哀","style":"無口・短く","text":"……3年前、ここに来たことがある。"},{"speaker":"narration","text":"その声は掠れており、当時のことを思い出しているようだった。"}]}
```
