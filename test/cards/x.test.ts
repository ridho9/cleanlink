import assert from 'node:assert/strict';
import test from 'node:test';

import { buildCards } from '../../src/cards/index.ts';
import { BOT_UA, progressiveUrls } from '../../src/cards/shared.ts';
import { sendReply } from '../../src/reply.ts';
import type { ReplyTarget } from '../../src/reply.ts';
import { fakeFetch, fixture, imageResponse, jsonResponse } from '../../test-support/harness.ts';

const X_VIDEO = fixture('x-video.json');
const X_OPENCODE = fixture('x-opencode-video.json');
const X_TEXT = fixture('x-text.json');
const X_TWO_PHOTOS = fixture('x-two-photos.json');
const X_QUOTE_PHOTOS = fixture('x-quote-photos.json');
// vxtwitter's answers for two posts fxtwitter answered 404 for (2026-12-11).
const VX_GIFS = fixture('x-vx-gifs.json');
const VX_VIDEO_PHOTO = fixture('x-vx-video-photo.json');

const MP4_BYTES = Buffer.from([0x00, 0x00, 0x00, 0x20, 0x66, 0x74, 0x79, 0x70, 0x69, 0x73, 0x6f, 0x6d]);
const mp4Response = () =>
  new Response(MP4_BYTES, { status: 200, headers: { 'content-type': 'video/mp4' } });

test('X card carries text, author, still, stats and timestamp', async () => {
  const { impl } = fakeFetch([
    ['https://api.fxtwitter.com/', X_VIDEO],
    ['https://video.twimg.com/', mp4Response()],
  ]);
  const [card] = await buildCards('https://x.com/someone/status/2117280148445962692?s=20', {
    fetchImpl: impl,
    cleaned: [
      {
        from: 'https://x.com/someone/status/2117280148445962692?s=20',
        to: 'https://x.com/someone/status/2117280148445962692',
      },
    ],
  });

  assert.ok(card, 'expected a card');
  assert.equal(card.url, 'https://x.com/someone/status/2117280148445962692');
  assert.equal(card.embeds[0]!.url, 'https://x.com/0x0SojalSec/status/2117280148445962692');
  assert.match(card.embeds[0]!.author!.name, /^Md Ismail .*\(@0x0SojalSec\)$/);
  assert.equal(card.embeds[0]!.author!.icon_url, X_VIDEO.tweet.author.avatar_url);
  assert.ok(card.embeds[0]!.description!.startsWith('Stop chatting with AI.'));
  // The video is in the message, so its poster frame is not repeated as the
  // embed image: the player already shows that frame.
  assert.equal(card.embeds[0]!.image, undefined);
  assert.equal(card.embeds[0]!.footer!.text, 'Twitter');
  // The numbers sit on one line at the end of the text. Four inline fields
  // became four stacked rows on the phone client, which is what this replaces.
  assert.ok(
    card.embeds[0]!.description!.endsWith(
      `💬 ${X_VIDEO.tweet.replies.toLocaleString('en-US')} · ` +
      `🔁 ${X_VIDEO.tweet.retweets.toLocaleString('en-US')} · ` +
      `❤️ ${X_VIDEO.tweet.likes.toLocaleString('en-US')} · ` +
      `👁 ${X_VIDEO.tweet.views.toLocaleString('en-US')}`,
    ),
  );
  assert.equal(card.embeds[0]!.fields, undefined, 'no field per number');
  assert.equal(card.embeds[0]!.timestamp, new Date(X_VIDEO.tweet.created_timestamp * 1000).toISOString());
  // The video itself comes with the card, as an attachment: an embed cannot
  // hold one, and Discord plays an attached MP4.
  assert.equal(card.files.length, 1);
  assert.equal(card.files[0]!.name, 'video.mp4');
  assert.deepEqual(card.files[0]!.attachment, MP4_BYTES);
  assert.equal(card.embeds.length, 1);
});

test('a video over the budget becomes a follow-up, not a dead poster', async () => {
  const huge = new Response(MP4_BYTES, {
    status: 200,
    headers: { 'content-type': 'video/mp4', 'content-length': String(12 * 1024 * 1024) },
  });
  const { impl } = fakeFetch([
    ['https://api.fxtwitter.com/', X_VIDEO],
    ['https://video.twimg.com/', huge],
  ]);

  const [card] = await buildCards('https://x.com/someone/status/2117280148445962692', {
    fetchImpl: impl,
  });

  assert.ok(card);
  assert.deepEqual(card.files, []);
  // The follow-up message will play, so the poster frame would be a duplicate.
  assert.equal(card.embeds[0]!.image, undefined);
  assert.equal(card.followUp, X_VIDEO.tweet.media.all[0].url);
});

