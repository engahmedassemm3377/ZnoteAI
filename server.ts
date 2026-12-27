import 'dotenv/config';
import express, { type Request, type Response } from 'express';
import dns from 'node:dns/promises';
import fs from 'fs';
import net from 'node:net';
import path from 'path';
import { fileURLToPath } from 'url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const PORT = Number(process.env.PORT) || 3000;
const IS_PROD = process.env.NODE_ENV === 'production';

function disableViteWebSocket(code: string): string {
  return code
    .replace(
      'transport.connect(createHMRHandler(handleMessage));',
      '/* HMR WebSocket disabled in preview */'
    )
    .replace(
      'else throw new SendBeforeConnectError("send was called before connect");',
      'else return;'
    );
}

async function sendPatchedViteClient(
  vite: { transformRequest: (url: string) => Promise<{ code?: string } | null> },
  response: Response,
  next: (error?: unknown) => void
): Promise<void> {
  try {
    const result = await vite.transformRequest('/@vite/client');
    if (!result?.code) {
      next();
      return;
    }
    response.setHeader('Content-Type', 'application/javascript; charset=utf-8');
    response.setHeader('Cache-Control', 'no-cache');
    response.send(disableViteWebSocket(result.code));
  } catch {
    next();
  }
}

async function serveDevelopment(app: ReturnType<typeof express>): Promise<void> {
  const { createServer: createViteServer } = await import('vite');
  const vite = await createViteServer({
    server: { middlewareMode: true, hmr: false, ws: false },
    appType: 'spa',
  });
  // With HMR disabled in preview, Vite 8's /@vite/client still opens a WebSocket.
  // Keep its browser helpers while suppressing that connection.
  app.get('/@vite/client', (_req: Request, res: Response, next) => {
    void sendPatchedViteClient(vite, res, next);
  });
  app.use(vite.middlewares);
}

function serveProduction(app: ReturnType<typeof express>): void {
  const distDir = path.resolve(__dirname, 'dist');
  if (!fs.existsSync(distDir)) return;
  app.use(express.static(distDir));
  app.get('*', (_req: Request, res: Response) => {
    res.sendFile(path.join(distDir, 'index.html'));
  });
}

const WEB_SEARCH_TIMEOUT_MS = 8000;
const WEB_SEARCH_MAX_QUERY_LEN = 300;
const WEB_SEARCH_RATE_WINDOW_MS = 60_000;
const WEB_SEARCH_RATE_LIMIT = 20;
const webSearchRateBuckets = new Map<string, { count: number; resetAt: number }>();

interface WebSearchResultItem {
  title: string;
  url: string;
  snippet: string;
}

function checkWebSearchRateLimit(ip: string): boolean {
  const now = Date.now();
  const bucket = webSearchRateBuckets.get(ip);
  if (!bucket || now >= bucket.resetAt) {
    if (webSearchRateBuckets.size > 500) {
      for (const [k, v] of webSearchRateBuckets) {
        if (now >= v.resetAt) webSearchRateBuckets.delete(k);
      }
    }
    webSearchRateBuckets.set(ip, { count: 1, resetAt: now + WEB_SEARCH_RATE_WINDOW_MS });
    return true;
  }
  if (bucket.count >= WEB_SEARCH_RATE_LIMIT) return false;
  bucket.count += 1;
  return true;
}

function decodeHtmlEntities(input: string): string {
  return input
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;|&#x27;|&apos;/g, "'")
    .replace(/&nbsp;/g, ' ')
    .replace(/&#(\d+);/g, (_m, code) => {
      const n = Number(code);
      return Number.isFinite(n) && n > 0 && n < 0x110000 ? String.fromCodePoint(n) : '';
    })
    .replace(/&#x([0-9a-fA-F]+);/g, (_m, hex) => {
      const n = parseInt(hex, 16);
      return Number.isFinite(n) && n > 0 && n < 0x110000 ? String.fromCodePoint(n) : '';
    });
}

