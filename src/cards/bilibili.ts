// Bilibili: the web APIs answer an anonymous client. A video comes from the
// WBI-signed view API and its MP4 from playurl; a post (picture post, repost,
// video post) from the dynamic detail API. Discord's own preview of a
// bilibili.com link is the site name and nothing else.

import { createHash } from 'node:crypto';
import { note } from '../trace.ts';
import {
  attachMedia,
  authorBlock,
  BILIBILI_PINK,
  blockquote,
  clip,
  escapeMarkdown,
  getJson,
  numberedEmbeds,
  playback,
  statLine,
  toField,
} from './shared.ts';
import type { BuiltCard, CardEmbed, CardInput, CardOptions } from './shared.ts';

const API = 'https://api.bilibili.com';

// The view API answers 412 to an unsigned request. Its signing key is the two
// file names in the nav response's `wbi_img`, reordered by this table, which
// is published with the scheme and has not changed since 2023.
const WBI_MIXIN = [
  46, 47, 18, 2, 53, 8, 23, 32, 15, 50, 10, 31, 58, 3, 45, 35,
  27, 43, 5, 49, 33, 9, 42, 19, 29, 28, 14, 39, 12, 38, 41, 13,
  37, 48, 7, 16, 24, 55, 40, 61, 26, 17, 0, 1, 60, 51, 30, 4,
  22, 25, 54, 21, 56, 59, 6, 63, 57, 62, 11, 36, 20, 34, 44, 52,
];

// Best first. An anonymous client gets 720p (64) at most, and 360p (16) is
// the rendition that fits the upload cap for the most videos: 8.7 MB for a
// 2:37 video against 22.9 MB at 720p (measured 2026-12-12).
const QUALITIES = [64, 16];

type ApiResponse<T> = { code?: number; message?: string; data?: T | null };

type VideoPage = { cid?: number; page?: number; part?: string; duration?: number; first_frame?: string };

type VideoView = {
  bvid?: string;
  cid?: number;
  title?: string;
  desc?: string;
  pic?: string;
  duration?: number;
  pubdate?: number;
  owner?: { mid?: number; name?: string; face?: string } | null;
  stat?: { view?: number; reply?: number; favorite?: number; coin?: number; like?: number } | null;
  pages?: VideoPage[] | null;
};

type DynamicItem = {
  modules?: {
    module_author?: { name?: string; mid?: number; face?: string; pub_ts?: string | number } | null;
    module_dynamic?: {
      desc?: { text?: string } | null;
      major?: {
        opus?: {
          title?: string;
          summary?: { text?: string; has_more?: boolean } | null;
          pics?: { url?: string }[] | null;
        } | null;
        archive?: { bvid?: string; title?: string; cover?: string } | null;
      } | null;
    } | null;
    module_stat?: { comment?: { count?: number }; forward?: { count?: number }; like?: { count?: number } } | null;
  } | null;
  orig?: DynamicItem | null;
};

async function buildBilibiliCard({ match, href }: CardInput, options: CardOptions): Promise<BuiltCard | null> {
  const [, kind, id, part] = match;
  // From a datacenter address the APIs refuse a client with no device id:
  // view answers -412 ("request was banned"), signed or not, and the dynamic
  // API -352. With the buvid3 that finger/spi hands out, both answer
  // (measured on the VPS 2026-12-12). Only API requests carry it, not the
  // video download.
  const spi = await getJson<{ data?: { b_3?: string } }>(`${API}/x/frontend/finger/spi`, options);
  const buvid = spi?.data?.b_3;
  if (!buvid) {
    note('[card] bilibili spi named no device id');
    return null;
  }
  const api = { ...options, headers: { ...options.headers, cookie: `buvid3=${buvid}` } };
  return kind === 'video' ? videoCard(id!, Number(part), href, api, options) : postCard(id!, href, api, options);
}

