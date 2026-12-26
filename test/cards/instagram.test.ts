import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test, { after, before } from 'node:test';

import { buildCards } from '../../src/cards/index.ts';
import { fakeFetch, fixture, fixtureText, imageResponse } from '../../test-support/harness.ts';

// No test in this file may reach the real yt-dlp. The stand-in fails, as
// yt-dlp did with HTTP 429 from the bot host on 2026-12-20, unless
// `withYtDlp` gives it an answer.
let stub: string;
before(async () => {
  stub = await mkdtemp(join(tmpdir(), 'cleanlink-test-'));
  await writeFile(join(stub, 'yt-dlp'), `#!/bin/sh\necho "$@" >> '${stub}/calls'\ncat '${stub}/answer.json' 2>/dev/null\n`, { mode: 0o755 });
  process.env.PATH = `${stub}:${process.env.PATH}`;
});
after(async () => {
  await rm(stub, { recursive: true, force: true });
});

/** Run `body` with yt-dlp answering `info` (null: it fails); returns the calls it got. */
async function withYtDlp(info: unknown, body: () => Promise<void>): Promise<string[]> {
  await rm(join(stub, 'calls'), { force: true });
  if (info) await writeFile(join(stub, 'answer.json'), JSON.stringify(info));
  try {
    await body();
  } finally {
    await rm(join(stub, 'answer.json'), { force: true });
  }
  const calls = await readFile(join(stub, 'calls'), 'utf8').catch(() => '');
  return calls.split('\n').filter(Boolean);
}

const REEL_HTML = fixtureText('instagram-reel.html');
const CAROUSEL_PAGE = fixtureText('instagram-carousel-page.html');
const EMBED_CAROUSEL = fixtureText('instagram-embed-carousel.html');
const EMBED_VIDEO = fixtureText('instagram-embed-video.html');
const OEMBED = fixture('instagram-oembed.json');
const SINGLE_PAGE = fixtureText('instagram-single.html');
// yt-dlp's answer for a three-slide post, cut down to the fields the card reads.
const SLIDES = fixture('instagram-yt-dlp-carousel.json');
const SLIDE_URLS: string[] = SLIDES.entries.map((entry: { thumbnail: string }) => entry.thumbnail);

// The reel's frame, as each page reports it.
const EMBED_FRAME = /"display_url":"([^"]+)"/.exec(EMBED_VIDEO.replace(/\\/g, ''))![1];
const OG_IMAGE = /property="og:image" content="([^"]+)"/.exec(REEL_HTML)![1].replace(/&amp;/g, '&');
const URL = 'https://www.instagram.com/reel/DcuMLVagTPh/';
const VIDEO_URL = /"video_url":"([^"]+)"/.exec(EMBED_VIDEO.replace(/\\/g, ''))![1];
const MP4_BYTES = Buffer.from([0, 0, 0, 0x20, 0x66, 0x74, 0x79, 0x70]);
const mp4 = (length = MP4_BYTES.length) =>
  new Response(MP4_BYTES, {
    status: 200,
    headers: { 'content-type': 'video/mp4', 'content-length': String(length) },
  });

test('an Instagram photo post is carded from its OpenGraph tags', async () => {
  const { impl, calls } = fakeFetch([['https://www.instagram.com/', REEL_HTML]]);
  const [card] = await buildCards('https://www.instagram.com/p/AbCdEf12345/', { fetchImpl: impl });

  assert.ok(card);
  assert.equal(calls[0].headers['user-agent'], 'Mozilla/5.0');

  const embed = card.embeds[0];
  assert.equal(embed.author!.name, 'Dr. Abdul El-Sayed (@abdulelsayed)');
  assert.equal(embed.author!.url, 'https://www.instagram.com/abdulelsayed/');
  assert.equal(embed.url, 'https://www.instagram.com/abdulelsayed/reel/DcuMLVagTPh/');
  assert.ok(embed.description!.startsWith('Heard there’s a reunion happening tonight?'));
  assert.ok(embed.image!.url.startsWith('https://scontent.cdninstagram.com/'));
  assert.equal(embed.footer!.text, 'Instagram');

  assert.ok(embed.description!.endsWith('❤️ 1M · 💬 11K'));
  assert.equal(embed.fields, undefined, 'no field per number');
  assert.equal(card.followUp, undefined);
});

