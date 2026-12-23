/**
 * Recognises a pasted video link and works out how the app should show it.
 *
 * Nothing is uploaded or fetched — a video is just a link. Parsing happens on
 * the server so every client gets the same `provider` / `embedUrl` /
 * `thumbnailUrl` instead of each re-implementing URL sniffing.
 *
 * Unknown hosts are accepted as `other` (opened in the browser, no embed), so a
 * group can still link a Google Drive or Dailymotion clip.
 */
export const VIDEO_PROVIDERS = [
  'youtube',
  'vimeo',
  'facebook',
  'tiktok',
  'instagram',
  'other',
] as const;
export type VideoProvider = (typeof VIDEO_PROVIDERS)[number];

export interface ParsedVideoLink {
  provider: VideoProvider;
  /** The provider's own id, when one can be read from the URL. */
  videoId: string | null;
  /** The cleaned-up link to open. */
  url: string;
  /** Iframe-able URL, or null when the provider has no simple embed. */
  embedUrl: string | null;
  /** Preview image, or null when it cannot be derived without an API call. */
  thumbnailUrl: string | null;
}

const YOUTUBE_ID = /^[A-Za-z0-9_-]{11}$/;

/** Lower-cased host without a leading `www.` / `m.` / `mobile.`. */
function bareHost(u: URL): string {
  return u.hostname.toLowerCase().replace(/^(www\.|m\.|mobile\.)/, '');
}

function youtube(u: URL, host: string): string | null {
  if (host === 'youtu.be') {
    return u.pathname.split('/')[1] || null;
  }
  if (host === 'youtube.com' || host === 'music.youtube.com' || host === 'youtube-nocookie.com') {
    const v = u.searchParams.get('v');
    if (v) return v;
    // /shorts/ID, /embed/ID, /live/ID, /v/ID
    const m = u.pathname.match(/^\/(shorts|embed|live|v)\/([^/?#]+)/);
    if (m) return m[2];
  }
  return null;
}

/**
 * Parses a user-supplied link. Returns `null` when it is not an http(s) URL —
 * `javascript:`, `data:` and friends must never be stored, since clients will
 * open the link as-is.
 */
export function parseVideoLink(raw: string): ParsedVideoLink | null {
  let u: URL;
  try {
    u = new URL(raw.trim());
  } catch {
    return null;
  }
  if (u.protocol !== 'https:' && u.protocol !== 'http:') return null;
  if (!u.hostname.includes('.')) return null;

  const host = bareHost(u);
  const url = u.toString();

  if (host === 'youtu.be' || host.endsWith('youtube.com') || host === 'youtube-nocookie.com') {
    const id = youtube(u, host);
    if (!id || !YOUTUBE_ID.test(id)) return null;
    return {
      provider: 'youtube',
      videoId: id,
      // Canonical form, so the same clip pasted as youtu.be / shorts / watch
      // collapses to one URL — that is what the duplicate check compares.
      url: `https://www.youtube.com/watch?v=${id}`,
      embedUrl: `https://www.youtube.com/embed/${id}`,
      thumbnailUrl: `https://img.youtube.com/vi/${id}/hqdefault.jpg`,
    };
  }

  if (host === 'vimeo.com' || host === 'player.vimeo.com') {
    const m = u.pathname.match(/(?:^|\/)(\d{4,})(?:\/|$)/);
    if (!m) return null;
    const id = m[1];
    return {
      provider: 'vimeo',
      videoId: id,
      url: `https://vimeo.com/${id}`,
      embedUrl: `https://player.vimeo.com/video/${id}`,
      // Vimeo thumbnails need an oEmbed/API call; left to the client.
      thumbnailUrl: null,
    };
  }

  if (host === 'facebook.com' || host === 'fb.watch' || host === 'fb.com') {
    const m = u.pathname.match(/\/videos\/(?:[^/]+\/)?(\d+)/);
    return {
      provider: 'facebook',
      videoId: m?.[1] ?? u.searchParams.get('v'),
      url,
      embedUrl: `https://www.facebook.com/plugins/video.php?href=${encodeURIComponent(url)}`,
      thumbnailUrl: null,
    };
  }

  if (host === 'tiktok.com' || host.endsWith('.tiktok.com')) {
    const m = u.pathname.match(/\/video\/(\d+)/);
    return {
      provider: 'tiktok',
      videoId: m?.[1] ?? null,
      url,
      // Short links (vm.tiktok.com/…) carry no id, so no embed for those.
      embedUrl: m ? `https://www.tiktok.com/embed/v2/${m[1]}` : null,
      thumbnailUrl: null,
    };
  }

  if (host === 'instagram.com') {
    const m = u.pathname.match(/^\/(reel|reels|p|tv)\/([^/?#]+)/);
    return {
      provider: 'instagram',
      videoId: m?.[2] ?? null,
      url,
      embedUrl: m ? `https://www.instagram.com/${m[1] === 'reels' ? 'reel' : m[1]}/${m[2]}/embed` : null,
      thumbnailUrl: null,
    };
  }

  return { provider: 'other', videoId: null, url, embedUrl: null, thumbnailUrl: null };
}
