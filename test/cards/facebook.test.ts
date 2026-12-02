import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test, { after, before, type TestContext } from 'node:test';

import { buildCards } from '../../src/cards/index.ts';
import { fakeFetch, fixtureText } from '../../test-support/harness.ts';

const FACEBOOK_HTML = fixtureText('facebook-post.html');
const FACEBOOK_ALBUM = fixtureText('facebook-album.html');
const FACEBOOK_REEL = fixtureText('facebook-reel.html');
const FACEBOOK_FEED = fixtureText('facebook-feed.html');
const FACEBOOK_BLOCKED = fixtureText('facebook-video-blocked.html');
const FACEBOOK_SEE_MORE = fixtureText('facebook-post-see-more.html');

// No test in this file may reach the real yt-dlp: a live download depends on a
// third party's answer and made one test pass or fail with the network. Tests
// that need a file put their own stand-in first on PATH.
let stub: string;
before(async () => {
  stub = await mkdtemp(join(tmpdir(), 'cleanlink-test-'));
  await writeFile(join(stub, 'yt-dlp'), '#!/bin/sh\nexit 1\n', { mode: 0o755 });
  process.env.PATH = `${stub}:${process.env.PATH}`;
});
after(async () => {
  await rm(stub, { recursive: true, force: true });
});

// The JSON-LD renditions in facebook-album.html, as the card should embed them.
const ALBUM_PHOTO_1 = 'https://scontent.fpku7-1.fna.fbcdn.net/v/t39.30808-6/863298455_28850503304591533_3686722848884984021_n.jpg?_nc_cat=101&_nc_sid=833d8c&_nc_ht=scontent.fpku7-1.fna&oh=00_AQQYpXiG5Z9ZzdALD2SXFtDugj3rKo8O-ahc5V7c3lhVeA&oe=6AF36778';
const ALBUM_PHOTO_2 = 'https://scontent.fpku7-1.fna.fbcdn.net/v/t39.30808-6/873215052_28850490787926118_1536482922424730194_n.jpg?_nc_cat=100&_nc_sid=833d8c&_nc_ht=scontent.fpku7-1.fna&oh=00_AQT4ByCDlIsADPlEYuIBe7ZPuQ2LLwM0CS0LsW7Vu8lbQA&oe=6AF35D4D';

test('Facebook card reads the public embed iframe, not the login-walled page', async () => {
  const { impl, calls } = fakeFetch([['https://www.facebook.com/plugins/post.php', FACEBOOK_HTML]]);
  const [card] = await buildCards(
    'https://www.facebook.com/NASA/posts/pfbid02uH6kjwWSmyXozUDNbPndAcJBZXU3b5P8kQJdWi3ShU75f7nooWuirXdHAgKLqvggl',
    { fetchImpl: impl },
  );

  assert.ok(card);
  assert.ok(calls[0].url.startsWith('https://www.facebook.com/plugins/post.php?href='));
  assert.equal(card.embeds.length, 1);
  assert.equal(card.embeds[0].author!.name, 'Learn With NASA');
  assert.equal(card.embeds[0].author!.url, 'https://www.facebook.com/LearnWithNASA');
  assert.ok(card.embeds[0].description!.startsWith('Ready for a special National STEM Day Q&A?'));
  assert.ok(!card.embeds[0].description!.includes('&amp;'));
  assert.ok(!/[ \t]\n/.test(card.embeds[0].description!), 'no line keeps a trailing space');
  assert.ok(card.embeds[0].image!.url.startsWith('https://scontent'));
  assert.ok(!card.embeds[0].image!.url.includes('s40x40'), 'the avatar is not the post image');
  assert.equal(card.embeds[0].footer!.text, 'Facebook');
});

test('the post text ends with the post, not with Facebook\'s see-more link', async () => {
  // The message div carries a link labelled in the viewer's language, and a
  // text scrape ended the card with "Lihat lebih banyak" as if the author wrote
  // it (seen live 2026-11-18).
  const { impl } = fakeFetch([['https://www.facebook.com/plugins/post.php', FACEBOOK_SEE_MORE]]);
  const [card] = await buildCards(
    'https://www.facebook.com/permalink.php?story_fbid=pfbid0ExampleSeeMore000000000000000000000000000&id=61592133540348',
    { fetchImpl: impl },
  );

  const description = card!.embeds[0]!.description!;
  assert.ok(description.endsWith('Percakapan berakhir di depan pintu.'), description);
  assert.ok(!/lihat lebih banyak|see more|selengkapnya/i.test(description), description);
  assert.equal(card.embeds[0].author!.name, 'Penulis Contoh');
});

