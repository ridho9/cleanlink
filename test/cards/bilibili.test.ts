import assert from 'node:assert/strict';
import test from 'node:test';

import { buildCards } from '../../src/cards/index.ts';
import { fakeFetch, fixture } from '../../test-support/harness.ts';

const NAV = fixture('bilibili-nav.json');
const SPI = fixture('bilibili-spi.json');
const VIEW = fixture('bilibili-view.json');
const VIEW_PARTS = fixture('bilibili-view-parts.json');
const VIEW_FROM_DYNAMIC = fixture('bilibili-view-from-dynamic.json');
const PLAY_720 = fixture('bilibili-playurl-720.json');
const PLAY_360 = fixture('bilibili-playurl-360.json');
const OPUS = fixture('bilibili-dynamic-opus.json');
const FORWARD = fixture('bilibili-dynamic-forward.json');
const VIDEO_POST = fixture('bilibili-dynamic-video.json');

const MP4_BYTES = Buffer.from([0x00, 0x00, 0x00, 0x20, 0x66, 0x74, 0x79, 0x70, 0x69, 0x73, 0x6f, 0x6d]);
const NAV_API = 'https://api.bilibili.com/x/web-interface/nav';
const SPI_API = 'https://api.bilibili.com/x/frontend/finger/spi';
const VIEW_API = 'https://api.bilibili.com/x/web-interface/wbi/view?';
const PLAY_API = 'https://api.bilibili.com/x/player/playurl?';
const DYNAMIC_API = 'https://api.bilibili.com/x/polymer/web-dynamic/v1/detail?';
const VIDEO = 'https://www.bilibili.com/video/BV1UCkbz9ECD';
const MEDIA_720 = PLAY_720.data.durl[0].url as string;
const MEDIA_360 = PLAY_360.data.durl[0].url as string;

const mp4 = (size: number) => () =>
  new Response(size <= MP4_BYTES.length ? MP4_BYTES : null, {
    headers: { 'content-type': 'video/mp4', 'content-length': String(size) },
  });

function videoRoutes(view: unknown = VIEW): [string, unknown][] {
  return [
    [NAV_API, NAV],
    [SPI_API, SPI],
    [VIEW_API, view],
    [`${PLAY_API}bvid=BV1UCkbz9ECD&cid=44181622113&qn=64&`, PLAY_720],
    [`${PLAY_API}bvid=BV1UCkbz9ECD&cid=44181622113&qn=16&`, PLAY_360],
    // The 720p file declares its real 22.9 MB, past the upload cap.
    [MEDIA_720, mp4(22_922_385)],
    [MEDIA_360, mp4(MP4_BYTES.length)],
  ];
}

test('Bilibili video card: uploader, title, stats, length, and the video that fits', async (t) => {
  // The WBI signature covers the time, so the clock is fixed to check it.
  t.mock.timers.enable({ apis: ['Date'], now: 1_702_204_169_000 });
  const { impl, calls } = fakeFetch(videoRoutes());
  const [card] = await buildCards(VIDEO, { fetchImpl: impl });

  assert.ok(card);
  // Signed with the keys in the nav fixture, which are the ones in the
  // published WBI example; the signature was checked against that example.
  assert.ok(calls.some(({ url }) => url === `${VIEW_API}bvid=BV1UCkbz9ECD&wts=1702204169&w_rid=8d4293066b0384e7cf570718fe5f6b0c`));
  // From a datacenter address the view API bans a client with no device id
  // (-412), signed or not; the buvid3 that finger/spi hands out lifts it.
  const view = calls.find(({ url }) => url.startsWith(VIEW_API))!;
  assert.equal(view.headers.cookie, `buvid3=${SPI.data.b_3}`);
  const embed = card.embeds[0]!;
  assert.equal(embed.url, VIDEO);
  assert.equal(embed.color, 0xfb7299);
  assert.deepEqual(embed.author, {
    name: '薇薇离开故乡',
    url: 'https://space.bilibili.com/3493272471210100',
    icon_url: VIEW.data.owner.face,
  });
  assert.equal(embed.title, VIEW.data.title);
  // A description of `-` is Bilibili's placeholder for none.
  assert.equal(embed.description, '▶ 273,020 · 👍 1,511 · 🪙 29 · ⭐ 758 · 💬 940');
  assert.equal(embed.footer!.text, 'Bilibili · 2:37');
  assert.equal(embed.timestamp, new Date(1796437366 * 1000).toISOString());
  // The 720p file is over the cap, so the 360p one is attached, and the
  // player shows its own frame instead of the cover.
  assert.equal(card.video, 'attached');
  assert.deepEqual(card.files, [{ attachment: MP4_BYTES, name: 'video.mp4' }]);
  assert.equal(embed.image, undefined);
});

