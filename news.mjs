// NEWS - a real feed, or an honest empty state.
//
// There is no generated news. When no feed is configured the API returns zero
// headlines and a message saying so. When a feed IS configured, this module
// fetches it, parses RSS or Atom, and returns each item with its source title,
// publication time, retrieval time and original link.
//
// A stale feed is labelled stale. A failed fetch is labelled failed and returns no
// cached items as if they were current. "Breaking" is only ever a category the
// publisher itself applied; it is never inferred from a headline.

import { log } from './logging.mjs';
import { getSystemSecret, hasSystemSecret } from './vault.mjs';

const CACHE_MS = 2 * 60 * 1000;
const STALE_MS = 30 * 60 * 1000;
const MAX_ITEMS = 30;

let cache = { key: null, at: 0, value: null };

function feedUrl() {
  return String(process.env.ULTRON_NEWS_FEED_URL || '').trim();
}

function decodeEntities(text) {
  return String(text || '')
    .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;|&apos;/g, "'")
    .replace(/&nbsp;/g, ' ')
    .replace(/&amp;/g, '&');
}

function stripTags(text) {
  return decodeEntities(String(text || '').replace(/<[^>]*>/g, ' ')).replace(/\s+/g, ' ').trim();
}

function tag(block, name) {
  const match = new RegExp(`<${name}(?:\\s[^>]*)?>([\\s\\S]*?)</${name}>`, 'i').exec(block);
  return match ? match[1] : '';
}

function parseDate(value) {
  if (!value) return null;
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? null : date.toISOString();
}

function parseFeed(xml, retrievedAt) {
  const channelTitle = stripTags(tag(xml, 'title'));
  const sourceTitle = channelTitle || 'Configured feed';

  const blocks = [...String(xml).matchAll(/<item(?:\s[^>]*)?>([\s\S]*?)<\/item>/gi)].map((match) => match[1]);
  const entries = blocks.length
    ? blocks
    : [...String(xml).matchAll(/<entry(?:\s[^>]*)?>([\s\S]*?)<\/entry>/gi)].map((match) => match[1]);

  return entries.slice(0, MAX_ITEMS).map((block) => {
    const title = stripTags(tag(block, 'title'));
    let link = stripTags(tag(block, 'link'));
    if (!link) {
      const href = /<link[^>]*href="([^"]+)"/i.exec(block);
      link = href ? href[1] : '';
    }
    const published = parseDate(
      stripTags(tag(block, 'pubDate')) || stripTags(tag(block, 'published')) || stripTags(tag(block, 'updated'))
    );
    const categories = [...block.matchAll(/<category(?:\s[^>]*)?>([\s\S]*?)<\/category>/gi)]
      .map((match) => stripTags(match[1]).toLowerCase())
      .filter(Boolean);
    const description = stripTags(tag(block, 'description') || tag(block, 'summary')).slice(0, 500);
    if (!title || !/^https?:\/\//i.test(link)) return null;

    // A video is only recognised when the publisher itself supplies a media
    // enclosure. Nothing is scraped from the article page and nothing is invented.
    const mediaBlocks = [...block.matchAll(/<(media:content|enclosure|media:thumbnail)([^>]*)\/?>/gi)]
      .map((match) => ({ name: match[1].toLowerCase(), attrs: match[2] }));
    const attr = (raw, name) => {
      const match = new RegExp(`${name}="([^"]*)"`, 'i').exec(raw);
      return match ? decodeEntities(match[1]) : null;
    };
    let videoUrl = null;
    let videoType = null;
    let thumbnail = null;
    for (const media of mediaBlocks) {
      const url = attr(media.attrs, 'url');
      const type = attr(media.attrs, 'type') || '';
      const medium = attr(media.attrs, 'medium') || '';
      if (!url || !/^https?:\/\//i.test(url)) continue;
      if (media.name === 'media:thumbnail') { thumbnail = thumbnail || url; continue; }
      if (/^video\//i.test(type) || /video/i.test(medium) || /\.(mp4|webm|m3u8)(\?|$)/i.test(url)) {
        videoUrl = videoUrl || url;
        videoType = videoType || (type || null);
      }
    }

    return {
      title,
      link,
      source: sourceTitle,
      publishedAt: published,
      retrievedAt,
      summary: description || null,
      breaking: categories.some((category) => category === 'breaking' || category === 'breaking news'),
      categories,
      videoUrl,
      videoType,
      thumbnail,
    };
  }).filter(Boolean);
}