test('Facebook card embeds the uploaded picture, not the grid thumbnail', async () => {
  const { impl, calls } = fakeFetch([['https://www.facebook.com/plugins/post.php', FACEBOOK_ALBUM]]);
  const [card] = await buildCards(
    'https://www.facebook.com/100001757423714/posts/28850498077925389/',
    { fetchImpl: impl },
  );

  assert.ok(card);
  // One request: the full-size URLs are already in the iframe's JSON-LD blocks,
  // which the grid thumbnails cannot give (they are 394x394 renditions).
  assert.equal(calls.length, 1);
  assert.equal(card.embeds.length, 2);
  assert.equal(card.embeds[0].image!.url, ALBUM_PHOTO_1);
  assert.equal(card.embeds[1].image!.url, ALBUM_PHOTO_2);
  for (const embed of card.embeds) {
    assert.ok(!embed.image!.url.includes('stp='), 'no size transform on the embedded picture');
  }
});

test('Facebook card reads a reel and a watch link, and ignores UI labels', async () => {
  // A reel page carries several aria-labels ("Putar video", "Putar Cerita …");
  // only the avatar <img role="img"> holds the author name.
  const reel = FACEBOOK_REEL.replace(
    '<body>',
    '<body><span aria-label="Putar video"></span><span aria-label="Putar Cerita yang belum dilihat"></span>',
  );
  const { impl } = fakeFetch([['https://www.facebook.com/plugins/post.php', reel]]);

  for (const url of [
    'https://www.facebook.com/reel/1543457311150597/',
    'https://www.facebook.com/watch/?v=1543457311150597',
    'https://www.facebook.com/someone/videos/1543457311150597',
  ]) {
    const [card] = await buildCards(url, { fetchImpl: impl });
    assert.ok(card, url);
    assert.equal(card.embeds[0].author!.name, 'Lingua Forge', url);
    assert.ok(card.embeds[0].description!.startsWith('Siapa bilang persiapan'), url);
    assert.ok(card.embeds[0].image, url);
  }
});

test('Facebook card resolves from a /share/ link through the cleaned URL', async () => {
  const { impl } = fakeFetch([['https://www.facebook.com/plugins/post.php', FACEBOOK_REEL]]);
  const raw = 'https://www.facebook.com/share/r/1RrEeLlSsX/';
  const [card] = await buildCards(raw, {
    fetchImpl: impl,
    cleaned: [{ from: raw, to: 'https://www.facebook.com/reel/1543457311150597/' }],
  });

  assert.ok(card);
  assert.equal(card.url, 'https://www.facebook.com/reel/1543457311150597/');
});

test('a story.php or permalink.php post gets a card, one per story_fbid', async () => {
  // share/p/1AGxULxfo3 resolves to story.php; the embed endpoint takes it as is.
  const { impl, calls } = fakeFetch([['https://www.facebook.com/plugins/post.php', FACEBOOK_HTML]]);
  const cards = await buildCards([
    'https://www.facebook.com/story.php?story_fbid=122208791906443837&id=61563315113050',
    'https://www.facebook.com/permalink.php?story_fbid=122208791906443837&id=61563315113050',
    'https://www.facebook.com/permalink.php?story_fbid=555555555555&id=61563315113050',
  ].join(' '), { fetchImpl: impl });

  assert.equal(cards.length, 2, 'the same story_fbid is one post, a different one is another');
  assert.ok(decodeURIComponent(calls[0].url).includes('story.php?story_fbid=122208791906443837'));
});

const STORY_URL = 'https://www.facebook.com/story.php?story_fbid=111111&id=222222';
const STORY_VIDEO = fixtureText('facebook-story-video.html');
const STORY_PICTURE = fixtureText('facebook-story-picture.html');
const STORY_EMBED = 'https://www.facebook.com/plugins/post.php';