function stripHtmlTags(input: string): string {
  return decodeHtmlEntities(input.replace(/<[^>]+>/g, ' ')).replace(/\s+/g, ' ').trim();
}

function sanitizeHttpUrl(raw: string): string | null {
  const trimmed = decodeHtmlEntities(raw).trim();
  if (!trimmed) return null;
  let candidate = trimmed;
  if (candidate.startsWith('//')) candidate = `https:${candidate}`;
  try {
    const parsed = new URL(candidate);
    if (parsed.hostname.endsWith('duckduckgo.com') && parsed.pathname.startsWith('/l/')) {
      const uddg = parsed.searchParams.get('uddg');
      if (uddg) {
        const target = new URL(uddg);
        if (target.protocol === 'http:' || target.protocol === 'https:') {
          return target.toString();
        }
      }
      return null;
    }
    if (parsed.protocol === 'http:' || parsed.protocol === 'https:') {
      return parsed.toString();
    }
    return null;
  } catch {
    return null;
  }
}

function parseDuckDuckGoHtml(html: string, maxResults: number): WebSearchResultItem[] {
  const results: WebSearchResultItem[] = [];
  const seen = new Set<string>();
  const blockRegex = /<div[^>]*class="[^"]*\bresult__body\b[^"]*"[^>]*>([\s\S]*?)<\/div>\s*<\/div>/gi;
  let match: RegExpExecArray | null;

  while ((match = blockRegex.exec(html)) !== null && results.length < maxResults) {
    const block = match[1];
    const linkMatch = block.match(/<a[^>]*class="[^"]*\bresult__a\b[^"]*"[^>]*href="([^"]+)"[^>]*>([\s\S]*?)<\/a>/i);
    if (!linkMatch) continue;
    const url = sanitizeHttpUrl(linkMatch[1]);
    if (!url || seen.has(url)) continue;
    const title = stripHtmlTags(linkMatch[2]).slice(0, 180);
    if (!title) continue;
    const snippetMatch = block.match(/<a[^>]*class="[^"]*\bresult__snippet\b[^"]*"[^>]*>([\s\S]*?)<\/a>|<div[^>]*class="[^"]*\bresult__snippet\b[^"]*"[^>]*>([\s\S]*?)<\/div>/i);
    const snippet = stripHtmlTags(snippetMatch?.[1] || snippetMatch?.[2] || '').slice(0, 360);
    seen.add(url);
    results.push({ title, url, snippet });
  }

  // Fallback anchor scan if DuckDuckGo changes outer wrapper markup
  if (results.length === 0) {
    const anchorRegex = /<a[^>]*class="[^"]*\bresult__a\b[^"]*"[^>]*href="([^"]+)"[^>]*>([\s\S]*?)<\/a>/gi;
    while ((match = anchorRegex.exec(html)) !== null && results.length < maxResults) {
      const url = sanitizeHttpUrl(match[1]);
      if (!url || seen.has(url)) continue;
      const title = stripHtmlTags(match[2]).slice(0, 180);
      if (!title) continue;
      seen.add(url);
      results.push({ title, url, snippet: '' });
    }
  }

  return results;
}

