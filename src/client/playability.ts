import { ensureApiReady } from './components/YouTubePlayer';

/** Player error codes that mean "this video will never play here". */
const UNPLAYABLE_CODES = new Set([2, 100, 101, 150]);
const PER_VIDEO_TIMEOUT_MS = 6000;

export function describePlayerError(code: number | null): string {
  switch (code) {
    case 101:
    case 150:
      return '영상 소유자가 YouTube 밖에서의 재생을 막아 둔 영상입니다.';
    case 100:
      return '삭제되었거나 비공개인 영상입니다.';
    case 2:
      return '영상 주소가 올바르지 않습니다.';
    case 153:
      return 'YouTube가 이 페이지의 재생 요청을 거부했습니다. 주소창의 주소로 직접 접속했는지 확인해 주세요.';
    default:
      return '이 영상을 재생하지 못했습니다.';
  }
}

const PARALLEL_PLAYERS = 3;

/** One hidden, muted player that reports whether a given video starts playing. */
async function createProbe(): Promise<{ check(videoId: string): Promise<boolean>; dispose(): void }> {
  // Off-screen rather than display:none, which stops the player from loading at all.
  const holder = document.createElement('div');
  holder.style.cssText = 'position:fixed;left:-10000px;top:0;width:320px;height:200px;';
  holder.setAttribute('aria-hidden', 'true');
  const target = document.createElement('div');
  holder.appendChild(target);
  document.body.appendChild(holder);

  let settle: ((playable: boolean) => void) | null = null;
  let player: any;
  const dispose = () => {
    settle = null;
    try {
      player?.destroy();
    } catch {
      // Already gone.
    }
    holder.remove();
  };

  try {
    await new Promise<void>((resolve, reject) => {
      const timer = window.setTimeout(() => reject(new Error('player timeout')), 15000);
      player = new window.YT.Player(target, {
        width: 320,
        height: 200,
        playerVars: { controls: 0, disablekb: 1, playsinline: 1 },
        events: {
          onReady: () => {
            window.clearTimeout(timer);
            resolve();
          },
          onError: (event: { data: number }) => settle?.(!UNPLAYABLE_CODES.has(event.data)),
          onStateChange: (event: { data: number }) => {
            if (event.data === 1) settle?.(true);
          }
        }
      });
    });
    player.mute();
  } catch (error) {
    dispose();
    throw error;
  }

  return {
    check: (videoId) =>
      new Promise<boolean>((resolve) => {
        // A video that neither plays nor errors in time is given the benefit of the doubt.
        const timer = window.setTimeout(() => finish(true), PER_VIDEO_TIMEOUT_MS);
        const finish = (playable: boolean) => {
          window.clearTimeout(timer);
          settle = null;
          resolve(playable);
        };
        settle = finish;
        player.loadVideoById({ videoId, startSeconds: 0 });
      }),
    dispose
  };
}

/**
 * Tries each video once in hidden, muted players and returns the ones that cannot be
 * embedded. Many official music videos allow playback only on youtube.com, and the only
 * reliable way to find out is to try from the browser that will actually play them.
 */
export async function findUnplayable(
  videoIds: string[],
  onProgress: (done: number, total: number) => void,
  signal: AbortSignal
): Promise<string[]> {
  await ensureApiReady();
  if (signal.aborted || videoIds.length === 0) return [];

  const unplayable = new Set<string>();
  let cursor = 0;
  let done = 0;

  async function worker(): Promise<void> {
    const probe = await createProbe();
    try {
      while (cursor < videoIds.length && !signal.aborted) {
        const videoId = videoIds[cursor];
        cursor += 1;
        if (!(await probe.check(videoId))) unplayable.add(videoId);
        done += 1;
        onProgress(done, videoIds.length);
      }
    } finally {
      probe.dispose();
    }
  }

  await Promise.all(Array.from({ length: Math.min(PARALLEL_PLAYERS, videoIds.length) }, worker));
  return signal.aborted ? [] : videoIds.filter((videoId) => unplayable.has(videoId));
}