async function recordStoryDownloads(t: TestContext, succeeds = false) {
  const dir = await mkdtemp(join(tmpdir(), 'cleanlink-story-test-'));
  const path = process.env.PATH;
  t.after(async () => {
    process.env.PATH = path;
    await rm(dir, { recursive: true, force: true });
  });
  const calls = join(dir, 'calls');
  await writeFile(calls, '');
  await writeFile(join(dir, 'yt-dlp'), `#!/bin/sh
out=
while [ "$#" -gt 1 ]; do
  if [ "$1" = "-o" ]; then out="$2"; shift; fi
  shift
done
printf '%s\\n' "$1" >> "\${0%/*}/calls"
${succeeds ? 'printf video > "$out"' : 'exit 1'}
`, { mode: 0o755 });
  process.env.PATH = `${dir}:${path}`;
  return async () => (await readFile(calls, 'utf8')).split('\n').filter(Boolean);
}

test('a canonical Facebook video or reel attaches from the original story URL', async (t) => {
  const downloads = await recordStoryDownloads(t, true);
  for (const html of [STORY_VIDEO, STORY_VIDEO.replace(
    'rel="canonical" href="https://www.facebook.com/example/videos/sample/333333/"',
    'href="/reel/333333/" rel="canonical"',
  )]) {
    const { impl } = fakeFetch([[STORY_EMBED, html]]);
    const [card] = await buildCards(STORY_URL, { fetchImpl: impl });

    assert.ok(card);
    assert.equal(card.url, STORY_URL);
    assert.equal(card.video, 'attached');
    assert.deepEqual(card.files, [{ name: 'video.mp4', attachment: Buffer.from('video') }]);
    assert.equal(card.embeds[0].image, undefined);
  }
  assert.deepEqual(await downloads(), [STORY_URL, STORY_URL]);
});

test('a picture story ignores caption links and off-site canonical videos', async (t) => {
  const downloads = await recordStoryDownloads(t);
  for (const html of [STORY_PICTURE, STORY_PICTURE.replace(
    'https://www.facebook.com/example/posts/111111',
    'https://www.facebook.com.example.invalid/example/videos/333333/',
  )]) {
    const { impl } = fakeFetch([[STORY_EMBED, html]]);
    const [card] = await buildCards(STORY_URL, { fetchImpl: impl });

    assert.ok(card);
    assert.equal(card.video, undefined);
    assert.deepEqual(card.files, []);
    assert.deepEqual(card.embeds[0].image, { url: 'https://scontent.example.invalid/picture.jpg' });
  }
  assert.deepEqual(await downloads(), []);
});

test('a video story keeps its still when the download fails', async (t) => {
  const downloads = await recordStoryDownloads(t);
  const { impl, calls } = fakeFetch([[STORY_EMBED, STORY_VIDEO]]);
  const [card] = await buildCards(STORY_URL, { fetchImpl: impl });

  assert.ok(card);
  assert.equal(card.video, undefined);
  assert.deepEqual(card.files, []);
  assert.equal(card.embeds[0].description, 'Example video caption.');
  assert.deepEqual(card.embeds[0].image, { url: 'https://scontent.example.invalid/poster.jpg' });
  assert.deepEqual(await downloads(), [STORY_URL]);
  assert.deepEqual(calls.map(({ url }) => url), [
    `${STORY_EMBED}?href=${encodeURIComponent(STORY_URL)}&show_text=true`,
  ]);
});

test('Facebook card retries once on an unexpected response', async () => {
  const calls: string[] = [];
  const { impl } = fakeFetch([
    ['https://www.facebook.com/plugins/post.php', FACEBOOK_REEL],
  ]);
  // First answer is an interstitial, second is the real page.
  const flaky = async (url: string, init?: RequestInit) => {
    calls.push(url);
    if (calls.length === 1) return new Response('<html>checkpoint</html>', { status: 200 });
    return impl(url, init);
  };

  const [card] = await buildCards('https://www.facebook.com/reel/1543457311150597/', {
    fetchImpl: flaky as typeof fetch,
  });

  assert.ok(card, 'the retry must recover');
  assert.equal(
    calls.filter((url) => url.startsWith('https://www.facebook.com/plugins/')).length,
    2,
  );
});

test('Facebook card does not retry a post that refuses embedding', async () => {
  const refused = '<html><body>Postingan Facebook ini tidak tersedia lagi.</body></html>';
  const { impl, calls } = fakeFetch([['https://www.facebook.com/plugins/post.php', refused]]);

  const cards = await buildCards('https://www.facebook.com/reel/1543457311150597/', {
    fetchImpl: impl,
  });

  assert.deepEqual(cards, []);
  const pluginCalls = calls.filter(({ url }) => url.startsWith('https://www.facebook.com/plugins/'));
  assert.equal(pluginCalls.length, 1, 'a refusal is final, not a hiccup');
});