const OPENCODE_URL = 'https://x.com/opencode/status/2127112496519528559';
const [SD_URL, HD_URL, FULL_HD_URL, UHD_URL] = X_OPENCODE.tweet.media.all[0].formats.map(
  (format: { url: string }) => format.url,
) as [string, string, string, string];

async function opencodeReply(hdBytes: number | null = 11_280_303, fullHdBytes = 35_030_337) {
  const media = (bytes: number, body: BodyInit | null = null) => new Response(body, {
    headers: { 'content-length': String(bytes), 'content-type': 'video/mp4' },
  });
  const { impl } = fakeFetch([
    ['https://api.fxtwitter.com/opencode/status/2127112496519528559', X_OPENCODE],
    [UHD_URL, () => media(100_787_588)],
    [FULL_HD_URL, () => media(fullHdBytes)],
    [HD_URL, () => hdBytes === null ? new Response(null, { status: 404 }) : media(hdBytes, '720p')],
    [SD_URL, () => media(3_887_560, '360p')],
  ]);
  const replies: Parameters<ReplyTarget<void>['reply']>[0][] = [];
  const followUps: Parameters<ReplyTarget<void>['channel']['send']>[0][] = [];
  await sendReply({
    reply: async (payload) => { replies.push(payload); },
    channel: { send: async (payload) => { followUps.push(payload); } },
  }, { lines: [], cards: await buildCards(OPENCODE_URL, { fetchImpl: impl }) });
  assert.equal(replies.length, 1);
  return { reply: replies[0]!, followUps };
}

test('X replies with a 720p follow-up instead of a 360p attachment', async () => {
  const { reply, followUps } = await opencodeReply();
  assert.equal(reply.files, undefined);
  assert.deepEqual(followUps, [
    { content: `[▶ Play video](${HD_URL})`, allowedMentions: { parse: [] } },
  ]);
});

test('X replies with the 360p attachment when 720p is unavailable or too large to unfurl', async () => {
  for (const bytes of [null, 15_000_001]) {
    const { reply, followUps } = await opencodeReply(bytes);
    assert.deepEqual(reply.files, [{ attachment: Buffer.from('360p'), name: 'video.mp4' }]);
    assert.deepEqual(followUps, []);
  }
});

test('X attaches 720p if it fits, even when 1080p qualifies for a follow-up', async () => {
  const { reply, followUps } = await opencodeReply(9_500_000, 13_000_000);
  assert.deepEqual(reply.files, [{ attachment: Buffer.from('720p'), name: 'video.mp4' }]);
  assert.deepEqual(followUps, []);
});

test('X video picks the MP4 when the default rendition is an HLS playlist', async () => {
  const hls = structuredClone(X_VIDEO);
  hls.tweet.media.all[0].url = 'https://video.twimg.com/amplify_video/1/pl/abc.m3u8';
  const { impl } = fakeFetch([
    ['https://api.fxtwitter.com/', hls],
    ['https://video.twimg.com/', mp4Response()],
  ]);

  const [card] = await buildCards('https://x.com/someone/status/2117280148445962692', {
    fetchImpl: impl,
  });

  assert.equal(card!.files.length, 1);
});

test('X card for a text-only tweet has no image', async () => {
  const { impl } = fakeFetch([['https://api.fxtwitter.com/', X_TEXT]]);
  const [card] = await buildCards('https://twitter.com/jack/status/20', { fetchImpl: impl });

  assert.ok(card);
  assert.equal(card.embeds[0]!.image, undefined);
  // `views` is null in the fixture, so it is left out of the line.
  assert.equal(
    card.embeds[0]!.description,
    'just setting up my twttr\n\n💬 18,814 · 🔁 125,742 · ❤️ 321,681',
  );
});

test('X card quotes a quoted tweet as a blockquote', async () => {
  const quote = {
    ...X_TEXT,
    tweet: {
      ...X_TEXT.tweet,
      quote: {
        text: '*original* thought\nsecond line',
        author: { name: 'Jack', screen_name: 'jack' },
      },
    },
  };
  const { impl } = fakeFetch([['https://api.fxtwitter.com/', quote]]);
  const [card] = await buildCards('https://x.com/jack/status/20', { fetchImpl: impl });

  assert.ok(card);
  assert.match(card.embeds[0]!.description!, /> \*\*Quoting Jack \(@jack\)\*\*/);
  assert.match(card.embeds[0]!.description!, /> \\\*original\\\* thought\n> second line/);
});

test('X card escapes markdown in the tweet text', async () => {
  const hostile = {
    ...X_TEXT,
    tweet: { ...X_TEXT.tweet, text: '__not italic__ and <@123456789012345678>' },
  };
  const { impl } = fakeFetch([['https://api.fxtwitter.com/', hostile]]);
  const [card] = await buildCards('https://x.com/jack/status/20', { fetchImpl: impl });

  assert.ok(
    card!.embeds[0]!.description!.startsWith('\\_\\_not italic\\_\\_ and <@123456789012345678>'),
  );
});