test('a carousel yields one embed per image, from Instagram\'s own payload', async () => {
  const { impl, calls } = fakeFetch([
    ['https://www.instagram.com/p/DfUUHeAmjwC/embed/captioned/', EMBED_CAROUSEL],
    ['https://www.instagram.com/', CAROUSEL_PAGE],
  ]);
  const [card] = await buildCards('https://www.instagram.com/p/DfUUHeAmjwC/', { fetchImpl: impl });

  assert.ok(card);
  assert.equal(card.embeds.length, 4);
  assert.ok(
    card.embeds.every((embed) => embed.image!.url.startsWith('https://instagram.')),
    'every image is a signed Instagram CDN URL, not a third-party proxy',
  );
  assert.equal(new Set(card.embeds.map((embed) => embed.image!.url)).size, 4, 'four distinct images');
  assert.deepEqual(
    card.embeds.map((embed) => embed.footer!.text),
    ['Instagram · 1/4', 'Instagram · 2/4', 'Instagram · 3/4', 'Instagram · 4/4'],
  );
  assert.ok(calls.some((call) => call.url.includes('/embed/captioned/')));
  assert.ok(!calls.some((call) => call.url.includes('vxinstagram')), 'no third party is asked');

  assert.equal(card.embeds[0].author!.name, 'Event Organizer Padang (@kaluma.organizer)');
  assert.equal(card.embeds[0].author!.url, 'https://www.instagram.com/kaluma.organizer/');
  assert.ok(card.embeds[0].description!.endsWith('❤️ 12 · 💬 0'));
  assert.equal(card.embeds[1].author, undefined, 'the rest are images only');
});

test('a single-image post falls back to the page image and has no page counter', async () => {
  const { impl } = fakeFetch([['https://www.instagram.com/', REEL_HTML]]);
  const [card] = await buildCards('https://www.instagram.com/p/AbCdEf12345/', { fetchImpl: impl });

  assert.equal(card.embeds.length, 1);
  assert.equal(card.embeds[0].footer!.text, 'Instagram');
  assert.ok(card.embeds[0].image!.url.startsWith('https://scontent.cdninstagram.com/'));
});

test('oEmbed supplies the full caption, the handle and an uncropped thumbnail', async () => {
  const { impl } = fakeFetch([
    ['https://www.instagram.com/api/v1/oembed/', OEMBED],
    ['https://www.instagram.com/', SINGLE_PAGE],
  ]);
  const [card] = await buildCards('https://www.instagram.com/p/DeeC3rrBqAK/', { fetchImpl: impl });

  assert.ok(card);
  const embed = card.embeds[0];
  // The handle comes from oEmbed, so no path guessing is needed.
  assert.match(embed.author!.name, /\(@chinese\\_mandarin\\_zest\)$/, 'the handle is escaped for markdown');
  assert.match(embed.author!.name, /^Mandarin Zest/, 'the display name comes from the page');
  assert.equal(embed.author!.url, 'https://www.instagram.com/chinese_mandarin_zest/');
  // The OpenGraph caption is clipped; oEmbed's is not.
  assert.ok(embed.description!.startsWith('✡️ How do you talk about Judaism in Chinese?'));
  // The thumbnail keeps its aspect ratio instead of a square crop.
  assert.equal(embed.image!.url, OEMBED.thumbnail_url);
  assert.ok(!embed.image!.url.includes('s640x640'), 'not the square crop');
});

test('a reel whose video cannot be fetched keeps the clean frame', async () => {
  const { impl } = fakeFetch([
    ['https://www.instagram.com/p/DcuMLVagTPh/embed/captioned/', EMBED_VIDEO],
    ['https://www.instagram.com/', REEL_HTML],
  ]);
  const [card] = await buildCards(URL, { fetchImpl: impl });

  assert.ok(card);
  assert.equal(card.embeds.length, 1);
  assert.equal(card.embeds[0].author!.name, 'Dr. Abdul El-Sayed (@abdulelsayed)');
  assert.ok(card.embeds[0].description!.startsWith('Heard there’s a reunion'));

  // The frame comes from the embed payload, not `og:image` — Instagram bakes a
  // play button into the OpenGraph thumbnail.
  assert.equal(card.embeds[0].image!.url, EMBED_FRAME);
  assert.notEqual(card.embeds[0].image!.url, OG_IMAGE);
  assert.equal(card.followUp, undefined, 'a dead video URL is not offered');
  assert.deepEqual(card.files, []);
});