// Facebed serves a post's OpenGraph tags to a crawler where Facebook serves a
// login wall. It is read for its tags only; the message keeps the Facebook URL.
const FACEBED_POST = `<html><head>
<meta property="og:title" content="Videogame screenshots out of context"/>
<meta property="og:description" content=""/>
<meta property="og:url" content="https://www.facebook.com/Videogamesoutofcontext/posts/1603794385111948"/>
<meta property="og:image" content="https://scontent.fhan5-10.fna.fbcdn.net/v/t39.99422-6/886082637_1679750246913158_n.jpg"/>
</head><body></body></html>`;

test('a post the plugin refuses is carded from facebed instead', async () => {
  const refused = '<html><body>Postingan Facebook ini tidak tersedia lagi.</body></html>';
  const { impl, calls } = fakeFetch([
    ['https://www.facebook.com/plugins/post.php', refused],
    ['https://www.facebed.com/', FACEBED_POST],
  ]);

  const [card] = await buildCards(
    'https://www.facebook.com/100064442061829/posts/1603794385111948/',
    { fetchImpl: impl },
  );

  assert.ok(card);
  assert.equal(card.embeds.length, 1);
  assert.equal(card.embeds[0].author!.name, 'Videogame screenshots out of context');
  assert.equal(
    card.embeds[0].image!.url,
    'https://scontent.fhan5-10.fna.fbcdn.net/v/t39.99422-6/886082637_1679750246913158_n.jpg',
  );
  assert.equal(card.embeds[0].url, 'https://www.facebook.com/100064442061829/posts/1603794385111948/');
  assert.ok(
    calls.some(({ url }) => url.startsWith('https://www.facebed.com/')),
    'the mirror was asked',
  );
});

test('a facebed card shows every picture the mirror names', async () => {
  const twoPictures = FACEBED_POST.replace(
    '</head>',
    '<meta property="og:image" content="https://scontent.fhan5-10.fna.fbcdn.net/v/t39.99422-6/886082638_2_n.jpg"/></head>',
  );
  const { impl } = fakeFetch([
    ['https://www.facebook.com/plugins/post.php', '<html>tidak tersedia lagi</html>'],
    ['https://www.facebed.com/', twoPictures],
  ]);

  const [card] = await buildCards('https://www.facebook.com/100064442061829/posts/1603794385111948/', {
    fetchImpl: impl,
  });

  assert.ok(card);
  assert.deepEqual(
    card.embeds.map((embed) => embed.image!.url.split('/').pop()),
    ['886082637_1679750246913158_n.jpg', '886082638_2_n.jpg'],
  );
});

const FACEBED_REEL = `<html><head>
<meta property="og:title" content="Diarycoffee Jktt"/>
<meta property="og:description" content="Baru tau di dekat Jakarta ada tempat seseru ini"/>
<meta property="og:url" content="https://www.facebook.com/diarycoffeejkt/reel/2241600476763618"/>
<meta property="og:image" content="https://scontent.fhan5-11.fna.fbcdn.net/v/t15.5256-10/thumb.jpg"/>
<meta property="og:video" content="https://video.fhan5-11.fna.fbcdn.net/o1/v/t2/f2/m412/reel.mp4"/>
</head></html>`;

const VIDEO_MP4 = () =>
  new Response(Buffer.alloc(2048), { status: 200, headers: { 'content-type': 'video/mp4' } });

/** The plugin page is refused, so the mirror is the only source. */
const reelRoutes = (video: Response): [string, unknown][] => [
  ['https://www.facebook.com/plugins/post.php', '<html>tidak tersedia lagi</html>'],
  ['https://www.facebed.com/', FACEBED_REEL],
  ['https://video.fhan5-11.fna.fbcdn.net/', video],
];

test('a facebed reel is attached when the file fits', async () => {
  const { impl } = fakeFetch(reelRoutes(VIDEO_MP4()));

  const [card] = await buildCards('https://www.facebook.com/reel/2241600476763618/', {
    fetchImpl: impl,
  });

  assert.equal(card.files.length, 1);
  assert.equal(card.followUp, undefined);
  assert.equal(card.embeds[0].author!.name, 'Diarycoffee Jktt');
  assert.equal(card.embeds[0].description, 'Baru tau di dekat Jakarta ada tempat seseru ini');
  assert.equal(card.embeds[0].image, undefined, 'the player brings its own frame');
});