async function fetchDuckDuckGoInstantAnswer(
  query: string,
  maxResults: number,
  signal: AbortSignal
): Promise<WebSearchResultItem[]> {
  const endpoint = new URL('https://api.duckduckgo.com/');
  endpoint.searchParams.set('q', query);
  endpoint.searchParams.set('format', 'json');
  endpoint.searchParams.set('no_html', '1');
  endpoint.searchParams.set('skip_disambig', '1');
  const response = await fetch(endpoint.toString(), {
    headers: { Accept: 'application/json', 'User-Agent': 'Z-Notes-Search/1.0' },
    signal,
  });
  if (!response.ok) return [];
  const data = (await response.json()) as {
    Heading?: string;
    AbstractText?: string;
    AbstractURL?: string;
    RelatedTopics?: Array<{
      Text?: string;
      FirstURL?: string;
      Topics?: Array<{ Text?: string; FirstURL?: string }>;
    }>;
  };
  const results: WebSearchResultItem[] = [];
  const seen = new Set<string>();
  const add = (title: string, rawUrl: string, snippet: string) => {
    if (results.length >= maxResults) return;
    const url = sanitizeHttpUrl(rawUrl);
    if (!url || seen.has(url)) return;
    seen.add(url);
    results.push({
      title: title.slice(0, 180) || url,
      url,
      snippet: snippet.slice(0, 360),
    });
  };
  if (data.AbstractURL && data.AbstractText) {
    add(data.Heading || query, data.AbstractURL, data.AbstractText);
  }
  for (const topic of data.RelatedTopics ?? []) {
    if (topic.FirstURL && topic.Text) {
      add(topic.Text.split(' - ')[0] || topic.Text.slice(0, 80), topic.FirstURL, topic.Text);
    }
    for (const sub of topic.Topics ?? []) {
      if (sub.FirstURL && sub.Text) {
        add(sub.Text.split(' - ')[0] || sub.Text.slice(0, 80), sub.FirstURL, sub.Text);
      }
    }
  }
  return results;
}

async function handleWebSearch(req: Request, res: Response): Promise<void> {
  const ip = req.ip || req.socket.remoteAddress || 'local';
  if (!checkWebSearchRateLimit(ip)) {
    res.status(429).json({ error: 'Too many web searches. Wait a moment and try again.' });
    return;
  }

  const rawQuery = typeof req.body?.query === 'string' ? req.body.query.trim() : '';
  if (!rawQuery || rawQuery.length > WEB_SEARCH_MAX_QUERY_LEN) {
    res.status(400).json({ error: 'Provide a search query between 1 and 300 characters.' });
    return;
  }

  const requestedMax = Number(req.body?.maxResults);
  const maxResults = Number.isFinite(requestedMax)
    ? Math.max(1, Math.min(8, Math.floor(requestedMax)))
    : 5;

  const controller = new AbortController();
  const timeoutId = setTimeout(() => controller.abort(), WEB_SEARCH_TIMEOUT_MS);

  try {
    const endpoint = new URL('https://html.duckduckgo.com/html/');
    endpoint.searchParams.set('q', rawQuery);
    const response = await fetch(endpoint.toString(), {
      headers: {
        Accept: 'text/html',
        'User-Agent': 'Mozilla/5.0 (compatible; Z-Notes/1.0)',
      },
      signal: controller.signal,
    });

    let results: WebSearchResultItem[] = [];
    if (response.ok) {
      const html = await response.text();
      results = parseDuckDuckGoHtml(html, maxResults);
    }
    if (results.length === 0) {
      results = await fetchDuckDuckGoInstantAnswer(rawQuery, maxResults, controller.signal);
    }

    res.json({ query: rawQuery, provider: 'duckduckgo', results });
  } catch (err) {
    const aborted = (err as Error)?.name === 'AbortError';
    res.status(aborted ? 504 : 502).json({
      error: aborted
        ? 'DuckDuckGo search timed out. Try a shorter query.'
        : 'Web search is temporarily unavailable.',
      results: [],
    });
  } finally {
    clearTimeout(timeoutId);
  }
}

const IMAGE_SEARCH_TIMEOUT_MS = 8000;
const IMAGE_PROXY_TIMEOUT_MS = 8000;
const IMAGE_PROXY_MAX_BYTES = 5 * 1024 * 1024;
const IMAGE_SEARCH_MAX_QUERY_LEN = 200;
const IMAGE_RATE_WINDOW_MS = 60_000;
const IMAGE_RATE_LIMIT = 24;
const imageRateBuckets = new Map<string, { count: number; resetAt: number }>();

