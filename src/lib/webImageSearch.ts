import { isSafeUrl, type WebImageCandidate } from '../types';

export interface WebImageSearchResponse {
  query: string;
  provider: string;
  results: WebImageCandidate[];
  error?: string;
}

function sanitizeImageCandidate(raw: unknown, idx: number): WebImageCandidate | null {
  if (!raw || typeof raw !== 'object') return null;
  const obj = raw as Record<string, unknown>;
  const imageUrl = typeof obj.imageUrl === 'string' ? obj.imageUrl.trim() : '';
  if (!imageUrl || !isSafeUrl(imageUrl)) return null;
  try {
    const parsed = new URL(imageUrl);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return null;
  } catch {
    return null;
  }
  const thumbnailUrl =
    typeof obj.thumbnailUrl === 'string' && isSafeUrl(obj.thumbnailUrl)
      ? obj.thumbnailUrl.trim()
      : imageUrl;
  const sourceUrl =
    typeof obj.sourceUrl === 'string' && isSafeUrl(obj.sourceUrl)
      ? obj.sourceUrl.trim()
      : imageUrl;
  return {
    id: typeof obj.id === 'string' && obj.id.trim() ? obj.id.trim() : `img_${idx}`,
    title: typeof obj.title === 'string' && obj.title.trim() ? obj.title.trim().slice(0, 120) : 'Web photo',
    imageUrl,
    thumbnailUrl,
    sourceUrl,
    credit: typeof obj.credit === 'string' && obj.credit.trim() ? obj.credit.trim().slice(0, 60) : 'Web',
    width: typeof obj.width === 'number' && obj.width > 0 ? obj.width : undefined,
    height: typeof obj.height === 'number' && obj.height > 0 ? obj.height : undefined,
  };
}

export async function searchWebImages(
  query: string,
  maxResults = 8,
  signal?: AbortSignal
): Promise<WebImageSearchResponse> {
  const cleaned = query.trim().slice(0, 200);
  if (!cleaned) {
    return { query: '', provider: 'none', results: [], error: 'Enter a topic to search for photos.' };
  }
  try {
    const res = await fetch('/api/image-search', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ query: cleaned, maxResults }),
      signal,
    });
    const data = (await res.json().catch(() => ({}))) as {
      provider?: string;
      results?: unknown[];
      error?: string;
    };
    if (!res.ok) {
      return {
        query: cleaned,
        provider: 'none',
        results: [],
        error: data.error || `Image search failed (${res.status}).`,
      };
    }
    const results = (Array.isArray(data.results) ? data.results : [])
      .map((item, idx) => sanitizeImageCandidate(item, idx))
      .filter((item): item is WebImageCandidate => item !== null);
    return {
      query: cleaned,
      provider: typeof data.provider === 'string' ? data.provider : 'openverse',
      results,
    };
  } catch (err) {
    if ((err as Error)?.name === 'AbortError') throw err;
    return {
      query: cleaned,
      provider: 'none',
      results: [],
      error: 'Web image search is unavailable right now.',
    };
  }
}

function extensionForMime(mime: string): string {
  switch (mime.toLowerCase()) {
    case 'image/png':
      return 'png';
    case 'image/webp':
      return 'webp';
    case 'image/gif':
      return 'gif';
    case 'image/avif':
      return 'avif';
    default:
      return 'jpg';
  }
}

function slugifyFileName(title: string): string {
  const slug = title
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 38);
  return slug || 'web-photo';
}

export async function downloadWebImageAsFile(
  candidate: WebImageCandidate,
  signal?: AbortSignal
): Promise<File> {
  const res = await fetch('/api/image-proxy', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ url: candidate.imageUrl }),
    signal,
  });
  if (!res.ok) {
    const errBody = (await res.json().catch(() => ({}))) as { error?: string };
    throw new Error(errBody.error || `Could not attach photo (${res.status}).`);
  }
  const blob = await res.blob();
  const mime = (blob.type || 'image/jpeg').split(';')[0].trim().toLowerCase();
  if (!mime.startsWith('image/') || mime.includes('svg')) {
    throw new Error('Selected photo is not a supported image format.');
  }
  const ext = extensionForMime(mime);
  const shortId = Math.random().toString(36).slice(2, 6);
  const fileName = `${slugifyFileName(candidate.title)}-${shortId}.${ext}`;
  return new File([blob], fileName, { type: mime });
}