test('a facebed reel past the budget hands the link to the mirror page', async () => {
  const tooBig = () =>
    new Response('x', {
      status: 200,
      headers: { 'content-type': 'video/mp4', 'content-length': '24531746' },
    });
  const { impl } = fakeFetch(reelRoutes(tooBig()));

  const [card] = await buildCards('https://www.facebook.com/reel/2241600476763618/', {
    fetchImpl: impl,
  });

  assert.equal(card.files.length, 0);
  assert.deepEqual(card.embeds, []);
  // The CDN URL produced no embed when posted alone; the page does, so it
  // becomes the link that Discord unfurls.
  assert.equal(card.url, 'https://www.facebed.com/reel/2241600476763618/');
  assert.equal(card.video, 'unfurl');
});

test('a facebed login wall is still no card', async () => {
  const refused = '<html><body>tidak tersedia lagi</body></html>';
  const wall = `<html><head>
<meta property="og:title" content="Log in or sign up to view"/>
<meta property="og:description" content="See posts, photos and more on Facebook."/>
</head></html>`;
  const { impl } = fakeFetch([
    ['https://www.facebook.com/plugins/post.php', refused],
    ['https://www.facebed.com/', wall],
  ]);

  const cards = await buildCards('https://www.facebook.com/reel/1543457311150597/', {
    fetchImpl: impl,
  });
  assert.deepEqual(cards, []);
});

test('a post that comes back as a page feed is still carded', async () => {
  const { impl } = fakeFetch([['https://www.facebook.com/plugins/post.php', FACEBOOK_FEED]]);
  const [card] = await buildCards(
    'https://www.facebook.com/100064442061829/posts/1603794385111948/',
    { fetchImpl: impl },
  );

  assert.ok(card);
  assert.equal(card.embeds.length, 1);
  // The feed layout has no post_message; the name is only in the avatar aria-label.
  assert.equal(card.embeds[0].author!.name, 'Videogame screenshots out of context');
  assert.equal(card.embeds[0].author!.url, 'https://www.facebook.com/Videogamesoutofcontext');
  assert.ok(card.embeds[0].image!.url.includes('/t39.30808-6/'), 'the post picture');
  assert.ok(!card.embeds[0].image!.url.includes('/t39.30808-1/'), 'not the avatar');
  assert.equal(card.embeds[0].footer!.text, 'Facebook');
});

test('a text-image post is read once, not from both layers', async () => {
  // A text-image post repeats its words: the visible span is aria-hidden, the
  // overlay under it carries the same text for a screen reader.
  const sentence = 'Kalau kalian datang ke pemakaman saya, saya gak akan datang ke pemakaman kalian!';
  const page = `<html><body>
<div data-testid="post_message"><div>
<span aria-hidden="true" class="_4a6n _a5_">${sentence}</span>
<span class="_5z6m"><span class="_4a6n">${sentence}</span></span>
</div></div>
<img role="img" aria-label="Fauzul Rizal" src="https://scontent.example/avatar.jpg">
<a href="/fauzul.rizal/posts/29906301288996012/">permalink</a>
</body></html>`;
  const { impl } = fakeFetch([['https://www.facebook.com/plugins/post.php', page]]);
  const [card] = await buildCards('https://www.facebook.com/100001286044418/posts/29906301288996012/', {
    fetchImpl: impl,
  });

  const embed = card!.embeds[0]!;
  assert.equal(embed.description, sentence, 'the sentence appears once');
  assert.equal(embed.author!.name, 'Fauzul Rizal');
});

test('a feed showing a different post is not carded', async () => {
  const other = FACEBOOK_FEED.replace('1603794385111948', '9999999999999999');
  const { impl } = fakeFetch([['https://www.facebook.com/plugins/post.php', other]]);
  const cards = await buildCards(
    'https://www.facebook.com/100064442061829/posts/1603794385111948/',
    { fetchImpl: impl },
  );
  assert.deepEqual(cards, [], 'the id in the widget must be the one requested');
});