test('X card keeps a link inside a quote clickable', async () => {
  // Reported 2026-11-16: the quoted post names its video, and the card escaped
  // the underscores of the YouTube id into `Y\_I\_NOHVwzI`, which is no link.
  const quote = {
    ...X_TEXT,
    tweet: {
      ...X_TEXT.tweet,
      quote: {
        text: '『メタモルフォーゼ』\n\n📺https://youtu.be/Y_I_NOHVwzI',
        author: { name: '学園アイドルマスター／学マス【公式】', screen_name: 'gkmas_official' },
      },
    },
  };
  const { impl } = fakeFetch([['https://api.fxtwitter.com/', quote]]);
  const [card] = await buildCards('https://x.com/alphafluxx_/status/2122320997374431545', {
    fetchImpl: impl,
  });

  assert.ok(card);
  assert.ok(card.embeds[0]!.description!.includes('> 📺https://youtu.be/Y_I_NOHVwzI'));
  // The handle is prose and keeps its escape; the URL does not.
  assert.ok(!card.embeds[0]!.description!.includes('Y\\_I'));
});

test('X card gives each photo its own full-size embed', async () => {
  const { impl } = fakeFetch([['https://api.fxtwitter.com/', X_TWO_PHOTOS]]);
  const [card] = await buildCards('https://x.com/EspokunCity/status/2117605067968930228', {
    fetchImpl: impl,
  });

  assert.equal(card!.embeds.length, 2);
  assert.equal(card!.embeds[0]!.image!.url, X_TWO_PHOTOS.tweet.media.all[0].url);
  assert.equal(card!.embeds[1]!.image!.url, X_TWO_PHOTOS.tweet.media.all[1].url);
  assert.equal(card!.embeds[1]!.thumbnail, undefined, 'no shrunken image');
  assert.ok(card!.embeds[0]!.description, 'the text lives on the first embed');
  assert.equal(card!.embeds[1]!.description, undefined, 'and is not repeated');
  assert.deepEqual(card!.files, [], 'no upload needed: Discord fetches pbs directly');
});

test('X card keeps every photo of a four-photo post', async () => {
  const four = {
    ...X_TWO_PHOTOS,
    tweet: {
      ...X_TWO_PHOTOS.tweet,
      media: {
        all: [...X_TWO_PHOTOS.tweet.media.all, ...X_TWO_PHOTOS.tweet.media.all],
      },
    },
  };
  const { impl } = fakeFetch([
    ['https://api.fxtwitter.com/', four],
    ['https://pbs.twimg.com/', imageResponse()],
  ]);
  const [card] = await buildCards('https://x.com/EspokunCity/status/2117605067968930228', {
    fetchImpl: impl,
  });

  assert.equal(card!.embeds.length, 4);
  assert.deepEqual(
    card!.embeds.map((embed) => embed.image!.url),
    four.tweet.media.all.map((photo: { url: string }) => photo.url),
  );
  assert.deepEqual(card!.files, []);
});

test('more than four pictures arrive as attachments, in post order', async () => {
  const photos = Array.from({ length: 5 }, (_, index) => ({
    type: 'photo',
    url: `https://pbs.twimg.com/media/galleryphoto${index + 1}.jpg?name=orig`,
  }));
  const payload = {
    ...X_TWO_PHOTOS,
    tweet: { ...X_TWO_PHOTOS.tweet, quote: null, media: { all: photos } },
  };
  const routes: [string, unknown][] = [['https://api.fxtwitter.com/', payload]];
  for (let index = 1; index <= 5; index += 1) {
    routes.push([
      `https://pbs.twimg.com/media/galleryphoto${index}.jpg`,
      new Response(Buffer.from([index]), { status: 200, headers: { 'content-type': 'image/jpeg' } }),
    ]);
  }
  const { impl } = fakeFetch(routes);
  const [card] = await buildCards('https://x.com/KuriUni0/status/2121051101927788715', {
    fetchImpl: impl,
  });

  assert.ok(card, 'a five-picture post still gets a card');
  assert.equal(card!.gallery, true);
  assert.equal(card!.embeds.length, 1, 'one card embed, no image embeds');
  assert.equal(card!.embeds[0]!.image, undefined);
  assert.deepEqual(
    card!.files.map((file) => file.name),
    ['photo1.jpg', 'photo2.jpg', 'photo3.jpg', 'photo4.jpg', 'photo5.jpg'],
  );
  assert.deepEqual(
    card!.files.map((file) => file.attachment[0]),
    [1, 2, 3, 4, 5],
    'attachments keep the post order',
  );
});