async function videoCard(id: string, part: number, href: string, api: CardOptions, options: CardOptions): Promise<BuiltCard | null> {
  // The nav request answers -101 ("not logged in") and names the keys anyway.
  const nav = await getJson<ApiResponse<{ wbi_img?: { img_url?: string; sub_url?: string } }>>(`${API}/x/web-interface/nav`, api);
  const keys = nav?.data?.wbi_img;
  if (!keys?.img_url || !keys.sub_url) {
    note('[card] bilibili nav named no signing keys');
    return null;
  }
  const query: Record<string, string> = id.startsWith('av') ? { aid: id.slice(2) } : { bvid: id };
  const view = await getJson<ApiResponse<VideoView>>(`${API}/x/web-interface/wbi/view?${signWbi(query, keys.img_url, keys.sub_url)}`, api);
  const video = view?.data;
  if (view?.code !== 0 || !video?.bvid) {
    note(`[card] bilibili view answered ${view ? `${view.code} ${view.message ?? ''}` : 'with an HTTP error'} for ${id}`);
    return null;
  }

  const pages = video.pages ?? [];
  const page = pages.find((item) => item.page === part) ?? pages[0];
  const cid = page?.cid ?? video.cid;
  const urls = cid ? await Promise.all(QUALITIES.map((qn) => mp4Url(video.bvid!, cid, qn, api))) : [];
  // A video with no 720p answers both requests with the same 360p file.
  const played = await attachMedia([...new Set(urls.filter((url): url is string => Boolean(url)))], options);

  const owner = video.owner ?? {};
  const stat = video.stat ?? {};
  const multipart = pages.length > 1 && page;
  const about = video.desc?.trim();
  const parts = [
    multipart ? `P${page.page}/${pages.length} · ${escapeMarkdown(page.part)}` : null,
    // `-` is what Bilibili shows for a video with no description.
    about && about !== '-' ? toField(about, 500) : null,
    statLine([
      ['▶', stat.view],
      ['👍', stat.like],
      ['🪙', stat.coin],
      ['⭐', stat.favorite],
      ['💬', stat.reply],
    ]),
  ].filter(Boolean);

  const embed: CardEmbed = {
    url: href,
    color: BILIBILI_PINK,
    author: authorBlock(owner.name, 'Bilibili', {
      url: owner.mid ? `https://space.bilibili.com/${owner.mid}` : null,
      iconUrl: https(owner.face),
    }),
    title: toField(video.title || 'Bilibili', 256),
    footer: { text: ['Bilibili', length(page?.duration ?? video.duration)].filter(Boolean).join(' · ') },
  };
  if (parts.length > 0) embed.description = clip(parts.join('\n\n'), 4096);
  if (video.pubdate) embed.timestamp = new Date(video.pubdate * 1000).toISOString();
  // The cover belongs to the whole upload; a part's first frame shows that
  // part. The player shows its own frame when the video is attached.
  const cover = https(multipart ? page.first_frame ?? video.pic : video.pic);
  if (cover && played.kind === 'none') embed.image = { url: cover };

  return { embeds: [embed], ...playback(played) };
}

/**
 * The video's MP4 at one quality, or null. `platform=html5` asks for a single
 * file whose CDN answers without a Bilibili `Referer`, so Discord can also
 * play it from a follow-up link (measured 2026-12-12: 206 with no Referer).
 */
async function mp4Url(bvid: string, cid: number, qn: number, options: CardOptions): Promise<string | null> {
  const url = `${API}/x/player/playurl?bvid=${bvid}&cid=${cid}&qn=${qn}&fnval=1&platform=html5&high_quality=1`;
  const play = await getJson<ApiResponse<{ durl?: { url?: string }[] }>>(url, options).catch(() => null);
  const file = play?.data?.durl?.[0]?.url;
  if (play?.code !== 0 || !file) {
    note(`[card] bilibili playurl answered ${play?.code} ${play?.message ?? ''} for ${bvid} at quality ${qn}`);
    return null;
  }
  return file;
}