async function rssSnapshot(url, retrievedAt) {
  const response = await fetch(url, {
    headers: { accept: 'application/rss+xml, application/atom+xml, application/xml, text/xml;q=0.9, */*;q=0.5' },
    signal: AbortSignal.timeout(10_000),
  });
  if (!response.ok) throw new Error(`feed returned HTTP ${response.status}`);
  const xml = await response.text();
  const headlines = parseFeed(xml, retrievedAt);
  if (!headlines.length) throw new Error('the feed contained no readable items');

  const newest = headlines
    .map((item) => item.publishedAt)
    .filter(Boolean)
    .sort()
    .pop() || null;
  const ageMs = newest ? Date.now() - new Date(newest).getTime() : null;

  return {
    service: 'News',
    connected: true,
    state: ageMs !== null && ageMs > STALE_MS ? 'stale' : 'live',
    provider: url,
    headlines,
    breaking: headlines.filter((item) => item.breaking),
    retrievedAt,
    newestPublishedAt: newest,
    ageMinutes: ageMs === null ? null : Math.round(ageMs / 60000),
    message: ageMs !== null && ageMs > STALE_MS
      ? `The feed is connected but its newest item is ${Math.round(ageMs / 60000)} minutes old. Treat it as stale, not breaking.`
      : null,
    breakingMessage: headlines.some((item) => item.breaking)
      ? null
      : 'No item in the connected feed is marked as breaking news by its publisher.',
    note: 'Every headline carries its publisher, publication time and original link. Nothing is summarised as original reporting.',
  };
}

// ---------------------------------------------------------------- built-in NewsAPI source
//
// NewsAPI (newsapi.org) answers /v2/top-headlines with article title, source name,
// description, URL, publication time and image. Its free developer tier is 100
// requests a day and is for development only. NewsAPI does not mark an article as
// breaking, so ULTRON never marks one either: "breaking" stays a publisher category.
const NEWSAPI_SECRET_NAME = 'NEWSAPI_KEY';

function newsapiKey() {
  const fromEnv = String(process.env.NEWSAPI_KEY || '').trim();
  if (fromEnv) return fromEnv;
  try {
    const stored = getSystemSecret(NEWSAPI_SECRET_NAME, { reason: 'news_provider_key' });
    return stored ? String(stored).trim() || null : null;
  } catch (error) {
    log.warn('news.newsapi_secret_failed', { error: error.message });
    return null;
  }
}

function newsapiBase() {
  return String(process.env.ULTRON_NEWSAPI_URL || 'https://newsapi.org').replace(/\/+$/, '');
}