interface WebImageResultItem {
  id: string;
  title: string;
  imageUrl: string;
  thumbnailUrl: string;
  sourceUrl: string;
  credit: string;
  width?: number;
  height?: number;
}

function checkImageRateLimit(ip: string): boolean {
  const now = Date.now();
  const bucket = imageRateBuckets.get(ip);
  if (!bucket || now >= bucket.resetAt) {
    if (imageRateBuckets.size > 500) {
      for (const [k, v] of imageRateBuckets) {
        if (now >= v.resetAt) imageRateBuckets.delete(k);
      }
    }
    imageRateBuckets.set(ip, { count: 1, resetAt: now + IMAGE_RATE_WINDOW_MS });
    return true;
  }
  if (bucket.count >= IMAGE_RATE_LIMIT) return false;
  bucket.count += 1;
  return true;
}

function isPrivateOrReservedIp(ip: string): boolean {
  const family = net.isIP(ip);
  if (family === 4) {
    const parts = ip.split('.').map(Number);
    if (parts.length !== 4 || parts.some((n) => !Number.isInteger(n) || n < 0 || n > 255)) {
      return true;
    }
    const [a, b] = parts;
    if (a === 0 || a === 10 || a === 127) return true;
    if (a === 100 && b >= 64 && b <= 127) return true;
    if (a === 169 && b === 254) return true;
    if (a === 172 && b >= 16 && b <= 31) return true;
    if (a === 192 && b === 168) return true;
    if (a === 192 && b === 0) return true;
    if (a === 198 && (b === 18 || b === 19)) return true;
    if (a >= 224) return true;
    return false;
  }
  if (family === 6) {
    const lower = ip.toLowerCase();
    if (lower === '::' || lower === '::1') return true;
    if (lower.startsWith('fc') || lower.startsWith('fd')) return true;
    if (lower.startsWith('fe8') || lower.startsWith('fe9') || lower.startsWith('fea') || lower.startsWith('feb')) {
      return true;
    }
    if (lower.startsWith('ff')) return true;
    const mapped = lower.match(/^::ffff:(\d+\.\d+\.\d+\.\d+)$/);
    if (mapped) return isPrivateOrReservedIp(mapped[1]);
    return false;
  }
  return true;
}

async function assertPublicHttpUrl(rawUrl: string): Promise<URL> {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    throw new Error('Invalid image URL.');
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new Error('Only http and https URLs are allowed.');
  }
  if (parsed.username || parsed.password) {
    throw new Error('URLs with embedded credentials are not allowed.');
  }
  if (parsed.port && parsed.port !== '80' && parsed.port !== '443') {
    throw new Error('Unsupported URL port.');
  }
  const hostname = parsed.hostname.replace(/^\[|\]$/g, '').toLowerCase();
  if (!hostname || hostname === 'localhost' || hostname.endsWith('.local') || hostname.endsWith('.internal')) {
    throw new Error('Disallowed image host.');
  }
  if (net.isIP(hostname)) {
    if (isPrivateOrReservedIp(hostname)) {
      throw new Error('Private or reserved IP addresses are blocked.');
    }
    return parsed;
  }
  const records = await dns.lookup(hostname, { all: true });
  if (!records.length || records.some((r) => isPrivateOrReservedIp(r.address))) {
    throw new Error('Image host resolves to a restricted network address.');
  }
  return parsed;
}

function isRasterImageUrl(url: string): boolean {
  try {
    const pathname = new URL(url).pathname.toLowerCase();
    return !pathname.endsWith('.svg') && !pathname.endsWith('.svgz');
  } catch {
    return false;
  }
}