test('Bilibili video card keeps the cover when no rendition can be had', async () => {
  const routes = videoRoutes().filter(([prefix]) => !prefix.startsWith(PLAY_API));
  const { impl } = fakeFetch([...routes, [PLAY_API, { code: -404, message: '啥都木有' }]]);
  const [card] = await buildCards(VIDEO, { fetchImpl: impl });

  assert.ok(card);
  assert.equal(card.video, undefined);
  assert.deepEqual(card.files, []);
  // Bilibili names the cover over http; Discord is handed https.
  assert.equal(card.embeds[0]!.image!.url, 'https://i2.hdslb.com/bfs/archive/d491b142e3dc394f26a941c8364c4f7e31fe5633.jpg');
});

test('Bilibili video card plays the part the link names', async () => {
  const { impl, calls } = fakeFetch([
    [NAV_API, NAV],
    [SPI_API, SPI],
    [VIEW_API, VIEW_PARTS],
    [PLAY_API, { code: -404, message: '啥都木有' }],
  ]);
  const [card] = await buildCards('https://www.bilibili.com/video/BV11pCEzHEA2?p=2', { fetchImpl: impl });

  assert.ok(card);
  const embed = card.embeds[0]!;
  assert.equal(embed.title, '《白银之城》角色PV - 灰姑娘：灰烬的童话');
  assert.match(embed.description!, /^P2\/4 · 【日】《白银之城》角色PV - 灰姑娘：灰烬的童话\n\n/);
  // Part 2 runs 3:03; the whole upload runs 12:15.
  assert.equal(embed.footer!.text, 'Bilibili · 3:03');
  assert.ok(calls.some(({ url }) => url.startsWith(`${PLAY_API}bvid=BV11pCEzHEA2&cid=44384324609&`)));
  assert.equal(embed.image!.url, 'https://i2.hdslb.com/bfs/storyff/_000038rqy0i3gbgka2cnserliv889wb_firsti.jpg');
});

test('Bilibili makes one card per part, and one for two links to the same part', async () => {
  const { impl } = fakeFetch([
    [NAV_API, NAV],
    [SPI_API, SPI],
    [VIEW_API, VIEW_PARTS],
    [PLAY_API, { code: -404, message: '啥都木有' }],
  ]);
  const cards = await buildCards(
    [
      'https://www.bilibili.com/video/BV11pCEzHEA2',
      'https://www.bilibili.com/video/BV11pCEzHEA2?p=1',
      'https://www.bilibili.com/video/BV11pCEzHEA2?p=2',
    ].join('\n'),
    { fetchImpl: impl },
  );

  // The bare link plays part 1, so it and `?p=1` are one card.
  assert.deepEqual(cards.map((card) => card.embeds[0]!.description!.split(' · ')[0]), ['P1/4', 'P2/4']);
});

test('Bilibili av links are read by aid', async (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: 1_702_204_169_000 });
  const { impl, calls } = fakeFetch(videoRoutes());
  const [card] = await buildCards('https://www.bilibili.com/video/av117731294710282/', { fetchImpl: impl });

  assert.ok(card);
  assert.ok(calls.some(({ url }) => url === `${VIEW_API}aid=117731294710282&wts=1702204169&w_rid=4e19b8f5ab3b1feff892bb6c72fa9f65`));
  assert.equal(card.embeds[0]!.title, VIEW.data.title);
});

test('Bilibili makes no card for a video the API does not know', async () => {
  // What the view API answers for a made-up id.
  const { impl } = fakeFetch([[NAV_API, NAV], [SPI_API, SPI], [VIEW_API, { code: -400, message: '请求错误', ttl: 1 }]]);
  assert.deepEqual(await buildCards('https://www.bilibili.com/video/BV1xx411c7mX', { fetchImpl: impl }), []);
});