async function newsapiSnapshot(retrievedAt) {
  const key = newsapiKey();
  const response = await fetch(
    `${newsapiBase()}/v2/top-headlines?country=us&pageSize=20&apiKey=${encodeURIComponent(key)}`,
    { headers: { accept: 'application/json' }, signal: AbortSignal.timeout(10_000) }
  );
  if (!response.ok) throw new Error(`NewsAPI returned HTTP ${response.status}`);
  const body = await response.json();
  if (body?.status !== 'ok') throw new Error(body?.message || 'NewsAPI returned an error');
  const articles = Array.isArray(body?.articles) ? body.articles : [];
  const headlines = articles.map((article) => {
    const title = String(article?.title || '').trim();
    const link = String(article?.url || '').trim();
    if (!title || !/^https?:\/\//i.test(link)) return null;
    const thumbnail = typeof article?.urlToImage === 'string' && /^https?:\/\//i.test(article.urlToImage)
      ? article.urlToImage
      : null;
    return {
      title,
      link,
      source: String(article?.source?.name || 'NewsAPI').trim() || 'NewsAPI',
      publishedAt: parseDate(article?.publishedAt),
      retrievedAt,
      summary: String(article?.description || '').trim().slice(0, 500) || null,
      // NewsAPI does not mark breaking. Never infer it from a headline.
      breaking: false,
      categories: [],
      videoUrl: null,
      videoType: null,
      thumbnail,
    };
  }).filter(Boolean);
  if (!headlines.length) throw new Error('NewsAPI returned no readable articles');

  const newest = headlines.map((item) => item.publishedAt).filter(Boolean).sort().pop() || null;
  const ageMs = newest ? Date.now() - new Date(newest).getTime() : null;
  return {
    service: 'News',
    connected: true,
    state: ageMs !== null && ageMs > STALE_MS ? 'stale' : 'live',
    provider: 'NewsAPI',
    headlines,
    breaking: [],
    retrievedAt,
    newestPublishedAt: newest,
    ageMinutes: ageMs === null ? null : Math.round(ageMs / 60000),
    message: ageMs !== null && ageMs > STALE_MS
      ? `The feed is connected but its newest item is ${Math.round(ageMs / 60000)} minutes old. Treat it as stale, not breaking.`
      : null,
    breakingMessage: 'No item in the connected feed is marked as breaking news by its publisher.',
    note: 'Headlines carry the publisher name, publication time and original link. Nothing is reworded or generated.',
  };
}

export function providerStatus() {
  const envKey = String(process.env.NEWSAPI_KEY || '').trim();
  let stored = false;
  try { stored = hasSystemSecret(NEWSAPI_SECRET_NAME); } catch { /* vault not migrated yet */ }
  return {
    newsapi: Boolean(envKey || stored),
    newsapiSource: envKey ? 'environment variable NEWSAPI_KEY' : stored ? 'VAULT system secret NEWSAPI_KEY' : null,
    rssConfigured: Boolean(feedUrl()),
    videoConfigured: Boolean(videoFeedUrl()),
  };
}

export async function newsSnapshot({ force = false } = {}) {
  const url = feedUrl();
  const retrievedAt = new Date().toISOString();
  const key = newsapiKey();
  const cacheKey = url ? `rss:${url}` : key ? 'newsapi' : null;

  if (!url && !key) {
    return {
      service: 'News',
      connected: false,
      state: 'unavailable',
      provider: null,
      headlines: [],
      breaking: [],
      retrievedAt: null,
      message: 'No verified live news feed is currently connected. Headlines are not being generated or presented as live news.',
      breakingMessage: 'BREAKING NEWS UNAVAILABLE — No verified live news source is currently connected.',
      requiredConfiguration: 'Set ULTRON_NEWS_FEED_URL to an RSS or Atom feed you trust, or add a NewsAPI key on Status.',
      note: 'Nothing on this page is generated. With no feed, it stays empty.',
    };
  }

  if (!force && cache.value && cache.key === cacheKey && Date.now() - cache.at < CACHE_MS) return cache.value;

  try {
    const value = url
      ? await rssSnapshot(url, retrievedAt)
      : await newsapiSnapshot(retrievedAt);
    cache = { key: cacheKey, at: Date.now(), value };
    return value;
  } catch (error) {
    log.warn('news.fetch_failed', { error: error.message });
    const value = {
      service: 'News',
      connected: false,
      state: 'failed',
      provider: url || 'NewsAPI',
      headlines: [],
      breaking: [],
      retrievedAt,
      message: 'The configured news source could not be read, so no headlines are shown. Nothing is generated to fill the gap.',
      breakingMessage: 'BREAKING NEWS UNAVAILABLE — No verified live news source is currently connected.',
      error: error.message,
      requiredConfiguration: url
        ? 'Check ULTRON_NEWS_FEED_URL and that the feed is reachable from the server.'
        : 'Check the NewsAPI key on Status and that newsapi.org is reachable from the server.',
      note: 'A failed source is reported as failed. Old items are not passed off as current.',
    };
    cache = { key: cacheKey, at: Date.now(), value };
    return value;
  }
}

export function resetNewsCache() {
  cache = { key: null, at: 0, value: null };
  videoCache = { at: 0, value: null };
}

// ---------------------------------------------------------------- video news
//
// A dedicated video feed, because a headline feed's article links are not videos.
// Playback is only ever offered for a media enclosure the publisher supplied.
// A prerecorded item is labelled as a recording with its publication time; the
// word "live" is never applied to it.

let videoCache = { at: 0, value: null };

function videoFeedUrl() {
  return String(process.env.ULTRON_NEWS_VIDEO_FEED_URL || '').trim();
}

function youtubeId(url) {
  const match = /(?:youtube\.com\/(?:watch\?v=|embed\/|shorts\/)|youtu\.be\/)([A-Za-z0-9_-]{6,})/.exec(String(url || ''));
  return match ? match[1] : null;
}

export async function videoSnapshot({ force = false } = {}) {
  const url = videoFeedUrl();
  if (!url) {
    return {
      service: 'News video',
      available: false,
      state: 'unavailable',
      provider: null,
      items: [],
      retrievedAt: null,
      message: 'No verified news video feed is connected. There is no broadcast to play, and ULTRON will not present a recording as live.',
      requiredConfiguration: 'Set ULTRON_NEWS_VIDEO_FEED_URL to an RSS or Atom feed whose items carry a video enclosure (media:content, enclosure, or a YouTube link).',
      note: 'Nothing on this page is generated. Without a feed, Play stays unavailable.',
    };
  }
  if (!force && videoCache.value && Date.now() - videoCache.at < CACHE_MS) return videoCache.value;

  const retrievedAt = new Date().toISOString();
  try {
    const response = await fetch(url, {
      headers: { accept: 'application/rss+xml, application/atom+xml, application/xml, text/xml;q=0.9, */*;q=0.5' },
      signal: AbortSignal.timeout(10_000),
    });
    if (!response.ok) throw new Error(`feed returned HTTP ${response.status}`);
    const xml = await response.text();
    const parsed = parseFeed(xml, retrievedAt);
    const items = parsed
      .map((item) => {
        const youtube = youtubeId(item.link) || youtubeId(item.videoUrl);
        const playable = item.videoUrl || (youtube ? `https://www.youtube.com/watch?v=${youtube}` : null);
        if (!playable) return null;
        return {
          title: item.title,
          source: item.source,
          publishedAt: item.publishedAt,
          retrievedAt: item.retrievedAt,
          articleUrl: item.link,
          videoUrl: item.videoUrl || null,
          embedUrl: youtube ? `https://www.youtube.com/embed/${youtube}` : null,
          thumbnail: item.thumbnail,
          durationSeconds: null,
          // Publisher-supplied time is the only basis for any freshness claim.
          recording: true,
          liveClaim: false,
        };
      })
      .filter(Boolean)
      .sort((a, b) => String(b.publishedAt || '').localeCompare(String(a.publishedAt || '')));

    if (!items.length) throw new Error('the feed contained no items with a video enclosure');
    const newest = items[0].publishedAt;
    const ageMinutes = newest ? Math.round((Date.now() - new Date(newest).getTime()) / 60000) : null;
    const value = {
      service: 'News video',
      available: true,
      state: ageMinutes !== null && ageMinutes > 6 * 60 ? 'stale' : 'available',
      provider: url,
      items,
      latest: items[0],
      retrievedAt,
      newestPublishedAt: newest,
      ageMinutes,
      message: ageMinutes !== null && ageMinutes > 6 * 60
        ? `The newest video in the feed is ${Math.round(ageMinutes / 60)} hours old. It is a recording, not a live broadcast.`
        : 'Videos come from the configured feed. Each one is a published recording, not a live stream unless its publisher says otherwise.',
      liveFeeds: liveFeeds(),
      note: 'Playback uses the publisher’s own video. ULTRON does not host, mirror or generate news video.',
    };
    videoCache = { at: Date.now(), value };
    return value;
  } catch (error) {
    log.warn('news.video_fetch_failed', { error: error.message });
    const value = {
      service: 'News video',
      available: false,
      state: 'failed',
      provider: url,
      items: [],
      retrievedAt,
      message: 'The configured video feed could not be read, so there is nothing to play. Nothing is generated to fill the gap.',
      error: error.message,
      requiredConfiguration: 'Check ULTRON_NEWS_VIDEO_FEED_URL and that the feed is reachable from the server.',
      liveFeeds: liveFeeds(),
      note: 'A failed video feed is reported as failed, never as live.',
    };
    videoCache = { at: Date.now(), value };
    return value;
  }
}

// Only feeds that are actually configured appear here. A list of links to news
// sites ULTRON has not verified would be a claim, not a connection.
export function liveFeeds() {
  const feeds = [];
  const newsUrl = feedUrl();
  const newsKey = newsapiKey();
  if (!newsUrl && newsKey) {
    feeds.push({
      kind: 'headlines',
      name: 'NewsAPI headlines',
      url: newsapiBase(),
      state: cache.value?.state || 'configured',
      retrievedAt: cache.value?.retrievedAt || null,
    });
  }
  if (newsUrl) {
    feeds.push({
      kind: 'headlines',
      name: 'Headlines feed',
      url: newsUrl,
      state: cache.value?.state || 'configured',
      retrievedAt: cache.value?.retrievedAt || null,
    });
  }
  const videoUrl = videoFeedUrl();
  if (videoUrl) {
    feeds.push({
      kind: 'video',
      name: 'Video news feed',
      url: videoUrl,
      state: videoCache.value?.state || 'configured',
      retrievedAt: videoCache.value?.retrievedAt || null,
    });
  }
  return feeds;
}

export async function headlinesSnapshot({ force = false } = {}) {
  const snapshot = await newsSnapshot({ force });
  return {
    service: 'Headlines',
    connected: snapshot.connected,
    state: snapshot.state,
    provider: snapshot.provider,
    retrievedAt: snapshot.retrievedAt,
    message: snapshot.message,
    requiredConfiguration: snapshot.requiredConfiguration,
    error: snapshot.error || null,
    headlines: (snapshot.headlines || []).map((item) => ({
      headline: item.title,
      source: item.source,
      publishedAt: item.publishedAt,
      retrievedAt: item.retrievedAt,
      link: item.link,
      freshness: snapshot.state === 'stale' ? 'stale feed' : 'retrieved from the publisher feed',
      breaking: item.breaking,
    })),
    note: 'A headline is shown as the publisher wrote it, with its source and time. Nothing is reworded or generated.',
  };
}
