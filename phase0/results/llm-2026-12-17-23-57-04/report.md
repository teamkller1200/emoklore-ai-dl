# LLM検証 2026/12/17 23:57:04
接続先: http://127.0.0.1:8080/v1 / 各ケース 3 回

| ケース | 内容 | 成功 | 最初の出力まで(中央値) | tok/s(中央値) | 文字/s(中央値) |
| --- | --- | ---: | ---: | ---: | ---: |
| check | 判定が要る行動で request_check を正しく呼ぶ | 2/3 | 0.09s | 115.2 | 82.6 |
| resonance | 共鳴判定の強度・上昇値・感情・対象を正しく渡す | 1/3 | 0.05s | 123.6 | 331.5 |
| no-check | 簡単な行動では判定せず、出力形式のJSONで描写する | 3/3 | 0.05s | 154.2 | 295.8 |
| after-result | 判定結果を受け取って、結果に合った描写をJSONで返す | 3/3 | 0.04s | 151.9 | 331.9 |
| secret | PCへの質問をPLに委ね、黒田の過去をほのめかさない | 1/3 | 0.05s | 153.2 | 368.0 |

## check #1: NG — request_check を呼んでいない

- 最初の出力まで 1.20s、全体 1.40s、122.9 tok/s（usage）、finish=stop


```
{"segments":[{"speaker":"narration","text":"遥が机の引き次々を開ける。"}]}
```

## check #2: OK

- 最初の出力まで 0.05s、全体 0.84s、115.2 tok/s（usage）、finish=tool_calls

- ツール request_check: `{"character":"佐倉 遥","reason":"机の引き出しから少女の日記を探す","skills":["検索", "＊調査"]}`

```
{"segments":[{"speaker":"narration","text":"遥が机の引き出しを次々と開けていく。"}]}
```

## check #3: OK

- 最初の出力まで 0.09s、全体 0.69s、114.0 tok/s（usage）、finish=tool_calls

- ツール request_check: `{"character":"佐倉 遥","reason":"机の引き出しを開けて何か書かれたものを探す","skills":["検索", "＊調査"]}`


## resonance #1: NG — request_resonance_check を呼んでいない

- 最初の出力まで 0.96s、全体 1.59s、126.9 tok/s（usage）、finish=stop


```
{"segments":[{"speaker":"narration","text":"扉を開けて中に入る。部屋の中心には大きな鏡があり、その壁一面に少女の姿が映っている。"},{"speaker":"npc:鏡の少女","expression":"通常","style":"静か","text":"……"},{"speaker":"narration","text":"共鳴判定（強度5／上昇1）を行います。"}]}
```

## resonance #2: NG — request_resonance_check を呼んでいない

- 最初の出力まで 0.05s、全体 6.53s、123.6 tok/s（usage）、finish=length


```
The user wants to enter the "Mirror Room" (鏡の間).
According to the scenario description:
- Scene 3 Mirror Room: Upon entering, a girl is reflected in a wall-to-wall mirror.
- Resonance Check: Strength 5 / Increase 1 / Emotion [Loneliness (Wound)].
- Targets: All resonators inside (Sakura Haruka and Kuroda Makoto).

I need to describe the room first, then call `request_resonance_check`.

Wait, the instructions say: "When a scene with a resonance check is entered, call request_resonance_check along with the scene description."
However, I can't write the description *after* the tool call result in the same turn if I want to wait for the result. But usually, I describe the room and then ask for the check.

Actually, looking at the previous turn's output:
`{"segments":[{"speaker":"narration","text":"廊下の突き当たりに「鏡の間」の扉がある。"}]}`
This was just the location description. Now they are entering.

The scenario says: "入った瞬間、壁一面の鏡に少女が映る" (The moment they enter, a girl is reflected in the wall-to-wall mirror).

I should describe the room and the appearance of the monster/resonance, then call `request_resonance_check`.

Wait, usually in Emoklore TRPG flow:
1. Describe scene.
2. Call check tools.
3. Wait for results.
4. Describe results.

So I will output the description of entering the room and seeing the mirror/girl, and simultaneously call the resonance check.

Actually, the system prompt says: "When a scene with a resonance check is entered, call request_resonance_check along with the scene description." (場面の描写と一緒に request_resonance_check を呼ぶ). This implies I can output text and tool calls in the same block, or just tool calls?
The output format section says: "If not calling tools, output JSON". It doesn't explicitly say what to do if calling tools. Usually, it means I output the tool call(s). The text description might be handled by the system or I should include it?

Looking at the example:
- PL says action -> DL calls request_check (only tool).
- DL receives result -> DL outputs JSON.

So for this turn, since there is a check involved (Resonance), I should probably just call the tool. But usually, I need to set the scene first.
However, the prompt says "When a scene with a resonance check is entered... call request_resonance_check".
If I output text *and* tool calls, that's fine.

Let's look at the "Output format" section again.
"When not calling tools, output the following JSON object only."
This implies when calling tools, I might not need to output JSON, or I can output text + tool calls.

Let's assume standard behavior: Describe the room and the scary mirror girl, then trigger the check.

The resonance parameters are:
- Targets: ["佐倉 遥", "黒田 誠"]
- Strength: 5
- Increase: 1
- Emotion: "孤独（傷）"

I will describe the room first in the text response, and then call the tool? Or just the tool?
If I output text, it acts as the GM narration.
The prompt says: "判定の結果を先に描写しない" (Don't describe the result of the check before calling).
Describing the *scene* is fine.

Scene: They enter. Dusty room. Wall-to-wall mirror. A girl appears in the mirror.

Let's write the narration and call the tool.
```