test('twenty pictures stay in one gallery', async () => {
  const photos = Array.from({ length: 20 }, (_, index) => ({
    type: 'photo',
    url: `https://pbs.twimg.com/media/manyphoto${index + 1}.jpg?name=orig`,
  }));
  const payload = {
    ...X_TWO_PHOTOS,
    tweet: { ...X_TWO_PHOTOS.tweet, quote: null, media: { all: photos } },
  };
  const routes: [string, unknown][] = [['https://api.fxtwitter.com/', payload]];
  for (let index = 1; index <= 20; index += 1) {
    routes.push([`https://pbs.twimg.com/media/manyphoto${index}.jpg`, imageResponse()]);
  }
  const { impl } = fakeFetch(routes);
  const [card] = await buildCards('https://x.com/KuriUni0/status/2121051101927788715', {
    fetchImpl: impl,
  });

  assert.equal(card!.gallery, true);
  assert.equal(card!.embeds.length, 1);
  assert.equal(card!.files.length, 20);
  assert.equal(card!.files[0]!.name, 'photo1.jpg');
  assert.equal(card!.files.at(-1)!.name, 'photo20.jpg');
});

test('a picture past the two-message byte budget ends the gallery', async () => {
  const photos = Array.from({ length: 20 }, (_, index) => ({
    type: 'photo',
    url: `https://pbs.twimg.com/media/heavyphoto${index + 1}.jpg?name=orig`,
  }));
  const payload = {
    ...X_TWO_PHOTOS,
    tweet: { ...X_TWO_PHOTOS.tweet, quote: null, media: { all: photos } },
  };
  const routes: [string, unknown][] = [['https://api.fxtwitter.com/', payload]];
  for (let index = 1; index <= 20; index += 1) {
    routes.push([
      `https://pbs.twimg.com/media/heavyphoto${index}.jpg`,
      new Response(Buffer.alloc(2_000_000, 0xff), {
        status: 200,
        headers: { 'content-type': 'image/jpeg' },
      }),
    ]);
  }
  const { impl } = fakeFetch(routes);
  const [card] = await buildCards('https://x.com/KuriUni0/status/2121051101927788715', {
    fetchImpl: impl,
  });

  // Two messages hold 19 MB; the tenth 2 MB picture no longer fits.
  assert.equal(card!.files.length, 9);
  assert.equal(card!.files.at(-1)!.name, 'photo9.jpg');
});

test('a quoted gallery names its files by source', async () => {
  const main = Array.from({ length: 10 }, (_, index) => ({
    type: 'photo',
    url: `https://pbs.twimg.com/media/mainphoto${index + 1}.jpg?name=orig`,
  }));
  const quoted = Array.from({ length: 10 }, (_, index) => ({
    type: 'photo',
    url: `https://pbs.twimg.com/media/thirdphoto${index + 1}.jpg?name=orig`,
  }));
  const payload = {
    ...X_TWO_PHOTOS,
    tweet: {
      ...X_TWO_PHOTOS.tweet,
      media: { all: main },
      quote: {
        id: '2120980000000000000',
        text: 'X has increased the limit',
        author: { name: 'Dexerto', screen_name: 'Dexerto' },
        media: { all: quoted },
      },
    },
  };
  const { impl } = fakeFetch([
    ['https://api.fxtwitter.com/', payload],
    ['https://pbs.twimg.com/media/mainphoto', imageResponse()],
    ['https://pbs.twimg.com/media/thirdphoto', imageResponse()],
  ]);
  const [card] = await buildCards('https://x.com/Tomako_locodol/status/2121037247235723377', {
    fetchImpl: impl,
  });

  assert.equal(card!.gallery, true);
  assert.equal(card!.galleryPictures, 20, 'both posts contribute twenty pictures');
  assert.deepEqual(
    card!.files.map((file) => file.name),
    [
      ...Array.from({ length: 10 }, (_, index) => `photo${index + 1}.jpg`),
      ...Array.from({ length: 10 }, (_, index) => `quote${index + 1}.jpg`),
    ],
    'the main tweet keeps photo names, the quoted post quote names',
  );
});

test('a quote tweet\'s photos join the card, after the main tweet\'s', async () => {
  const { impl } = fakeFetch([['https://api.fxtwitter.com/', X_QUOTE_PHOTOS]]);
  const [card] = await buildCards('https://x.com/someone/status/2117268467812331634', {
    fetchImpl: impl,
  });

  const expected = [
    ...X_QUOTE_PHOTOS.tweet.media.all.map((item: { url: string }) => item.url),
    ...X_QUOTE_PHOTOS.tweet.quote.media.all.map((item: { url: string }) => item.url),
  ];
  assert.equal(card!.embeds.length, 4);
  assert.deepEqual(card!.embeds.map((embed) => embed.image!.url), expected);
  assert.deepEqual(
    card!.embeds.map((embed) => embed.footer!.text),
    ['Twitter · 1/4', 'Twitter · 2/4', 'Twitter · 3/4', 'Twitter · 4/4'],
  );
  // The quoted words are already a blockquote, so the pictures follow it.
  assert.match(card!.embeds[0]!.description!, /> \*\*Quoting Meituan LongCat \(@Meituan\\_LongCat\)\*\*/);
  assert.equal(card!.embeds[1]!.description, undefined, 'later embeds stay images only');
});