test('a reel that fits the budget carries its video, not the frame', async () => {
  const { impl } = fakeFetch([
    ['https://www.instagram.com/p/DcuMLVagTPh/embed/captioned/', EMBED_VIDEO],
    ['https://www.instagram.com/', REEL_HTML],
    [VIDEO_URL, mp4()],
  ]);
  const [card] = await buildCards(URL, { fetchImpl: impl });

  assert.equal(card.files.length, 1);
  assert.equal(card.files[0].name, 'video.mp4');
  assert.equal(card.embeds[0].image, undefined, 'the player replaces the frame');
  assert.equal(card.followUp, undefined);
});

test('a reel over the budget follows up with its video URL', async () => {
  const { impl } = fakeFetch([
    ['https://www.instagram.com/p/DcuMLVagTPh/embed/captioned/', EMBED_VIDEO],
    ['https://www.instagram.com/', REEL_HTML],
    // Over the upload budget, inside the unfurl ceiling: a 15 MiB file would
    // already be one Discord does not play.
    [VIDEO_URL, mp4(14 * 1024 * 1024)],
  ]);
  const [card] = await buildCards(URL, { fetchImpl: impl });

  assert.deepEqual(card.files, []);
  assert.equal(card.followUp, VIDEO_URL);
  assert.equal(card.embeds[0].image, undefined);
  assert.ok(card.embeds[0].description, 'the card keeps the caption');
});

test('a login wall with no mirror answering gets no card', async () => {
  const { impl } = fakeFetch([['https://www.instagram.com/', '<html><head></head></html>']]);
  const cards = await buildCards('https://www.instagram.com/p/AbCdEf12345/', { fetchImpl: impl });
  assert.deepEqual(cards, []);
});

const LOGIN_WALL = '<html><head><title>Login • Instagram</title></head></html>';
const PREVIEW = 'https://www.oginstagram.com/offload/DeKG8FGDKX3/1?thumbnail=1&sig=x';
const mirrorPage = (title: string, description: string, image = PREVIEW, video = '') =>
  `<html><head><meta property="og:title" content="${title}"><meta property="og:description" content="${description}"><meta property="og:image" content="${image}">${video && `<meta property="og:video" content="${video.replace(/&/g, '&amp;')}">`}</head></html>`;
const video = () => new Response('', { status: 200, headers: { 'content-type': 'video/mp4' } });
const MIRROR_VIDEO = 'https://www.oginstagram.com/offload/DcuMLVagTPh/1?v=2&exp=1800360000&sig=x';

test('behind a login wall, oginstagram gives the text and yt-dlp the slides', async () => {
  const { impl } = fakeFetch([
    ['https://www.instagram.com/', LOGIN_WALL],
    ['https://www.oginstagram.com/p/DeKG8FGDKX3/', mirrorPage('Nil Mısırlıoğlu (@nilsworks)', '🖼️ 3 ❤️ 3,578 💬 47 Best villainess manhwa ever')],
  ]);
  await withYtDlp(SLIDES, async () => {
    const [card] = await buildCards('https://www.instagram.com/p/DeKG8FGDKX3/', { fetchImpl: impl });

    assert.equal(card!.embeds[0]!.author!.name, 'Nil Mısırlıoğlu (@nilsworks)');
    assert.equal(card!.embeds[0]!.description, 'Best villainess manhwa ever\n\n❤️ 3,578 · 💬 47');
    assert.deepEqual(card!.embeds.map((embed) => embed.image?.url), SLIDE_URLS);
    assert.ok(card!.embeds.every((embed) => embed.url === 'https://www.instagram.com/p/DeKG8FGDKX3/'), 'one gallery, linked to Instagram');
  });
});