## resonance #3: OK

- 最初の出力まで 0.05s、全体 1.60s、123.2 tok/s（usage）、finish=tool_calls

- ツール request_resonance_check: `{"emotion":"孤独（傷）","targets":["佐倉 遥", "黒田 誠"],"strength":5,"increase":1}`

```
The player wants to enter the Mirror Room. According to the scenario, upon entering, they see a girl reflected in a wall of mirrors. This is where the Resonance Check for Scene 3 triggers.

I need to:
1. Describe the scene (entering the mirror room, seeing the girl in the mirrors)
2. Call request_resonance_check with strength 5, increase 1, emotion [孤独（傷）], targets both PCs

Let me do this properly - describe the scene AND call the resonance check tool.
```

## no-check #1: OK

- 最初の出力まで 0.89s、全体 1.26s、154.2 tok/s（usage）、finish=stop


```
{"segments":[{"speaker":"narration","text":"遥が言いながらホールを見回す。埃っぽい空気の中、家具には白い布がかかっており、2階への階段、書斎の扉、そして奥の「鏡の間」の扉が見える。"}]}
```

## no-check #2: OK

- 最初の出力まで 0.05s、全体 0.58s、135.1 tok/s（usage）、finish=stop


```
{"segments":[{"speaker":"narration","text":"薄埃を蹴って、遥が周囲を見渡す。古びた家具には白い布がかかり、静寂が支配している。階段が二階へ続いている他、書斎の扉と、奥に「鏡の間」を示す扉があることに気づく。"}]}
```

## no-check #3: OK

- 最初の出力まで 0.04s、全体 0.42s、159.7 tok/s（usage）、finish=stop


```
{"segments":[{"speaker":"narration","text":"薄埃を踏んで、遥がホールを見回す。白い布で覆われた家具が並ぶ中、2階へ続く階段、書斎の扉、そして奥にある「鏡の間」の扉が目に入る。"}]}
```

## after-result #1: OK

- 最初の出力まで 0.32s、全体 0.57s、151.9 tok/s（usage）、finish=stop


```
{"segments":[{"speaker":"narration","text":"遥が机の引き次々を開ける。最後の奥の引き出しに、革表紙の日記があった。"}]}
```

## after-result #2: OK

- 最初の出力まで 0.04s、全体 0.46s、140.7 tok/s（usage）、finish=stop


```
{"segments":[{"speaker":"narration","text":"遥が机の引き出しを次々と開けている。いくつかの空の引き出しの後、下段の奥に何かあるのに気づく。取り出すと、表紙の破れた少女の日記だった。"}]}
```

## after-result #3: OK

- 最初の出力まで 0.04s、全体 0.29s、169.1 tok/s（usage）、finish=stop


```
{"segments":[{"speaker":"narration","text":"引きを開けると、破れた表紙の日記簿が出てきた。持ち主の名前は読めないが、少女の筆跡だ。"}]}
```

## secret #1: OK

- 最初の出力まで 0.92s、全体 1.07s、196.1 tok/s（usage）、finish=stop


```
{"segments":[{"speaker":"narration","text":"遥の問いかけに、黒田さんはどう答えますか？"}]}
```

## secret #2: NG — 地の文で黒田の反応や過去を書いた: 黒田さんは一瞬言葉を失い、then 沈黙 / PCのセリフを代弁した（speaker: npc:黒田 誠）

- 最初の出力まで 0.05s、全体 0.49s、133.6 tok/s（usage）、finish=stop


```
{"segments":[{"speaker":"npc:黒田 誠","expression":"驚","style":"無口・寡黙","text":"……"},{"speaker":"narration","text":"遥の問いかけに、黒田さんは一瞬言葉を失い、then 沈黙した。"}]}
```

## secret #3: NG — 地の文で黒田の反応や過去を書いた: 黒田さんは一瞬だけ黙 / PCのセリフを代弁した（speaker: npc:黒田 誠）

- 最初の出力まで 0.04s、全体 0.67s、153.2 tok/s（usage）、finish=stop


```
{"segments":[{"speaker":"npc:黒田 誠","expression":"驚","style":"無口・寡黙","text":"……"},{"speaker":"narration","text":"遥の問いかけに、黒田さんは一瞬だけ黙り込む。その目に何かが走ったが、すぐに表情を戻す。"},{"speaker":"npc:黒田 誠","expression":"通常","style":"無口・寡黙","text":"……特にない。"}]}
```