test('a counted footer only appears when there is more than one image', async () => {
  const { impl } = fakeFetch([['https://api.fxtwitter.com/', X_VIDEO]]);
  const [card] = await buildCards('https://x.com/someone/status/2117280148445962692', { fetchImpl: impl });
  assert.equal(card!.embeds.length, 1);
  assert.equal(card!.embeds[0]!.footer!.text, 'Twitter');
});

test('a dropped request is retried once before the card is lost', async () => {
  const { impl } = fakeFetch([['https://api.fxtwitter.com/', X_TEXT]]);
  let attempts = 0;
  const flaky: typeof fetch = async (url, init) => {
    attempts += 1;
    if (attempts === 1) throw new TypeError('fetch failed');
    return impl(url, init);
  };

  const [card] = await buildCards('https://x.com/jack/status/20', { fetchImpl: flaky });
  assert.ok(card, 'the retry recovered the card');
  assert.equal(attempts, 2);
});

test('X card is skipped when the API fails', async () => {
  const { impl } = fakeFetch([['https://api.fxtwitter.com/', new Response('gone', { status: 404 })]]);
  const cards = await buildCards('https://x.com/jack/status/20', { fetchImpl: impl });
  assert.deepEqual(cards, []);
});

// fxtwitter answers 404 for some accounts X shows only to signed-in readers,
// while vxtwitter still reads them (pekott2 and Foggxy_Fox, 2026-12-11).
const FX_NOT_FOUND = () =>
  new Response('{"code":404,"message":"NOT_FOUND","tweet":null}', {
    status: 404,
    headers: { 'content-type': 'application/json' },
  });

test('a post fxtwitter cannot find is built from vxtwitter', async () => {
  const { impl, calls } = fakeFetch([
    ['https://api.fxtwitter.com/', FX_NOT_FOUND],
    ['https://api.vxtwitter.com/', VX_GIFS],
    ['https://video.twimg.com/', mp4Response()],
  ]);
  const [card] = await buildCards('https://x.com/pekott2/status/2131176473356648549/video/2?s=19', {
    fetchImpl: impl,
  });

  assert.ok(card, 'expected a card');
  const vx = calls.find((call) => call.url === 'https://api.vxtwitter.com/pekott2/status/2131176473356648549');
  // vxtwitter's Cloudflare challenges a browser agent with a 403 page.
  assert.equal(vx?.headers['user-agent'], BOT_UA);
  const [embed] = card.embeds;
  assert.equal(embed!.url, 'https://x.com/pekott2/status/2131176473356648549');
  assert.equal(embed!.author!.name, 'pekott (@pekott2)');
  assert.equal(embed!.author!.url, 'https://x.com/pekott2');
  assert.equal(embed!.author!.icon_url, VX_GIFS.user_profile_image_url);
  assert.equal(
    embed!.description,
    'Umapyoi horsegirls\n(full animations in the usual place)\n\n💬 4 · 🔁 198 · ❤️ 3,091',
  );
  assert.equal(embed!.timestamp, new Date(VX_GIFS.date_epoch * 1000).toISOString());
  // Every GIF of the post plays, in post order, so no poster frame repeats one.
  assert.deepEqual(card.files.map((file) => file.name), ['video.mp4', 'video2.mp4', 'video3.mp4', 'video4.mp4']);
  assert.equal(embed!.image, undefined);
});

test('a GIF past the message budget keeps its poster, and the others still play', async () => {
  const third = VX_GIFS.media_extended[2];
  const { impl } = fakeFetch([
    ['https://api.fxtwitter.com/', FX_NOT_FOUND],
    ['https://api.vxtwitter.com/', VX_GIFS],
    [third.url, () => new Response(MP4_BYTES, { headers: { 'content-length': '20000000' } })],
    ['https://video.twimg.com/', mp4Response()],
  ]);
  const [card] = await buildCards('https://x.com/pekott2/status/2131176473356648549', { fetchImpl: impl });

  assert.deepEqual(card!.files.map((file) => file.name), ['video.mp4', 'video2.mp4', 'video4.mp4']);
  assert.equal(card!.embeds[0]!.image!.url, third.thumbnail_url);
  assert.equal(card!.embeds.length, 1);
});