test('a page that does not answer falls back to the mirrors', async () => {
  const { impl } = fakeFetch([
    ['https://www.oginstagram.com/p/DeKG8FGDKX3/', mirrorPage('Nil Mısırlıoğlu (@nilsworks)', '🖼️ 3 ❤️ 3,578 💬 47 Best villainess manhwa ever')],
  ]);
  // instagram.com refuses the connection, rather than answering with a login
  // wall. The mirrors exist for exactly this case.
  const failing = (async (url: string, init: RequestInit = {}) => {
    if (String(url).startsWith('https://www.instagram.com/')) throw new Error('fetch failed');
    return impl(url as unknown as string, init);
  }) as typeof fetch;

  const [card] = await buildCards('https://www.instagram.com/p/DeKG8FGDKX3/', { fetchImpl: failing });
  assert.equal(card!.embeds[0]!.author!.name, 'Nil Mısırlıoğlu (@nilsworks)');
  assert.equal(card!.embeds[0]!.image!.url, PREVIEW);
});

// Seen on 2026-12-26: the post page answers, but the embed page, the only
// first-party page that lists the slides, redirects to the login page.
const walledEmbed = (description: string) =>
  fakeFetch([
    ['https://www.instagram.com/p/AbCdEf12345/embed/captioned/', LOGIN_WALL],
    ['https://www.instagram.com/', REEL_HTML],
    ['https://www.oginstagram.com/p/AbCdEf12345/', mirrorPage('x (@x)', description)],
  ]);
const footers = (card: { embeds: { footer?: { text: string } }[] }) => card.embeds.map((embed) => embed.footer?.text);

test('a carousel whose embed page is walled off shows every slide', async () => {
  const { impl } = walledEmbed('🖼️ 3  ❤️ 1,076  💬 37 x');
  const calls = await withYtDlp(SLIDES, async () => {
    const [card] = await buildCards('https://www.instagram.com/p/AbCdEf12345/', { fetchImpl: impl });

    assert.deepEqual(card!.embeds.map((embed) => embed.image?.url), SLIDE_URLS);
    assert.deepEqual(footers(card!), ['Instagram · 1/3', 'Instagram · 2/3', 'Instagram · 3/3']);
    assert.equal(card!.embeds[0]!.author!.name, 'Dr. Abdul El-Sayed (@abdulelsayed)', 'the text still comes from Instagram');
  });
  // Without this flag yt-dlp exits 1 on a post that holds only pictures.
  assert.equal(calls.length, 1);
  assert.match(calls[0]!, /--ignore-no-formats-error/);
});

test('a carousel with hidden likes shows every slide', async () => {
  const { impl } = walledEmbed('🖼️ 3  💬 37 x');
  await withYtDlp(SLIDES, async () => {
    const [card] = await buildCards('https://www.instagram.com/p/AbCdEf12345/', { fetchImpl: impl });
    assert.equal(card!.embeds.length, 3);
  });
});

test('a carousel whose slides cannot be listed keeps one image and says how many there are', async () => {
  const { impl } = walledEmbed('🖼️ 3  ❤️ 1,076  💬 37 x');
  await withYtDlp(null, async () => {
    const [card] = await buildCards('https://www.instagram.com/p/AbCdEf12345/', { fetchImpl: impl });
    assert.deepEqual(card!.embeds.map((embed) => embed.image?.url), [OG_IMAGE]);
    assert.deepEqual(footers(card!), ['Instagram · 1/3']);
  });
});

test('a carousel past the embed limit shows ten slides and the real count', async () => {
  const { impl } = walledEmbed('🖼️ 12  ❤️ 1,076  💬 37 x');
  const entries = Array.from({ length: 12 }, (_, index) => ({ thumbnail: `https://scontent.cdninstagram.com/${index}.jpg` }));
  await withYtDlp({ entries }, async () => {
    const [card] = await buildCards('https://www.instagram.com/p/AbCdEf12345/', { fetchImpl: impl });
    assert.equal(card!.embeds.length, 10);
    assert.equal(footers(card!).at(-1), 'Instagram · 10/12');
  });
});

test('a single photo whose embed page is walled off does not wait for yt-dlp', async () => {
  const { impl } = walledEmbed('❤️ 485  💬 12 x');
  const calls = await withYtDlp(SLIDES, async () => {
    const [card] = await buildCards('https://www.instagram.com/p/AbCdEf12345/', { fetchImpl: impl });
    assert.deepEqual(card!.embeds.map((embed) => embed.image?.url), [OG_IMAGE]);
    assert.deepEqual(footers(card!), ['Instagram']);
  });
  assert.deepEqual(calls, []);
});