async function fetchOpenverseImages(
  query: string,
  maxResults: number,
  signal: AbortSignal
): Promise<WebImageResultItem[]> {
  const endpoint = new URL('https://api.openverse.org/v1/images/');
  endpoint.searchParams.set('q', query);
  endpoint.searchParams.set('page_size', String(Math.min(16, maxResults + 4)));
  endpoint.searchParams.set('mature', 'false');
  const res = await fetch(endpoint.toString(), {
    headers: { Accept: 'application/json', 'User-Agent': 'Z-Notes/1.0' },
    signal,
  });
  if (!res.ok) return [];
  const data = (await res.json()) as {
    results?: Array<{
      id?: string;
      title?: string;
      url?: string;
      thumbnail?: string;
      foreign_landing_url?: string;
      creator?: string;
      source?: string;
      width?: number;
      height?: number;
      filetype?: string;
    }>;
  };
  const out: WebImageResultItem[] = [];
  const seen = new Set<string>();
  for (const item of data.results ?? []) {
    if (out.length >= maxResults) break;
    if (item.filetype && item.filetype.toLowerCase().includes('svg')) continue;
    const imageUrl = item.url ? sanitizeHttpUrl(item.url) : null;
    if (!imageUrl || !isRasterImageUrl(imageUrl) || seen.has(imageUrl)) continue;
    const thumbnailUrl = (item.thumbnail ? sanitizeHttpUrl(item.thumbnail) : null) || imageUrl;
    const sourceUrl = (item.foreign_landing_url ? sanitizeHttpUrl(item.foreign_landing_url) : null) || imageUrl;
    seen.add(imageUrl);
    out.push({
      id: (item.id || `ov_${out.length}`).slice(0, 64),
      title: stripHtmlTags(item.title || query).slice(0, 120) || query,
      imageUrl,
      thumbnailUrl,
      sourceUrl,
      credit: stripHtmlTags(item.creator || item.source || 'Openverse').slice(0, 60),
      width: typeof item.width === 'number' && item.width > 0 ? item.width : undefined,
      height: typeof item.height === 'number' && item.height > 0 ? item.height : undefined,
    });
  }
  return out;
}

async function fetchWikimediaImages(
  query: string,
  maxResults: number,
  signal: AbortSignal
): Promise<WebImageResultItem[]> {
  const endpoint = new URL('https://commons.wikimedia.org/w/api.php');
  endpoint.searchParams.set('action', 'query');
  endpoint.searchParams.set('format', 'json');
  endpoint.searchParams.set('generator', 'search');
  endpoint.searchParams.set('gsrnamespace', '6');
  endpoint.searchParams.set('gsrlimit', String(Math.min(16, maxResults + 6)));
  endpoint.searchParams.set('gsrsearch', `${query} filetype:bitmap`);
  endpoint.searchParams.set('prop', 'imageinfo');
  endpoint.searchParams.set('iiprop', 'url|size|mime|extmetadata');
  endpoint.searchParams.set('iiurlwidth', '640');

  const res = await fetch(endpoint.toString(), {
    headers: { Accept: 'application/json', 'User-Agent': 'Z-Notes/1.0' },
    signal,
  });
  if (!res.ok) return [];
  const data = (await res.json()) as {
    query?: {
      pages?: Record<
        string,
        {
          pageid?: number;
          title?: string;
          imageinfo?: Array<{
            url?: string;
            thumburl?: string;
            descriptionurl?: string;
            mime?: string;
            width?: number;
            height?: number;
            extmetadata?: { Artist?: { value?: string } };
          }>;
        }
      >;
    };
  };
  const pages = Object.values(data.query?.pages ?? {});
  const out: WebImageResultItem[] = [];
  const seen = new Set<string>();
  for (const page of pages) {
    if (out.length >= maxResults) break;
    const info = page.imageinfo?.[0];
    if (!info?.mime || !info.mime.startsWith('image/') || info.mime.includes('svg')) continue;
    const imageUrl = info.url ? sanitizeHttpUrl(info.url) : null;
    if (!imageUrl || !isRasterImageUrl(imageUrl) || seen.has(imageUrl)) continue;
    const thumbnailUrl = (info.thumburl ? sanitizeHttpUrl(info.thumburl) : null) || imageUrl;
    const sourceUrl = (info.descriptionurl ? sanitizeHttpUrl(info.descriptionurl) : null) || imageUrl;
    const rawTitle = (page.title || query).replace(/^File:/i, '').replace(/\.[a-z0-9]+$/i, '').replace(/_/g, ' ');
    const artist = stripHtmlTags(info.extmetadata?.Artist?.value || 'Wikimedia Commons').slice(0, 60);
    seen.add(imageUrl);
    out.push({
      id: `wm_${page.pageid ?? out.length}`,
      title: stripHtmlTags(rawTitle).slice(0, 120) || query,
      imageUrl,
      thumbnailUrl,
      sourceUrl,
      credit: artist || 'Wikimedia Commons',
      width: typeof info.width === 'number' && info.width > 0 ? info.width : undefined,
      height: typeof info.height === 'number' && info.height > 0 ? info.height : undefined,
    });
  }
  return out;
}

