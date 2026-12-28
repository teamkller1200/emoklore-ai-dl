import test from 'node:test';
import assert from 'node:assert/strict';
import { createSpeechPlayer } from './speech.ts';

test('スキップすると、再生中の描写の残りだけを飛ばし、次の描写は再生する', () => {
  class FakeAudio {
    src = '';
    paused = false;
    play() { return Promise.resolve(); }
    pause() {}
  }
  Object.assign(globalThis, { Audio: FakeAudio });
  const played: Array<string | null> = [];
  const player = createSpeechPlayer((clip) => played.push(clip && clip.audio), () => {});
  const clip = (eventId: string, audio: string) => ({ eventId, speaker: 'narration', audio });

  player.skip(); // 何も再生していなければ何もしない
  player.play(clip('e1', '1文目'));
  player.play(clip('e1', '2文目'));
  player.skip();
  player.play(clip('e1', '遅れて届いた3文目'));
  player.play(clip('e2', '次の描写'));
  assert.deepEqual(played, ['1文目', null, '次の描写']);
  player.play(clip('e3', 'さらに次の描写'));
  player.skip();
  assert.equal(played.at(-1), 'さらに次の描写');
});