test('Bilibili opus card: author, title, text, stats and the picture', async () => {
  const { impl, calls } = fakeFetch([[SPI_API, SPI], [DYNAMIC_API, OPUS]]);
  const [card] = await buildCards('https://www.bilibili.com/opus/1275234203928100883', { fetchImpl: impl });

  assert.ok(card);
  // The dynamic API answers -352 to a datacenter client with no device id.
  const detail = calls.find(({ url }) => url.startsWith(DYNAMIC_API))!;
  assert.equal(detail.url, `${DYNAMIC_API}id=1275234203928100883&features=itemOpusStyle`);
  assert.equal(detail.headers.cookie, `buvid3=${SPI.data.b_3}`);
  const embed = card.embeds[0]!;
  assert.equal(card.embeds.length, 1);
  assert.deepEqual(embed.author, {
    name: '光遇手游',
    url: 'https://space.bilibili.com/211700578',
    icon_url: 'https://i1.hdslb.com/bfs/face/6a32a6914c6d4c95cd2bbe5bf1ac3c11aa5c763e.jpg',
  });
  assert.equal(embed.title, '《光·遇》新一轮测试服招募开启');
  // Only a `#` that starts a line would make a heading.
  assert.match(embed.description!, /^\\#光遇# #光遇追光计划# #光遇测试服# \n《光·遇》Early Preview新一轮测试服招募开启啦！\n/);
  assert.match(embed.description!, /期待与创作者们一同探索更多精彩！\n\n👍 287 · 💬 12 · 🔁 1$/);
  // The original is a 7.7 MB PNG; Bilibili's 1080 px WebP of it is 0.5 MB.
  assert.equal(embed.image!.url, 'https://i0.hdslb.com/bfs/new_dyn/4b4da8f0d3e8c29139137ad6f4701aaf211700578.png@1080w.webp');
  assert.equal(embed.footer!.text, 'Bilibili');
  assert.equal(embed.timestamp, new Date(1795752000 * 1000).toISOString());
});

test('Bilibili repost card quotes the post it reposts, with its picture', async () => {
  const { impl } = fakeFetch([[SPI_API, SPI], [DYNAMIC_API, FORWARD]]);
  const [card] = await buildCards('https://t.bilibili.com/1161832131529277458', { fetchImpl: impl });

  assert.ok(card);
  const embed = card.embeds[0]!;
  assert.equal(embed.title, undefined);
  const [own, quote] = embed.description!.split('\n\n> **Reposting 洛天依**\n');
  assert.equal(own, '恭喜@元琅先生@乔烟烟@哥哥下蛋你别吃-中奖，已私信通知，详情请点击抽奖查看。');
  // The zero-width space Bilibili puts before the text is gone.
  assert.match(quote!, /^> 互动抽奖小西柚还在努力！/);
  assert.match(quote!, /\n> \n> 传承戏曲风华，唱响华风夏韵\n/);
  assert.match(quote!, /\n\n👍 4,594 · 💬 82 · 🔁 46$/);
  const pic = FORWARD.data.item.orig.modules.module_dynamic.major.opus.pics[0].url.replace('http:', 'https:');
  assert.equal(embed.image!.url, `${pic}@1080w.webp`);
});

test('Bilibili video post gets the card of its video', async () => {
  const { impl, calls } = fakeFetch([
    [DYNAMIC_API, VIDEO_POST],
    [NAV_API, NAV],
    [SPI_API, SPI],
    [VIEW_API, VIEW_FROM_DYNAMIC],
    [PLAY_API, { code: -404, message: '啥都木有' }],
  ]);
  const [card] = await buildCards('https://m.bilibili.com/dynamic/1254596892490203143', { fetchImpl: impl });

  assert.ok(card);
  assert.ok(calls.some(({ url }) => url.startsWith(`${VIEW_API}bvid=BV1fkaU6SEHc&`)));
  assert.equal(card.embeds[0]!.title, VIEW_FROM_DYNAMIC.data.title);
  assert.equal(card.embeds[0]!.url, 'https://www.bilibili.com/video/BV1fkaU6SEHc');
});

test('Bilibili makes no card for a post the API does not know', async () => {
  const { impl } = fakeFetch([[SPI_API, SPI], [DYNAMIC_API, { code: 4101105, message: '请求数据发生错误，请刷新或稍后重试', ttl: 1 }]]);
  assert.deepEqual(await buildCards('https://t.bilibili.com/1275234203928100884', { fetchImpl: impl }), []);
});