async function handleImageSearch(req: Request, res: Response): Promise<void> {
  const ip = req.ip || req.socket.remoteAddress || 'local';
  if (!checkImageRateLimit(ip)) {
    res.status(429).json({ error: 'Too many image searches. Wait a moment and try again.', results: [] });
    return;
  }

  const rawQuery = typeof req.body?.query === 'string' ? req.body.query.trim() : '';
  if (!rawQuery || rawQuery.length > IMAGE_SEARCH_MAX_QUERY_LEN) {
    res.status(400).json({ error: 'Provide an image query between 1 and 200 characters.', results: [] });
    return;
  }

  const requestedMax = Number(req.body?.maxResults);
  const maxResults = Number.isFinite(requestedMax)
    ? Math.max(1, Math.min(12, Math.floor(requestedMax)))
    : 8;

  const controller = new AbortController();
  const timeoutId = setTimeout(() => controller.abort(), IMAGE_SEARCH_TIMEOUT_MS);

  try {
    let provider = 'openverse';
    let results: WebImageResultItem[] = [];
    try {
      results = await fetchOpenverseImages(rawQuery, maxResults, controller.signal);
    } catch (err) {
      if ((err as Error)?.name === 'AbortError') throw err;
      results = [];
    }
    if (results.length < 3) {
      const wm = await fetchWikimediaImages(rawQuery, maxResults - results.length, controller.signal).catch(
        () => []
      );
      if (results.length === 0 && wm.length > 0) provider = 'wikimedia';
      else if (wm.length > 0) provider = 'openverse+wikimedia';
      const seen = new Set(results.map((r) => r.imageUrl));
      for (const item of wm) {
        if (results.length >= maxResults) break;
        if (!seen.has(item.imageUrl)) {
          seen.add(item.imageUrl);
          results.push(item);
        }
      }
    }
    res.json({ query: rawQuery, provider, results });
  } catch (err) {
    const aborted = (err as Error)?.name === 'AbortError';
    res.status(aborted ? 504 : 502).json({
      error: aborted
        ? 'Image search timed out. Try a shorter query.'
        : 'Image search is temporarily unavailable.',
      results: [],
    });
  } finally {
    clearTimeout(timeoutId);
  }
}

async function fetchImageFollowingSafeRedirects(
  startUrl: string,
  signal: AbortSignal
): Promise<{ response: globalThis.Response; finalUrl: string }> {
  let currentUrl = startUrl;
  for (let hop = 0; hop <= 3; hop++) {
    const validated = await assertPublicHttpUrl(currentUrl);
    const response = await fetch(validated.toString(), {
      method: 'GET',
      redirect: 'manual',
      headers: {
        Accept: 'image/avif,image/webp,image/png,image/jpeg,image/gif,*/*;q=0.5',
        'User-Agent': 'Z-Notes/1.0',
      },
      signal,
    });
    if (response.status >= 300 && response.status < 400) {
      const location = response.headers.get('location');
      if (!location) throw new Error('Invalid image redirect.');
      currentUrl = new URL(location, validated.toString()).toString();
      continue;
    }
    return { response, finalUrl: validated.toString() };
  }
  throw new Error('Too many image redirects.');
}

