import { LIMITS, PlaylistItem } from '../shared/types.js';

const VIDEO_ID = /^[a-zA-Z0-9_-]{11}$/;
const YOUTUBE_HOSTS = new Set(['youtube.com', 'm.youtube.com', 'music.youtube.com', 'youtube-nocookie.com']);

function parseVideoIdFromUrl(value: string): string | null {
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return null;
  }

  const host = url.hostname.toLowerCase().replace(/^www\./, '');
  const segments = url.pathname.split('/').filter(Boolean);
  let candidate: string | null | undefined;

  if (host === 'youtu.be') {
    candidate = segments[0];
  } else if (YOUTUBE_HOSTS.has(host)) {
    candidate = url.searchParams.get('v');
    if (!candidate && ['shorts', 'embed', 'live', 'v'].includes(segments[0])) {
      candidate = segments[1];
    }
  }

  return candidate && VIDEO_ID.test(candidate) ? candidate : null;
}

const PLAYLIST_ID = /^[A-Za-z0-9_-]{10,80}$/;

/** `list=` of a YouTube URL. Auto-generated mixes (RD…) differ per viewer, so they are not expanded. */
function parsePlaylistIdFromUrl(value: string): string | null {
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return null;
  }
  const host = url.hostname.toLowerCase().replace(/^www\./, '');
  if (host !== 'youtu.be' && !YOUTUBE_HOSTS.has(host)) return null;
  const list = url.searchParams.get('list');
  return list && PLAYLIST_ID.test(list) && !list.startsWith('RD') ? list : null;
}

type Entry =
  | { kind: 'video'; item: PlaylistItem }
  /** A playlist link; `fallback` is the single video the link also points at, if any. */
  | { kind: 'playlist'; listId: string; fallback?: PlaylistItem };

function parseEntry(entry: string): Entry | null {
  // "URL | answer" lets the host set the accepted answer explicitly.
  const pipeIndex = entry.indexOf('|');
  const target = (pipeIndex >= 0 ? entry.slice(0, pipeIndex) : entry).trim();
  const answer = pipeIndex >= 0 ? entry.slice(pipeIndex + 1).trim().slice(0, 120) : '';

  const withScheme = /^(www\.|m\.|music\.)?(youtube\.com|youtu\.be)\//i.test(target) ? `https://${target}` : target;
  const videoId = parseVideoIdFromUrl(withScheme) ?? (VIDEO_ID.test(target) ? target : null);
  const item = videoId ? { videoId, title: videoId, ...(answer ? { answerOverride: answer } : {}) } : undefined;

  // An explicit answer only makes sense for one video, so such a line is never expanded.
  const listId = answer ? null : parsePlaylistIdFromUrl(withScheme);
  if (listId) return { kind: 'playlist', listId, fallback: item };
  return item ? { kind: 'video', item } : null;
}

function parseEntries(input: string): Entry[] {
  const entries: Entry[] = [];
  for (const line of input.slice(0, LIMITS.playlistInputLength).split(/\r?\n/)) {
    const parts = line.includes('|') ? [line] : line.split(',');
    for (const part of parts) {
      const entry = parseEntry(part.trim());
      if (entry) entries.push(entry);
    }
  }
  return entries;
}

function collect(candidates: Iterable<PlaylistItem>): PlaylistItem[] {
  const seen = new Set<string>();
  const items: PlaylistItem[] = [];
  for (const item of candidates) {
    if (seen.has(item.videoId)) continue;
    seen.add(item.videoId);
    items.push(item);
    if (items.length >= LIMITS.playlistItems) break;
  }
  return items;
}

/**
 * Accepts YouTube URLs or 11-character video IDs, one per line. Lines without an
 * explicit `| answer` may also hold several comma-separated entries. Playlist links
 * count only as the single video they point at; see `resolvePlaylistInput`.
 */
export function parsePlaylistInput(input: string): PlaylistItem[] {
  return collect(
    parseEntries(input).flatMap((entry) => (entry.kind === 'video' ? [entry.item] : entry.fallback ? [entry.fallback] : []))
  );
}

export type PlaylistFetcher = (listId: string) => Promise<string[]>;

const BROWSER_HEADERS = {
  'user-agent':
    'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
  'accept-language': 'en-US,en;q=0.9',
  // Skips the cookie-consent interstitial served in some regions.
  cookie: 'SOCS=CAI; CONSENT=YES+1'
};