test('a video Facebook will not play still gets a card naming its owner', async () => {
  const { impl } = fakeFetch([['https://www.facebook.com/plugins/post.php', FACEBOOK_BLOCKED]]);
  const [card] = await buildCards('https://www.facebook.com/reel/1473617888008342', {
    fetchImpl: impl,
  });

  assert.ok(card, 'Discord shows only "Log in or sign up to view" for this link');
  const embed = card.embeds[0];
  assert.equal(embed.author!.name, 'Know Your Meme Indonesia - Unofficial');
  assert.equal(embed.image, undefined, 'there is no media to show');
  assert.match(embed.description!, /not logged in/);
  assert.equal(embed.footer!.text, 'Facebook');
});

test('an attached video drops the login-wall sentence', async () => {
  // A yt-dlp stand-in on PATH: write one byte where `-o` points.
  const dir = await mkdtemp(join(tmpdir(), 'cleanlink-test-'));
  await writeFile(
    join(dir, 'yt-dlp'),
    '#!/bin/sh\nout=\nwhile [ $# -gt 0 ]; do if [ "$1" = "-o" ]; then out="$2"; shift 2; else shift; fi; done\nprintf x > "$out"\n',
    { mode: 0o755 },
  );
  const path = process.env.PATH;
  process.env.PATH = `${dir}:${path}`;
  try {
    const { impl } = fakeFetch([['https://www.facebook.com/plugins/post.php', FACEBOOK_BLOCKED]]);
    const [card] = await buildCards('https://www.facebook.com/reel/1473617888008342', {
      fetchImpl: impl,
    });

    assert.ok(card);
    assert.equal(card.files.length, 1, 'yt-dlp reached the file');
    assert.equal(card.video, 'attached');
    // The blocked layout is only what the page said before the file arrived.
    assert.equal(card.embeds[0].description, undefined, 'no login-wall sentence next to a playing video');
    assert.equal(card.embeds[0].author!.name, 'Know Your Meme Indonesia - Unofficial');
  } finally {
    process.env.PATH = path;
    await rm(dir, { recursive: true, force: true });
  }
});

test('Facebook card is skipped for a post that forbids embedding', async () => {
  const blocked = '<html><body><h2>Postingan Facebook ini tidak tersedia lagi.</h2></body></html>';
  const { impl } = fakeFetch([['https://www.facebook.com/plugins/post.php', blocked]]);
  const cards = await buildCards('https://www.facebook.com/NASA/posts/pfbid02uH6kjwWSmyXozUDNbPndAcJBZXU3b5P8kQJdWi3ShU75f7nooWuirXdHAgKLqvggl', {
    fetchImpl: impl,
  });
  assert.deepEqual(cards, []);
});

test('Facebook card reads a public group post from the page itself', async () => {
  const GROUP_HTML = fixtureText('facebook-group.html');
  const url = 'https://www.facebook.com/groups/gocarbandungdriver/permalink/2394478257624763/';
  // The iframe says "Unavailable" for a group post, so it is never asked. The
  // mirror is asked for the other pictures; here it fails, so the page's own
  // picture stays.
  const { impl, calls } = fakeFetch([[url, GROUP_HTML]]);
  const [card] = await buildCards(url, { fetchImpl: impl });

  assert.ok(card);
  assert.ok(calls.some((call) => call.url === url));
  assert.ok(!calls.some((call) => call.url.startsWith('https://www.facebook.com/plugins/')));
  assert.equal(card.embeds.length, 1);
  const embed = card.embeds[0];
  assert.equal(embed.author!.name, 'GOCAR BANDUNG DRIVER');
  assert.equal(embed.author!.url, 'https://www.facebook.com/groups/gocarbandungdriver/');
  assert.equal(embed.description, 'Naon eta eui di mekarwangi. Meni edan gitu🤣');
  assert.ok(embed.image!.url.startsWith('https://scontent.'));
  assert.equal(embed.footer!.text, 'Facebook');
});