async function postCard(id: string, href: string, api: CardOptions, options: CardOptions): Promise<BuiltCard | null> {
  // Without `itemOpusStyle`, a picture post comes back with no title or text.
  const detail = await getJson<ApiResponse<{ item?: DynamicItem }>>(`${API}/x/polymer/web-dynamic/v1/detail?id=${id}&features=itemOpusStyle`, api);
  const item = detail?.data?.item;
  const modules = item?.modules;
  if (detail?.code !== 0 || !modules) {
    note(`[card] bilibili dynamic answered ${detail ? `${detail.code} ${detail.message ?? ''}` : 'with an HTTP error'} for ${id}`);
    return null;
  }
  // A video post is its video, so it gets the card the video link would.
  const bvid = modules.module_dynamic?.major?.archive?.bvid;
  if (bvid) return videoCard(bvid, 1, `https://www.bilibili.com/video/${bvid}`, api, options);

  const author = modules.module_author ?? {};
  const stat = modules.module_stat ?? {};
  const opus = modules.module_dynamic?.major?.opus;
  const parts: string[] = [];
  const own = postText(item);
  if (own) parts.push(escapeMarkdown(own));

  let images = (opus?.pics ?? []).map((pic) => pic.url);
  const orig = item.orig?.modules;
  if (orig) {
    const origMajor = orig.module_dynamic?.major;
    const text = [origMajor?.opus?.title || origMajor?.archive?.title, postText(item.orig!)].filter(Boolean).join('\n');
    const origImages = origMajor?.opus?.pics?.map((pic) => pic.url) ?? [origMajor?.archive?.cover];
    // A repost has no pictures of its own: it shows the reposted post's.
    if (images.length === 0) images = origImages;
    // A deleted original leaves nothing to quote.
    if (text) {
      const who = escapeMarkdown(orig.module_author?.name || 'a post');
      parts.push(`> **Reposting ${who}**\n${blockquote(escapeMarkdown(text).split('\n'))}`);
    }
  }
  const stats = statLine([
    ['👍', stat.like?.count],
    ['💬', stat.comment?.count],
    ['🔁', stat.forward?.count],
  ]);
  if (stats) parts.push(stats);

  const pictures = images.map(picture).filter((url): url is string => Boolean(url));
  const embed: CardEmbed = {
    url: href,
    color: BILIBILI_PINK,
    author: authorBlock(author.name, 'Bilibili', {
      url: author.mid ? `https://space.bilibili.com/${author.mid}` : null,
      iconUrl: https(author.face),
    }),
    footer: { text: pictures.length > 1 ? `Bilibili · 1/${pictures.length}` : 'Bilibili' },
  };
  if (opus?.title) embed.title = toField(opus.title, 256);
  if (parts.length > 0) embed.description = clip(parts.join('\n\n'), 4096);
  if (author.pub_ts) embed.timestamp = new Date(Number(author.pub_ts) * 1000).toISOString();
  if (pictures[0]) embed.image = { url: pictures[0] };

  const more = numberedEmbeds(href, BILIBILI_PINK, pictures, (position, total) => `Bilibili · ${position}/${total}`);
  return { embeds: [embed, ...more], files: [] };
}

/** A post's own text: a repost's comment, or the caption of a picture post. */
function postText(item: DynamicItem): string {
  const dynamic = item.modules?.module_dynamic;
  const summary = dynamic?.major?.opus?.summary;
  const comment = dynamic?.desc?.text;
  const text = (comment || summary?.text || '')
    // `[图片]` stands for a picture inside an article's summary.
    .replaceAll('[图片]', '')
    // Some captions start with a zero-width space.
    .replace(/^[\s\u200b]+|[\s\u200b]+$/g, '');
  // The caption Bilibili writes for a picture post that has none.
  if (text === '分享图片') return '';
  return !comment && summary?.has_more ? `${text}…` : text;
}

/**
 * The query, signed: `wts` is the time, `w_rid` the MD5 of the sorted query
 * followed by the mixin key.
 */
function signWbi(params: Record<string, string>, imgUrl: string, subUrl: string): string {
  const raw = [imgUrl, subUrl].map((url) => url.slice(url.lastIndexOf('/') + 1).split('.')[0]).join('');
  const mixin = WBI_MIXIN.map((index) => raw[index]).join('').slice(0, 32);
  const entries = [...Object.entries(params), ['wts', String(Math.floor(Date.now() / 1000))]];
  const query = new URLSearchParams(entries.sort(([a], [b]) => (a! < b! ? -1 : 1))).toString();
  return `${query}&w_rid=${createHash('md5').update(query + mixin).digest('hex')}`;
}

/** Bilibili names its images over http, or protocol-relative. */
function https(url: string | null | undefined): string | null {
  return url ? url.replace(/^(?:http:)?\/\//, 'https://') : null;
}

/**
 * A picture at most 1080 px wide, as WebP. An original can be a 7.7 MB PNG;
 * its 1080 px WebP is 0.5 MB (measured 2026-12-12). A GIF stays a GIF.
 */
function picture(url: string | null | undefined): string | null {
  const full = https(url);
  if (!full) return null;
  return full.endsWith('.gif') ? full : `${full}@1080w.webp`;
}

/** 157 -> `2:37`, 3725 -> `1:02:05`. */
function length(seconds: number | null | undefined): string | null {
  if (!seconds) return null;
  const hours = Math.floor(seconds / 3600);
  const minutes = Math.floor((seconds % 3600) / 60);
  const rest = String(seconds % 60).padStart(2, '0');
  return hours > 0 ? `${hours}:${String(minutes).padStart(2, '0')}:${rest}` : `${minutes}:${rest}`;
}

export { buildBilibiliCard };