function videoIdsFromPlaylistPage(html: string): string[] {
  const ids: string[] = [];
  const match = html.match(/var ytInitialData = (\{.*?\});<\/script>/s);
  if (match) {
    try {
      const walk = (node: unknown): void => {
        if (Array.isArray(node)) {
          node.forEach(walk);
        } else if (node && typeof node === 'object') {
          const record = node as Record<string, any>;
          const lockup = record.lockupViewModel;
          if (lockup?.contentType === 'LOCKUP_CONTENT_TYPE_VIDEO' && typeof lockup.contentId === 'string') {
            ids.push(lockup.contentId);
          } else if (typeof record.playlistVideoRenderer?.videoId === 'string') {
            ids.push(record.playlistVideoRenderer.videoId);
          }
          Object.values(record).forEach(walk);
        }
      };
      walk(JSON.parse(match[1]));
    } catch {
      // Fall through to the feed below.
    }
  }
  return ids.filter((id) => VIDEO_ID.test(id));
}

/**
 * Lists a public playlist's videos without an API key: first from the playlist page
 * (up to ~100 videos), then from the public feed (15 videos) if the page layout changed.
 */
export const fetchPlaylistVideoIds: PlaylistFetcher = async (listId) => {
  try {
    const response = await fetch(`https://www.youtube.com/playlist?list=${encodeURIComponent(listId)}&hl=en`, {
      headers: BROWSER_HEADERS,
      signal: AbortSignal.timeout(8000)
    });
    if (response.ok) {
      const ids = videoIdsFromPlaylistPage(await response.text());
      if (ids.length > 0) return ids;
    }
  } catch {
    // Try the feed.
  }

  try {
    const response = await fetch(`https://www.youtube.com/feeds/videos.xml?playlist_id=${encodeURIComponent(listId)}`, {
      signal: AbortSignal.timeout(8000)
    });
    if (!response.ok) return [];
    const xml = await response.text();
    return Array.from(xml.matchAll(/<yt:videoId>([a-zA-Z0-9_-]{11})<\/yt:videoId>/g), (m) => m[1]);
  } catch {
    return [];
  }
};

/** Like `parsePlaylistInput`, but playlist links are expanded into their videos. */
export async function resolvePlaylistInput(
  input: string,
  fetchPlaylist: PlaylistFetcher = fetchPlaylistVideoIds
): Promise<PlaylistItem[]> {
  const entries = parseEntries(input).slice(0, LIMITS.playlistItems);
  const expanded = await Promise.all(
    entries.map(async (entry): Promise<PlaylistItem[]> => {
      if (entry.kind === 'video') return [entry.item];
      const ids = await fetchPlaylist(entry.listId).catch(() => [] as string[]);
      if (ids.length === 0) return entry.fallback ? [entry.fallback] : [];
      return ids.map((videoId) => ({ videoId, title: videoId }));
    })
  );
  return collect(expanded.flat());
}

export type TitleFetcher = (videoId: string) => Promise<{ title: string; author?: string } | null>;

export const fetchTitleFromOEmbed: TitleFetcher = async (videoId) => {
  const target = `https://www.youtube.com/watch?v=${videoId}`;
  try {
    const response = await fetch(`https://www.youtube.com/oembed?url=${encodeURIComponent(target)}&format=json`, {
      signal: AbortSignal.timeout(5000)
    });
    if (!response.ok) return null;
    const body = (await response.json()) as { title?: unknown; author_name?: unknown };
    const title = typeof body.title === 'string' ? body.title.trim() : '';
    if (!title) return null;
    return { title, author: typeof body.author_name === 'string' ? body.author_name : undefined };
  } catch {
    return null;
  }
};

/**
 * Looks up titles a few at a time. Entries whose title cannot be fetched are kept
 * only if the host supplied an answer; otherwise nobody could ever guess them.
 */
export async function hydrateTitles(
  playlist: PlaylistItem[],
  fetchTitle: TitleFetcher = fetchTitleFromOEmbed,
  concurrency = 5
): Promise<{ items: PlaylistItem[]; skipped: number }> {
  const results: Array<PlaylistItem | null> = new Array(playlist.length).fill(null);
  let cursor = 0;

  async function worker(): Promise<void> {
    while (cursor < playlist.length) {
      const index = cursor;
      cursor += 1;
      const item = playlist[index];
      const fetched = await fetchTitle(item.videoId);
      if (fetched) {
        results[index] = { ...item, title: fetched.title, author: fetched.author };
      } else if (item.answerOverride) {
        results[index] = { ...item, title: item.answerOverride };
      }
    }
  }

  await Promise.all(Array.from({ length: Math.min(concurrency, playlist.length) }, worker));
  const items = results.filter((item): item is PlaylistItem => item !== null);
  return { items, skipped: playlist.length - items.length };
}