test('the slides do not depend on oginstagram answering', async () => {
  const { impl } = fakeFetch([
    ['https://www.instagram.com/p/AbCdEf12345/embed/captioned/', LOGIN_WALL],
    ['https://www.instagram.com/', REEL_HTML],
  ]);
  await withYtDlp(SLIDES, async () => {
    const [card] = await buildCards('https://www.instagram.com/p/AbCdEf12345/', { fetchImpl: impl });
    assert.equal(card!.embeds.length, 3);
  });
});

test('a reel behind a login wall shows oginstagram\'s still', async () => {
  const { impl } = fakeFetch([
    ['https://www.instagram.com/', LOGIN_WALL],
    ['https://www.oginstagram.com/', mirrorPage('Zerven (@zervennn)', '❤️ 1,670 💬 14 Mie ayam date')],
    ['https://vxinstagram.com/offload/', video()],
  ]);
  const [card] = await buildCards('https://www.instagram.com/reel/DfNefQ7kv-r/', { fetchImpl: impl });

  assert.equal(card!.embeds.length, 1);
  assert.equal(card!.embeds[0]!.description, 'Mie ayam date\n\n❤️ 1,670 · 💬 14');
  assert.equal(card!.embeds[0]!.image!.url, PREVIEW);
});

test('a reel behind a login wall plays oginstagram\'s video, not its still', async () => {
  const { impl } = fakeFetch([
    ['https://www.instagram.com/', LOGIN_WALL],
    [MIRROR_VIDEO, mp4()],
    ['https://www.oginstagram.com/', mirrorPage('Zerven (@zervennn)', '❤️ 1,670 💬 14 Mie ayam date', PREVIEW, MIRROR_VIDEO)],
  ]);
  const [card] = await buildCards('https://www.instagram.com/reel/DcuMLVagTPh/', { fetchImpl: impl });

  assert.equal(card!.files.length, 1);
  assert.equal(card!.files[0]!.name, 'video.mp4');
  assert.equal(card!.embeds.length, 1);
  assert.equal(card!.embeds[0]!.image, undefined, 'the player replaces the still');
  assert.equal(card!.embeds[0]!.description, 'Mie ayam date\n\n❤️ 1,670 · 💬 14');
});

test('a reel whose embed page is walled off plays oginstagram\'s video', async () => {
  // Seen from the bot host on 2026-12-20: the post page answers, the embed
  // page redirects to the login page, and yt-dlp gets 429.
  const { impl, calls } = fakeFetch([
    ['https://www.instagram.com/p/DcuMLVagTPh/embed/captioned/', LOGIN_WALL],
    ['https://www.instagram.com/', REEL_HTML],
    [MIRROR_VIDEO, mp4()],
    ['https://www.oginstagram.com/p/DcuMLVagTPh/', mirrorPage('Dr. Abdul El-Sayed (@abdulelsayed)', '❤️ 1 💬 1 x', PREVIEW, MIRROR_VIDEO)],
  ]);
  const [card] = await buildCards(URL, { fetchImpl: impl });

  assert.equal(card!.files.length, 1);
  assert.equal(card!.embeds[0]!.image, undefined, 'the player replaces the frame');
  // The text still comes from Instagram itself.
  assert.equal(card!.embeds[0]!.author!.name, 'Dr. Abdul El-Sayed (@abdulelsayed)');
  assert.ok(card!.embeds[0]!.description!.startsWith('Heard there’s a reunion'));
  assert.ok(calls.some((call) => call.url === MIRROR_VIDEO));
});

test('a photo post whose embed page is walled off keeps its image when the mirror has no video', async () => {
  const { impl } = fakeFetch([
    ['https://www.instagram.com/p/AbCdEf12345/embed/captioned/', LOGIN_WALL],
    ['https://www.instagram.com/', REEL_HTML],
    ['https://www.oginstagram.com/p/AbCdEf12345/', mirrorPage('x (@x)', '❤️ 1 💬 1 x')],
  ]);
  const [card] = await buildCards('https://www.instagram.com/p/AbCdEf12345/', { fetchImpl: impl });

  assert.deepEqual(card!.files, []);
  assert.equal(card!.embeds[0]!.image!.url, OG_IMAGE);
});