test('a vxtwitter photo is shown beside its played video', async () => {
  const { impl } = fakeFetch([
    ['https://api.fxtwitter.com/', FX_NOT_FOUND],
    ['https://api.vxtwitter.com/', VX_VIDEO_PHOTO],
    ['https://video.twimg.com/', mp4Response()],
  ]);
  const [card] = await buildCards('https://x.com/Foggxy_Fox/status/2131002669175337047', { fetchImpl: impl });

  assert.ok(card, 'expected a card');
  // vxtwitter names a photo `image`; it must still count as a picture.
  assert.equal(card.embeds[0]!.image!.url, 'https://pbs.twimg.com/media/HZLXm8ebcAAIvvF.jpg');
  assert.equal(card.embeds.length, 1);
  // Both videos play; the photo between them is the picture.
  assert.deepEqual(card.files.map((file) => file.name), ['video.mp4', 'video2.mp4']);
});

test('no card when neither fxtwitter nor vxtwitter has the post', async () => {
  const { impl, calls } = fakeFetch([
    ['https://api.fxtwitter.com/', FX_NOT_FOUND],
    ['https://api.vxtwitter.com/', new Response('{"error":"Failed to scan your link!"}', { status: 500 })],
  ]);
  const cards = await buildCards('https://x.com/almondnuts117/status/1876916768419336556', { fetchImpl: impl });
  assert.deepEqual(cards, []);
  assert.equal(calls.filter((call) => call.url.startsWith('https://api.vxtwitter.com/')).length, 1);
});

test('a body with no content-length is counted while it streams, and refused past the limit', async () => {
  // A chunked response declares no length; the size is only known by reading.
  // Every rendition gets its own stream; record the most read from any one.
  let pulled = 0;
  const chunk = Buffer.alloc(1024 * 1024);
  const endless = () => {
    let reads = 0;
    return new Response(new ReadableStream({
      pull(controller) {
        reads += 1;
        pulled = Math.max(pulled, reads);
        controller.enqueue(chunk);
        if (reads > 50) controller.close();
      },
    }), { status: 200 });
  };
  const { impl } = fakeFetch([
    ['https://api.fxtwitter.com/', X_VIDEO],
    ['https://video.twimg.com/', endless],
  ]);

  const [card] = await buildCards('https://x.com/someone/status/2117280148445962692', { fetchImpl: impl });

  assert.deepEqual(card!.files, [], 'nothing attached');
  assert.equal(card!.followUp, X_VIDEO.tweet.media.all[0].url, 'a live URL refused for size still plays');
  assert.ok(pulled <= 12, `stopped near the limit, not at the end (read ${pulled} MiB)`);
});

test('a follow-up uses the largest rendition Discord still unfurls, not the largest file', async () => {
  // Measured on a real Facebook video: the 39.5 MB `hd` file got no player
  // from a bare link, the 8.5 MB `sd` one did. 12 MB and 20 MB stand either side
  // of the unfurl limit, both over the upload budget.
  const tweet = structuredClone(X_VIDEO);
  const sized = (bytes: number) => () => new Response(MP4_BYTES, {
    status: 200, headers: { 'content-type': 'video/mp4', 'content-length': String(bytes) },
  });
  const urls = ['huge', 'mid', 'small'].map((n) => `https://video.twimg.com/amplify_video/1/vid/${n}.mp4`);
  tweet.tweet.media.all[0].url = urls[0];
  tweet.tweet.media.all[0].formats = urls.map((url, i) => ({ url, bitrate: 3e6 - i * 1e6, container: 'mp4' }));
  const { impl } = fakeFetch([
    ['https://api.fxtwitter.com/', tweet],
    [urls[0]!, sized(39_458_600)],
    [urls[1]!, sized(20_000_000)],
    [urls[2]!, sized(12_000_000)],
  ]);

  const [card] = await buildCards('https://x.com/someone/status/2117280148445962692', { fetchImpl: impl });

  assert.deepEqual(card!.files, []);
  assert.equal(card!.followUp, urls[2]);
});

test('no follow-up when every rendition is too large for Discord to play', async () => {
  const tweet = structuredClone(X_VIDEO);
  const sized = (bytes: number) => () => new Response(MP4_BYTES, {
    status: 200, headers: { 'content-type': 'video/mp4', 'content-length': String(bytes) },
  });
  const urls = ['huge', 'big'].map((n) => `https://video.twimg.com/amplify_video/1/vid/${n}.mp4`);
  tweet.tweet.media.all[0].url = urls[0];
  tweet.tweet.media.all[0].formats = urls.map((url, i) => ({ url, bitrate: 3e6 - i * 1e6, container: 'mp4' }));
  const { impl } = fakeFetch([
    ['https://api.fxtwitter.com/', tweet],
    [urls[0]!, sized(39_458_600)],
    [urls[1]!, sized(20_000_000)],
  ]);

  const [card] = await buildCards('https://x.com/someone/status/2117280148445962692', { fetchImpl: impl });

  assert.deepEqual(card!.files, []);
  assert.equal(card!.followUp, undefined, 'a link that cannot play is noise');
});