test('a group post shows every picture the mirror names', async () => {
  // Measured 2026-11-16: the group page names one og:image for a post with
  // two pictures; facebed names both, in post order.
  const url = 'https://www.facebook.com/groups/programmerhandal/permalink/1804788450744330/';
  const { impl } = fakeFetch([
    [url, fixtureText('facebook-group-album.html')],
    ['https://www.facebed.com/', fixtureText('facebed-group-album.html')],
  ]);
  const [card] = await buildCards(url, { fetchImpl: impl });

  assert.ok(card);
  assert.deepEqual(
    card.embeds.map((embed) => /\/(\d+)_\d+_\d+_n\.jpg/.exec(embed.image!.url)?.[1]),
    ['905989849', '903504006'],
  );
  // The text and the author are the group page's: the mirror's title names the
  // poster and the group in one string.
  assert.equal(card.embeds[0].author!.name, 'Ingin Menjadi Programmer Handal, Namun Enggan Ngoding');
  assert.equal(card.embeds[0].description, '"terlalu ribet, kaya gitu masuknya fitur premium" 🗿');
});

test('a walled group post is carded from the one mirror answer', async () => {
  // The group page shows the login wall, and the iframe says "Unavailable".
  // The mirror, asked at the start of the group path, is the only source left:
  // asking it a second time would spend another budget on the same answer.
  const wall = `<html><head><meta property="og:title" content="Log in or sign up to view"/></head></html>`;
  const url = 'https://www.facebook.com/groups/programmerhandal/permalink/1804788450744330/';
  const { impl, calls } = fakeFetch([
    [url, wall],
    ['https://www.facebook.com/plugins/post.php', '<html>tidak tersedia lagi</html>'],
    ['https://www.facebed.com/', fixtureText('facebed-group-album.html')],
  ]);

  const [card] = await buildCards(url, { fetchImpl: impl });

  assert.ok(card);
  assert.equal(
    calls.filter((call) => call.url.startsWith('https://www.facebed.com/')).length,
    1,
    'the mirror is asked once',
  );
  assert.deepEqual(
    card.embeds.map((embed) => /\/(\d+)_\d+_\d+_n\.jpg/.exec(embed.image!.url)?.[1]),
    ['905989849', '903504006'],
  );
});

test('Facebook card matches a group post by permalink or by posts path', async () => {
  const GROUP_HTML = fixtureText('facebook-group.html');
  for (const url of [
    'https://www.facebook.com/groups/gocarbandungdriver/permalink/2394478257624763/',
    'https://www.facebook.com/groups/gocarbandungdriver/posts/2394478257624763/',
  ]) {
    const { impl } = fakeFetch([[url, GROUP_HTML]]);
    const [card] = await buildCards(url, { fetchImpl: impl });
    assert.ok(card, url);
  }
});

test('a single cut-down rendition is replaced by the upload', async () => {
  // What a story.php post answers: text in the iframe, one picture at 370x247,
  // and the upload named only on the page a crawler gets, behind a `ctp` crop.
  const story = 'https://www.facebook.com/story.php?story_fbid=1150625327544212&id=100077902655783';
  const iframe = `<div data-testid="post_message"><div>Zeta</div></div>
    <img src="https://scontent.fpku7-1.fna.fbcdn.net/v/t39.30808-1/891898329_1_n.jpg?stp=dst-jpg_s40x40_tt6" alt="" aria-label="Kang Aldi" role="img" />
    <img src="https://scontent.fpku7-1.fna.fbcdn.net/v/t39.30808-6/895552032_2_n.jpg?stp=dst-jpg_p370x247_tt6&amp;oh=abc&amp;oe=6AF75D70" />`;
  const crawler = `<meta property="og:image" content="https://scontent.fpku7-1.fna.fbcdn.net/v/t39.30808-6/895552032_2_n.jpg?stp=dst-jpg_tt6&amp;cstp=mx1523x2048&amp;ctp=p600x600&amp;_nc_ht=scontent.fpku7-1.fna&amp;oh=def" />`;

  const { impl, calls } = fakeFetch([
    ['https://www.facebook.com/plugins/post.php', iframe],
    [story, crawler],
  ]);
  const [card] = await buildCards(story, { fetchImpl: impl });

  assert.equal(calls.length, 2, 'the iframe, then the post page for the upload');
  assert.equal(calls[1]!.headers['user-agent'], 'Mozilla/5.0 (compatible; Discordbot/2.0; +https://discordapp.com)');
  const image = new URL(card!.embeds[0]!.image!.url);
  assert.ok(!image.searchParams.has('ctp'), 'the crop parameter is gone');
  assert.equal(image.searchParams.get('cstp'), 'mx1523x2048', 'the original size is kept');
  // A story.php address names no handle; the owner's id does.
  assert.equal(card!.embeds[0]!.author!.url, 'https://www.facebook.com/profile.php?id=100077902655783');
});