test('a reel with no video_url that yt-dlp cannot resolve plays oginstagram\'s video', async () => {
  // Seen with licensed music: the payload marks the post as video, gives its
  // frame, and names no `video_url`.
  const { impl } = fakeFetch([
    ['https://www.instagram.com/p/DcuMLVagTPh/embed/captioned/', `<script>{"is_video":true,"display_url":"${EMBED_FRAME}"}</script>`],
    ['https://www.instagram.com/', REEL_HTML],
    [MIRROR_VIDEO, mp4()],
    ['https://www.oginstagram.com/p/DcuMLVagTPh/', mirrorPage('x (@x)', '❤️ 1 💬 1 x', PREVIEW, MIRROR_VIDEO)],
  ]);
  const [card] = await buildCards(URL, { fetchImpl: impl });

  assert.equal(card!.files.length, 1);
  assert.equal(card!.embeds[0]!.image, undefined, 'the player replaces the frame');
});

test('when oginstagram fails too, vxinstagram gives the text and one image', async () => {
  const { impl } = fakeFetch([
    ['https://www.instagram.com/', LOGIN_WALL],
    ['https://vxinstagram.com/p/DeKG8FGDKX3/', mirrorPage('Nil (@nilsworks)', 'Best villainess manhwa ever')],
    ['https://vxinstagram.com/offload/', imageResponse()],
  ]);
  const [card] = await buildCards('https://www.instagram.com/p/DeKG8FGDKX3/', { fetchImpl: impl });

  assert.equal(card!.embeds.length, 1);
  assert.equal(card!.embeds[0]!.author!.name, 'Nil (@nilsworks)');
  assert.equal(card!.embeds[0]!.description, 'Best villainess manhwa ever');
  assert.equal(card!.embeds[0]!.image!.url, 'https://vxinstagram.com/offload/DeKG8FGDKX3/0');
});

test('a working Instagram page never touches the mirrors', async () => {
  const { impl, calls } = fakeFetch([
    ['https://www.instagram.com/p/AbCdEf12345/embed/captioned/', EMBED_CAROUSEL],
    ['https://www.instagram.com/', REEL_HTML],
  ]);
  await buildCards('https://www.instagram.com/p/AbCdEf12345/', { fetchImpl: impl });
  assert.ok(calls.every((call) => call.url.startsWith('https://www.instagram.com/')));
});

test('Instagram card matches every permalink shape', async () => {
  for (const url of [
    'https://www.instagram.com/p/AbCdEf12345/',
    'https://www.instagram.com/reel/DcuMLVagTPh/',
    'https://www.instagram.com/tv/AbCdEf12345/',
  ]) {
    const { impl } = fakeFetch([['https://www.instagram.com/', REEL_HTML]]);
    const [card] = await buildCards(url, { fetchImpl: impl });
    assert.ok(card, url);
  }
});

test('a video that times out is dropped after one attempt, and the frame stays', async () => {
  let attempts = 0;
  const { impl } = fakeFetch([
    ['https://www.instagram.com/p/DcuMLVagTPh/embed/captioned/', EMBED_VIDEO],
    ['https://www.instagram.com/', REEL_HTML],
    [
      VIDEO_URL,
      () => {
        attempts += 1;
        throw new DOMException('The operation was aborted due to timeout', 'TimeoutError');
      },
    ],
  ]);
  const [card] = await buildCards(URL, { fetchImpl: impl });

  // A deadline that passed says the other side is slow: a second ask only
  // doubles the wait before the same reply goes out.
  assert.equal(attempts, 1);
  assert.deepEqual(card.files, []);
  assert.equal(card.embeds[0].image!.url, EMBED_FRAME);
});

test('a video whose connection failed is asked for once more', async () => {
  let attempts = 0;
  const { impl } = fakeFetch([
    ['https://www.instagram.com/p/DcuMLVagTPh/embed/captioned/', EMBED_VIDEO],
    ['https://www.instagram.com/', REEL_HTML],
    [
      VIDEO_URL,
      () => {
        attempts += 1;
        if (attempts === 1) throw new TypeError('fetch failed');
        return mp4();
      },
    ],
  ]);
  const [card] = await buildCards(URL, { fetchImpl: impl });

  assert.equal(attempts, 2);
  assert.equal(card.files.length, 1, 'the second attempt lands');
});