test('yt-dlp renditions keep only complete files, best first', () => {
  // Shape of `yt-dlp -J` on facebook.com/kizaragieril/videos/29857166957218154.
  const info = { formats: [
    { format_id: 'audio', url: 'https://a/audio.m4a', protocol: 'https', vcodec: 'none', acodec: 'mp4a.40.5' },
    { format_id: 'sd', url: 'https://a/sd.mp4', protocol: 'https' },
    { format_id: 'hd', url: 'https://a/hd.mp4', protocol: 'https' },
    { format_id: 'dash', url: 'https://a/v.mp4', protocol: 'https', vcodec: 'vp09', acodec: 'none' },
    { format_id: 'hls', url: 'https://a/x.m3u8', protocol: 'm3u8_native', vcodec: 'avc1', acodec: 'mp4a' },
  ] };
  assert.deepEqual(progressiveUrls(info), ['https://a/hd.mp4', 'https://a/sd.mp4']);
  assert.deepEqual(progressiveUrls({}), []);
});

test('a link that asks for a language carries the post translation', async () => {
  const korean = fixture('x-korean.json');
  const { impl, calls } = fakeFetch([['https://api.fxtwitter.com/', fixture('x-korean-translation.json')]]);

  const [card] = await buildCards(
    'https://x.com/tokubechunaa/status/2122667654649667856?en',
    { fetchImpl: impl },
  );

  const description = card!.embeds[0]!.description!;
  const translation = fixture('x-korean-translation.json').tweet.translation.text;
  // The translation leads: a reader asked for this post in their language.
  assert.ok(
    description.indexOf('🌐 **English translation**') < description.indexOf('**Original (Korean)**'),
    description,
  );
  assert.ok(description.includes(translation));
  assert.ok(description.indexOf(translation) < description.indexOf(korean.tweet.text));

  // The language rides on the same request: the endpoint takes it as a path
  // segment, so a translation costs no second call.
  assert.equal(calls.length, 1, 'one request per post');
  assert.equal(
    calls[0]!.url,
    'https://api.fxtwitter.com/tokubechunaa/status/2122667654649667856/en',
  );
});

test('the fixupx language path is repaired and translated', async () => {
  const from = 'https://x.com/tokubechunaa/status/2122667654649667856/en';
  const { impl } = fakeFetch([['https://api.fxtwitter.com/', fixture('x-korean-translation.json')]]);

  const [card] = await buildCards(`<${from}>`, {
    fetchImpl: impl,
    cleaned: [{ from, to: 'https://x.com/tokubechunaa/status/2122667654649667856' }],
  });

  assert.equal(card!.url, 'https://x.com/tokubechunaa/status/2122667654649667856');
  assert.ok(card!.embeds[0]!.description!.startsWith('🌐 **English translation**'));
});

test('a link that names no language asks for no translation', async () => {
  const { impl, calls } = fakeFetch([['https://api.fxtwitter.com/', fixture('x-korean.json')]]);

  const [card] = await buildCards('https://x.com/tokubechunaa/status/2122667654649667856', {
    fetchImpl: impl,
  });

  assert.ok(card, 'expected a card');
  assert.ok(!card.embeds[0]!.description!.includes('🌐'));
  assert.ok(calls.every(({ url }) => url.endsWith('/2122667654649667856')), 'no language segment');
});

test('the lang parameter asks the same way the path does', async () => {
  const { impl, calls } = fakeFetch([['https://api.fxtwitter.com/', fixture('x-korean-translation.json')]]);

  const [card] = await buildCards('https://x.com/tokubechunaa/status/2122667654649667856?lang=en', {
    fetchImpl: impl,
  });

  assert.equal(calls[0]!.url, 'https://api.fxtwitter.com/tokubechunaa/status/2122667654649667856/en');
  assert.ok(card!.embeds[0]!.description!.startsWith('🌐 **English translation**'));
});

test('an aliased language code gets its translation', async () => {
  // The endpoint answers its own spelling: `jp` comes back as `ja` (measured
  // 2026-11-18), and comparing it with the request dropped every alias.
  const aliased = structuredClone(fixture('x-korean-translation.json'));
  aliased.tweet.translation.target_lang = 'ja';
  aliased.tweet.translation.text = '今日、チューナの外見ダイス100回振ったの？';
  const { impl } = fakeFetch([['https://api.fxtwitter.com/', aliased]]);

  const [card] = await buildCards('https://x.com/tokubechunaa/status/2122667654649667856/jp', {
    fetchImpl: impl,
  });

  const description = card!.embeds[0]!.description!;
  assert.ok(description.includes('🌐 **Japanese translation**'), description);
  assert.ok(description.includes('今日、チューナの外見ダイス'));
});