async function handleImageProxy(req: Request, res: Response): Promise<void> {
  const ip = req.ip || req.socket.remoteAddress || 'local';
  if (!checkImageRateLimit(ip)) {
    res.status(429).json({ error: 'Too many image downloads. Wait a moment and try again.' });
    return;
  }

  const rawUrl = typeof req.body?.url === 'string' ? req.body.url.trim() : '';
  if (!rawUrl || rawUrl.length > 2000) {
    res.status(400).json({ error: 'Provide a valid image URL.' });
    return;
  }

  const controller = new AbortController();
  const timeoutId = setTimeout(() => controller.abort(), IMAGE_PROXY_TIMEOUT_MS);

  try {
    const { response } = await fetchImageFollowingSafeRedirects(rawUrl, controller.signal);
    if (!response.ok) {
      res.status(502).json({ error: `Could not download image (HTTP ${response.status}).` });
      return;
    }

    const contentType = (response.headers.get('content-type') || '').split(';')[0].trim().toLowerCase();
    if (!contentType.startsWith('image/') || contentType.includes('svg')) {
      res.status(415).json({ error: 'Selected URL is not a supported raster image.' });
      return;
    }

    const contentLength = Number(response.headers.get('content-length') || 0);
    if (contentLength > IMAGE_PROXY_MAX_BYTES) {
      res.status(413).json({ error: 'Image is larger than the 5 MB limit.' });
      return;
    }

    const reader = response.body?.getReader();
    if (!reader) {
      res.status(502).json({ error: 'Empty image response.' });
      return;
    }

    const chunks: Uint8Array[] = [];
    let totalBytes = 0;
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      if (!value) continue;
      totalBytes += value.byteLength;
      if (totalBytes > IMAGE_PROXY_MAX_BYTES) {
        await reader.cancel().catch(() => {});
        res.status(413).json({ error: 'Image is larger than the 5 MB limit.' });
        return;
      }
      chunks.push(value);
    }

    const buffer = Buffer.concat(chunks);
    res.setHeader('Content-Type', contentType);
    res.setHeader('Content-Length', String(buffer.byteLength));
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Cache-Control', 'no-store');
    res.status(200).send(buffer);
  } catch (err) {
    const aborted = (err as Error)?.name === 'AbortError';
    const message = aborted
      ? 'Image download timed out.'
      : (err as Error)?.message || 'Failed to download image.';
    const isBlocked = /disallowed|private|reserved|unsupported|only http|embedded credentials|invalid image url/i.test(
      message
    );
    res.status(aborted ? 504 : isBlocked ? 400 : 502).json({ error: message });
  } finally {
    clearTimeout(timeoutId);
  }
}

async function startServer(): Promise<void> {
  const app = express();
  app.disable('x-powered-by');
  app.post('/api/web-search', express.json({ limit: '16kb' }), (req: Request, res: Response) => {
    void handleWebSearch(req, res);
  });
  app.post('/api/image-search', express.json({ limit: '16kb' }), (req: Request, res: Response) => {
    void handleImageSearch(req, res);
  });
  app.post('/api/image-proxy', express.json({ limit: '16kb' }), (req: Request, res: Response) => {
    void handleImageProxy(req, res);
  });
  app.use('/api', (_req: Request, res: Response) => {
    res.status(404).json({ error: 'API endpoint not found.' });
  });

  if (IS_PROD) serveProduction(app);
  else await serveDevelopment(app);

  app.listen(PORT, '0.0.0.0', () => {
    console.log(`Z-Notes server running on http://localhost:${PORT}`);
  });
}

startServer().catch((err) => {
  console.error('Failed to start server:', err);
  process.exit(1);
});
