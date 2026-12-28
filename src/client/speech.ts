import type { SpeechClip } from './api.ts';

export interface SpeechPlayer {
  play: (clip: SpeechClip) => void;
  keep: (isCurrent: (clip: SpeechClip) => boolean) => void;
  configure: (on: boolean, volume: number) => void;
}

// 届いた音声を1つずつ順に再生する。onChange には再生中の音声（なければ null）を渡す
export function createSpeechPlayer(onChange: (clip: SpeechClip | null) => void, onBlocked: (blocked: boolean) => void): SpeechPlayer {
  const audio = new Audio();
  audio.defaultPlaybackRate = 1.25; // playbackRate はsrcを替えるたびにこの値へ戻る
  let queue: SpeechClip[] = [];
  let current: SpeechClip | null = null;
  let on = true;

  const next = (): void => {
    current = queue.shift() ?? null;
    onChange(current);
    if (current) {
      audio.src = `data:audio/mpeg;base64,${current.audio}`;
      start();
    } else {
      audio.pause();
    }
  };
  const start = (): void => {
    const clip = current;
    audio.play().then(() => onBlocked(false)).catch((err: unknown) => {
      if (!clip || current !== clip) return;
      // ブラウザは、画面が一度操作されるまで音を出させない
      if (err instanceof DOMException && err.name === 'NotAllowedError') {
        onBlocked(true);
        document.addEventListener('click', () => { if (current) start(); }, { once: true });
      } else {
        next();
      }
    });
  };
  audio.onended = next;
  audio.onerror = () => {
    if (audio.error) next();
  };

  return {
    play: (clip) => {
      if (!on) return;
      queue.push(clip);
      if (!current) next();
      else if (audio.paused) start(); // 着信などで止められたままにしない
    },
    keep: (isCurrent) => {
      queue = queue.filter(isCurrent);
      if (current && !isCurrent(current)) next();
    },
    configure: (nextOn, volume) => {
      on = nextOn;
      audio.volume = volume / 100;
      if (!on && (current || queue.length > 0)) {
        queue = [];
        next();
      }
    },
  };
}