test('a code no language claims is refused', async () => {
  const bogus = structuredClone(fixture('x-korean-translation.json'));
  bogus.tweet.translation.target_lang = 'xx';
  const { impl } = fakeFetch([['https://api.fxtwitter.com/', bogus]]);

  const [card] = await buildCards('https://x.com/tokubechunaa/status/2122667654649667856?xx', {
    fetchImpl: impl,
  });

  assert.ok(card);
  assert.ok(!card.embeds[0]!.description!.includes('🌐'));
});

test('a translation that repeats the original is not shown', async () => {
  // An unknown language code comes back as the source text (measured
  // 2026-11-18), and printing it twice says nothing.
  const echo = structuredClone(fixture('x-korean-translation.json'));
  echo.tweet.translation.text = echo.tweet.text;
  const { impl } = fakeFetch([['https://api.fxtwitter.com/', echo]]);

  const [card] = await buildCards('https://x.com/tokubechunaa/status/2122667654649667856?xx', {
    fetchImpl: impl,
  });

  assert.ok(card);
  assert.ok(!card.embeds[0]!.description!.includes('🌐'));
});

// DeepL answers this instead of a translation when its upstream is stale,
// in several languages at once (seen 2026-11-18 on a quote).
const NOTICE =
  "You're using an older version of DeepL. To continue using the app, please update to the latest version." +
  '\n\nSie verwenden eine ältere Version von DeepL. Bitte aktualisieren Sie die App.';

function noticeAnswer(base: Record<string, any>) {
  const payload = structuredClone(base);
  payload.tweet.translation.text = NOTICE;
  payload.tweet.translation.provider = 'deepl';
  return payload;
}

test('a provider notice is asked again, and the good answer is used', async () => {
  const korean = fixture('x-korean-translation.json');
  const notice = noticeAnswer(korean);
  let served = 0;
  const { impl, calls } = fakeFetch([
    ['https://api.fxtwitter.com/', () => jsonResponse(served++ === 0 ? notice : korean)],
  ]);

  const [card] = await buildCards('https://x.com/tokubechunaa/status/2122667654649667856?en', {
    fetchImpl: impl,
  });

  assert.equal(calls.length, 2, 'the notice costs one more ask');
  const description = card!.embeds[0]!.description!;
  assert.ok(!description.includes('DeepL'), description);
  assert.ok(description.includes('🌐 **English translation**'));
});

test('a provider notice that persists drops the translation, not the card', async () => {
  const notice = noticeAnswer(fixture('x-korean-translation.json'));
  const { impl, calls } = fakeFetch([['https://api.fxtwitter.com/', notice]]);

  const [card] = await buildCards('https://x.com/tokubechunaa/status/2122667654649667856?en', {
    fetchImpl: impl,
  });

  assert.equal(calls.length, 2, 'one retry, no more');
  assert.ok(!card.embeds[0]!.description!.includes('🌐'));
  assert.ok(card.embeds[0]!.description!.includes(fixture('x-korean.json').tweet.text));
});

test('a quoted post arrives translated, above its original', async () => {
  const { impl } = fakeFetch([['https://api.fxtwitter.com/', fixture('x-quote-translation.json')]]);

  const [card] = await buildCards('https://x.com/morite2toeic_child/status/2122471597214986551?en', {
    fetchImpl: impl,
  });

  const description = card!.embeds[0]!.description!;
  const quote = fixture('x-quote-translation.json').tweet.quote;
  const translated = quote.translation.text;
  assert.ok(description.includes('> **Quoting morite2toeic (@morite2toeic)**'), description);
  assert.ok(description.includes('> 🌐 **English translation**'));
  assert.ok(description.includes('> **Original (Japanese)**'));
  // Both texts are blockquoted, so compare their first lines.
  const firstLine = (text: string) => text.split('\n')[0]!;
  assert.ok(
    description.indexOf(firstLine(translated)) < description.indexOf(firstLine(quote.text)),
    'the translation comes first',
  );
  // Every line of the quote is quoted, the blank spacer included, so Discord
  // keeps it as one block.
  const quoted = description.slice(description.indexOf('> **Quoting')).split('\n\n')[0]!;
  // Every line carries the marker and the space after it: a bare `>` ends the
  // blockquote in Discord and split the quoted block in two (seen 2026-11-18).
  assert.ok(quoted.split('\n').every((line) => line.startsWith('> ')), quoted);
});

