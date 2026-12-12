import assert from 'node:assert/strict';
import test from 'node:test';
import { cleanMessage, cleanUrl, extractUrls, handlesAny, ruleFor } from '../src/clean.ts';

/** Minimal fetch stand-in: returns a 302 when a route matches, else a 200. */
function stubFetch(routes: Record<string, string> = {}) {
  const calls: string[] = [];
  const requests: (RequestInit & { headers: Record<string, string> })[] = [];
  const impl = async (url: string, options: RequestInit = {}) => {
    calls.push(url);
    requests.push(options as RequestInit & { headers: Record<string, string> });
    const location = routes[url];
    return {
      status: location ? 302 : 200,
      headers: new Headers(location ? { location } : {}),
      body: null,
    };
  };
  impl.calls = calls;
  impl.requests = requests;
  return impl as unknown as typeof fetch & { calls: string[]; requests: (RequestInit & { headers: Record<string, string> })[] };
}

test('extractUrls finds links and trims trailing punctuation', () => {
  assert.deepEqual(extractUrls('look: https://youtu.be/abc?si=1, nice.'), [
    'https://youtu.be/abc?si=1',
  ]);
  assert.deepEqual(extractUrls('<https://youtu.be/abc>'), ['https://youtu.be/abc']);
  // Discord's spoiler markup hides a link on purpose, so it is not a link the
  // bot may clean or card: revealing it back would undo the spoiler.
  assert.deepEqual(extractUrls('||https://youtu.be/abc||'), []);
  assert.deepEqual(extractUrls('||https://youtu.be/abc|| and https://youtu.be/xyz'), ['https://youtu.be/xyz']);
  // A stray pipe is punctuation, not a spoiler.
  assert.deepEqual(extractUrls('https://youtu.be/abc||'), ['https://youtu.be/abc']);
  assert.deepEqual(extractUrls('no links here'), []);
  assert.deepEqual(extractUrls(undefined), []);
});

test('foreign links do not spend the five-link cap', async () => {
  const foreign = Array.from({ length: 5 }, (_, index) => `https://example.com/${index}`);
  const text = [...foreign, 'https://www.youtube.com/watch?v=dQw4w9WgXcQ&si=abc'].join(' ');

  // The foreign links have no rule, so they are not candidates: the tracker
  // link after them is still cleaned, and the message is not left unanswered.
  assert.deepEqual(await cleanMessage(text), [
    { from: 'https://www.youtube.com/watch?v=dQw4w9WgXcQ&si=abc', to: 'https://www.youtube.com/watch?v=dQw4w9WgXcQ' },
  ]);
});

test('a transient resolution failure is retried once', async () => {
  let attempts = 0;
  const fetchImpl = async () => {
    attempts += 1;
    // First call times out, which used to mean a silent drop.
    if (attempts === 1) throw new Error('The operation was aborted due to timeout');
    return {
      status: 302,
      headers: new Headers({ location: 'https://www.threads.com/@a/post/b' }),
      body: null,
    };
  };

  const cleaned = await cleanMessage('https://www.threads.com/share/abc', { fetchImpl: fetchImpl as unknown as typeof fetch });
  assert.deepEqual(cleaned, [
    {
      from: 'https://www.threads.com/share/abc',
      to: 'https://www.threads.com/@a/post/b',
    },
  ]);
  assert.equal(attempts, 2);
});

test('a redd.it short link resolves to the post', async () => {
  const fetchImpl = stubFetch({ 'https://redd.it/1xu1rxj': 'https://www.reddit.com/comments/1xu1rxj' });

  assert.equal(await cleanUrl('https://redd.it/1xu1rxj', { fetchImpl }), 'https://www.reddit.com/comments/1xu1rxj');
});

test('a YouTube watch link keeps only the video id', async () => {
  const fetchImpl = stubFetch();
  const cases = [
    [
      'https://www.youtube.com/watch?v=O_tWg-56evA&list=RDO_tWg-56evA&start_radio=1',
      'https://www.youtube.com/watch?v=O_tWg-56evA',
    ],
    [
      'https://www.youtube.com/watch?v=O_tWg-56evA&si=abc&feature=share&pp=ygU',
      'https://www.youtube.com/watch?v=O_tWg-56evA',
    ],
    [
      'https://music.youtube.com/watch?v=O_tWg-56evA&list=RDAMVM',
      'https://music.youtube.com/watch?v=O_tWg-56evA',
    ],
  ];
  for (const [from, to] of cases) {
    assert.equal(await cleanUrl(from, { fetchImpl }), to, from);
  }
});

test('YouTube paths that are not watch links keep their parameters', async () => {
  const fetchImpl = stubFetch();
  // Nothing to strip on either: a search and a playlist are not a permalink,
  // and `v` is not a parameter they use.
  assert.equal(
    await cleanUrl('https://www.youtube.com/results?search_query=cats', { fetchImpl }),
    null,
  );
  assert.equal(await cleanUrl('https://www.youtube.com/playlist?list=PL123', { fetchImpl }), null);
  // A short link already carries the id in the path.
  assert.equal(
    await cleanUrl('https://youtu.be/O_tWg-56evA?si=abc', { fetchImpl }),
    'https://youtu.be/O_tWg-56evA',
  );
});

test('handlesAny is true only for a link a rule owns', () => {
  assert.equal(handlesAny('see https://youtu.be/abc?si=1'), true);
  assert.equal(handlesAny('https://vm.tiktok.com/ZMabc'), true);
  assert.equal(handlesAny('https://example.com/a?utm_source=x'), false);
  assert.equal(handlesAny('no links at all'), false);
  assert.equal(handlesAny(''), false);
});

test('ruleFor matches subdomains but not lookalike hosts', () => {
  assert.equal(ruleFor(new URL('https://www.threads.com/@a/post/b'))!.id, 'threads');
  assert.equal(ruleFor(new URL('https://vm.tiktok.com/abc'))!.id, 'tiktok');
  assert.equal(ruleFor(new URL('https://notthreads.com/@a/post/b')), null);
});

test('strips tracking params from a plain (non-share) link', async () => {
  const fetchImpl = stubFetch();
  assert.equal(
    await cleanUrl('https://youtu.be/dQw4w9WgXcQ?si=abc123', { fetchImpl }),
    'https://youtu.be/dQw4w9WgXcQ',
  );
  assert.equal(
    await cleanUrl('https://www.threads.com/@a/post/b?xmt=xyz&slof=1', { fetchImpl }),
    'https://www.threads.com/@a/post/b',
  );
  assert.equal(fetchImpl.calls.length, 0, 'no redirect hop should be needed');
});

test('resolves an opaque Threads share link, then strips params', async () => {
  const share = 'https://www.threads.com/share/BAbCdEfGhI';
  const fetchImpl = stubFetch({
    [share]:
      'https://www.threads.com/@phodhipo/post/DfPOscPD6UR?xmt=AQFakeXm&slof=1',
  });

  assert.equal(
    await cleanUrl(share, { fetchImpl }),
    'https://www.threads.com/@phodhipo/post/DfPOscPD6UR',
  );
  assert.equal(fetchImpl.calls.length, 1, 'should stop once past the share path');
});

test('resolves shortener hosts', async () => {
  const tiktok = 'https://vm.tiktok.com/ZMabc123';
  const fetchImpl = stubFetch({
    [tiktok]:
      'https://www.tiktok.com/@user/video/7300000000000000000?is_from_webapp=1&sender_device=pc',
  });

  assert.equal(
    await cleanUrl(tiktok, { fetchImpl }),
    'https://www.tiktok.com/@user/video/7300000000000000000',
  );
});

test('resolves a share link whose target also carries tracking params', async () => {
  const share = 'https://www.facebook.com/share/1AbCdEfGhI/';
  const fetchImpl = stubFetch({
    [share]:
      'https://www.facebook.com/1800373075/posts/10227878451145593/?rdid=abc&utm_source=share',
  });

  assert.equal(
    await cleanUrl(share, { fetchImpl }),
    'https://www.facebook.com/1800373075/posts/10227878451145593/',
  );
});

test('never requests a redirect target outside the allowlist', async () => {
  const share = 'https://fb.watch/AbCdEfG';
  const target = 'https://example.com/some/page';
  const fetchImpl = stubFetch({ [share]: target });

  assert.equal(await cleanUrl(share, { fetchImpl }), target);
  assert.deepEqual(fetchImpl.calls, [share], 'target host must not be fetched');
});

test('ignores hosts it does not handle', async () => {
  const fetchImpl = stubFetch();
  assert.equal(await cleanUrl('https://example.com/a?utm_source=x', { fetchImpl }), null);
  assert.equal(fetchImpl.calls.length, 0);
});

test('returns null when nothing would change', async () => {
  const fetchImpl = stubFetch();
  assert.equal(await cleanUrl('https://youtu.be/dQw4w9WgXcQ', { fetchImpl }), null);
  assert.equal(await cleanUrl('https://www.threads.com/@a/post/b', { fetchImpl }), null);
});

test('survives a failing resolution by returning null', async () => {
  const fetchImpl = async () => {
    throw new Error('network down');
  };

  assert.equal(await cleanUrl('https://www.threads.com/share/BAbCdEfGhI', { fetchImpl }), null);
});

test('a 200 answer without a Location header is left alone', async () => {
  const fetchImpl = stubFetch();
  assert.equal(await cleanUrl('https://www.threads.com/share/BAbCdEfGhI', { fetchImpl }), null);
  assert.equal(fetchImpl.calls.length, 1);
});

test('picks the user agent each site expects', async () => {
  // The bare prefix is what these sites redirect. A browser string gets a
  // JavaScript shell from Threads and a 400 from Facebook.
  const threads = stubFetch();
  await cleanUrl('https://www.threads.com/share/BAbCdEfGhI', { fetchImpl: threads });
  assert.equal(threads.requests[0].headers['user-agent'], 'Mozilla/5.0');
  assert.equal(threads.requests[0].redirect, 'manual');

  const facebook = stubFetch();
  await cleanUrl('https://www.facebook.com/share/1AbCdEfGhI/', { fetchImpl: facebook });
  assert.equal(facebook.requests[0].headers['user-agent'], 'Mozilla/5.0');
});

test('rejects shortener redirects that fell back to a front page', async () => {
  const cases = [
    ['https://fb.watch/bogus000', 'https://www.facebook.com/watch/'],
    ['https://vm.tiktok.com/bogus000', 'https://www.tiktok.com/?_r=1'],
  ];

  for (const [input, location] of cases) {
    const fetchImpl = stubFetch({ [input]: location });
    assert.equal(await cleanUrl(input, { fetchImpl }), null, input);
  }
});

test('still resolves a shortener that lands on a real target', async () => {
  const watch = 'https://fb.watch/AbCdEfG';
  const fetchImpl = stubFetch({
    [watch]: 'https://www.facebook.com/watch/?v=123456789',
  });

  assert.equal(
    await cleanUrl(watch, { fetchImpl }),
    'https://www.facebook.com/watch/?v=123456789',
  );
});

test('cleanMessage deduplicates and reports only changed links', async () => {
  const fetchImpl = stubFetch();
  const cleaned = await cleanMessage(
    'https://youtu.be/a?si=1 https://youtu.be/a?si=1 https://x.com/u/status/1?s=20',
    { fetchImpl },
  );

  assert.deepEqual(cleaned, [
    { from: 'https://youtu.be/a?si=1', to: 'https://youtu.be/a' },
    { from: 'https://x.com/u/status/1?s=20', to: 'https://x.com/u/status/1' },
  ]);
});

test('scheme, host and path segments match regardless of case', async () => {
  const threads = 'https://www.threads.com/SHARE/BAbCdEfGhI';
  const fetchImpl = stubFetch({ [threads]: 'https://www.threads.com/@u/post/ABC123' });

  assert.equal(
    await cleanUrl('HTTPS://WWW.Threads.COM/SHARE/BAbCdEfGhI', { fetchImpl }),
    'https://www.threads.com/@u/post/ABC123',
  );

  // The parameter name is matched case-insensitively too: `?SI=` is the same
  // tracker as `?si=`.
  assert.equal(
    await cleanUrl('https://youtu.be/O_tWg-56evA?SI=tracker', { fetchImpl: stubFetch() }),
    'https://youtu.be/O_tWg-56evA',
  );
});

test('de-duplication keeps links whose path differs only by case', async () => {
  const fetchImpl = stubFetch();
  const cleaned = await cleanMessage(
    'https://youtu.be/AbCdEfGhIjK?si=1 https://youtu.be/abcdefghijk?si=1',
    { fetchImpl },
  );

  assert.deepEqual(cleaned, [
    { from: 'https://youtu.be/AbCdEfGhIjK?si=1', to: 'https://youtu.be/AbCdEfGhIjK' },
    { from: 'https://youtu.be/abcdefghijk?si=1', to: 'https://youtu.be/abcdefghijk' },
  ]);
});

test('cleanMessage caps the number of links it works on', async () => {
  const fetchImpl = stubFetch();
  const text = Array.from({ length: 8 }, (_, i) => `https://youtu.be/v${i}?si=x`).join(' ');

  assert.equal((await cleanMessage(text, { fetchImpl })).length, 5);
});

test('cleanMessage stays silent when no link is handled', async () => {
  const fetchImpl = stubFetch();
  assert.deepEqual(await cleanMessage('hello there', { fetchImpl }), []);
});

test('drops the X per-share token but keeps nothing else', async () => {
  const fetchImpl = stubFetch();
  assert.equal(
    await cleanUrl('https://x.com/user/status/123?s=20&t=AbCdEf', { fetchImpl }),
    'https://x.com/user/status/123',
  );
});

test('drops the fixupx language tail, which x.com answers with 404', async () => {
  const fetchImpl = stubFetch();
  // `?en` is a request the card reads before the query is dropped; the path
  // form has no meaning on x.com at all (404 for any two-letter tail,
  // measured 2026-11-18).
  assert.equal(
    await cleanUrl('https://x.com/user/status/123/en', { fetchImpl }),
    'https://x.com/user/status/123',
  );
  assert.equal(
    await cleanUrl('https://x.com/user/status/123/en?s=20', { fetchImpl }),
    'https://x.com/user/status/123',
  );
  // A photo index is a real segment and stays, as does anything longer.
  assert.equal(await cleanUrl('https://x.com/user/status/123/photo/1', { fetchImpl }), null);
  assert.equal(await cleanUrl('https://x.com/user/status/123/analytics', { fetchImpl }), null);
});

// Fixtures below are real links, with the exact redirect targets observed live.

test('real link: Instagram share tokens mdxt/psln', async () => {
  const fetchImpl = stubFetch();

  assert.equal(
    await cleanUrl('https://www.instagram.com/reel/DfB2tfoPyrY/?mdxt=ZmFrZW1keHQwMDAw', {
      fetchImpl,
    }),
    'https://www.instagram.com/reel/DfB2tfoPyrY/',
  );
  assert.equal(
    await cleanUrl('https://www.instagram.com/p/DfG4ZQcM3vW/?psln=ZmFrZXBzbG4wMDAw', {
      fetchImpl,
    }),
    'https://www.instagram.com/p/DfG4ZQcM3vW/',
  );
  assert.equal(fetchImpl.calls.length, 0, 'post links need no resolution');
});

test('real link: vt.tiktok.com short link keeps the video, drops _t', async () => {
  const short = 'https://vt.tiktok.com/ZSFake000/';
  const fetchImpl = stubFetch({
    [short]:
      'https://www.tiktok.com/@akunnyaceell/video/7695007813038394645?_t=ZS-FakeShareTok',
  });

  assert.equal(
    await cleanUrl(short, { fetchImpl }),
    'https://www.tiktok.com/@akunnyaceell/video/7695007813038394645',
  );
});

test('real link: facebook /share/ unwraps to the post, drops rdid/share_url', async () => {
  const share = 'https://www.facebook.com/share/1AbCdEfGhI/';
  const fetchImpl = stubFetch({
    [share]:
      'https://www.facebook.com/1800373075/posts/10227878451145593/?rdid=FakeRdid00000000&share_url=https%3A%2F%2Fwww.facebook.com%2Fshare%2F1AbCdEfGhI%2F',
  });

  assert.equal(
    await cleanUrl(share, { fetchImpl }),
    'https://www.facebook.com/1800373075/posts/10227878451145593/',
  );
});

test('facebook resolves with the generic UA, like Threads', async () => {
  const share = 'https://www.facebook.com/share/1AbCdEfGhI/';
  const fetchImpl = stubFetch({
    [share]: 'https://www.facebook.com/1800373075/posts/10227878451145593/',
  });

  await cleanUrl(share, { fetchImpl });
  assert.equal(fetchImpl.requests[0].headers['user-agent'], 'Mozilla/5.0');
});

test('drops unknown tokens on permalinks but leaves other URL shapes alone', async () => {
  const fetchImpl = stubFetch();

  // The `a=` token was invented after the rule table was written.
  assert.equal(
    await cleanUrl(
      'https://x.com/vxunderground/status/2117656394396778956?a=FakeShareToken000000&s=20',
      { fetchImpl },
    ),
    'https://x.com/vxunderground/status/2117656394396778956',
  );

  assert.equal(
    await cleanUrl('https://www.instagram.com/p/DfG4ZQcM3vW/?never_seen=1', { fetchImpl }),
    'https://www.instagram.com/p/DfG4ZQcM3vW/',
  );

  // story.php and permalink.php name the post in the query: keep story_fbid
  // and id, drop the rest - including post_id, which only repeats them.
  for (const page of ['story', 'permalink']) {
    assert.equal(
      await cleanUrl(
        `https://www.facebook.com/${page}.php?story_fbid=122208791906443837&id=61563315113050&post_id=61563315113050_122208791906443837&rdid=x`,
        { fetchImpl },
      ),
      `https://www.facebook.com/${page}.php?story_fbid=122208791906443837&id=61563315113050`,
    );
  }

  // A search URL must keep its parameters, so this is not ours to touch.
  assert.equal(
    await cleanUrl('https://x.com/search?q=malware&src=typed_query', { fetchImpl }),
    null,
  );
  assert.equal(
    await cleanUrl('https://www.youtube.com/watch?v=dQw4w9WgXcQ', { fetchImpl }),
    null,
  );
});

// The b23.tv target below is the real one (2026-12-12), share tokens included.
const B23_TARGET =
  'https://www.bilibili.com/id/video/BV1UCkbz9ECD?buvid=XU1B9FA1B630C069EB64181845A905F88CD2C&from_spmid=tm.recommend.0.0&is_story_h5=false&mid=p8THSMeY0GgrIAAgBIdhZX8FTQ%2FSZMtL1rElX6M3iMo%3D&p=1&plat_id=116&share_from=ugc&share_medium=android_i&share_plat=android&share_session_id=cd2dc6a6-e3f6-43d9-952c-f6414bf2e92f&share_source=COPY&share_tag=s_i&spmid=united.player-video-detail.0.0&timestamp=1797078622&unique_k=XFJJPJ0&up_id=3493272471210100';

test('real link: b23.tv resolves to the video and drops every share token', async () => {
  const fetchImpl = stubFetch({ 'https://b23.tv/XFJJPJ0': B23_TARGET });

  // `/id/` is a locale prefix that `/video/<id>` serves without, and `p=1`
  // names the first part, which the bare link plays anyway.
  assert.equal(await cleanUrl('https://b23.tv/XFJJPJ0', { fetchImpl }), 'https://www.bilibili.com/video/BV1UCkbz9ECD');
});

test('real link: an fxbilibili link resolves through b23.tv to the video', async () => {
  const fetchImpl = stubFetch({
    // fxbilibili sends everyone but Discord's crawler to the source.
    'https://fxbilibili.seria.moe/b23/XFJJPJ0': 'https://b23.tv/XFJJPJ0',
    'https://b23.tv/XFJJPJ0': B23_TARGET,
  });

  assert.equal(
    await cleanUrl('https://fxbilibili.seria.moe/b23/XFJJPJ0', { fetchImpl }),
    'https://www.bilibili.com/video/BV1UCkbz9ECD',
  );
});

test('fxbilibili video and post links resolve to their Bilibili pages', async () => {
  const fetchImpl = stubFetch({
    'https://fxbilibili.seria.moe/BV1UCkbz9ECD': 'https://www.bilibili.com/video/BV1UCkbz9ECD',
    'https://fxbilibili.seria.moe/video/BV1UCkbz9ECD': 'https://www.bilibili.com/video/BV1UCkbz9ECD',
    'https://fxbilibili.seria.moe/opus/1275234203928100883': 'https://www.bilibili.com/opus/1275234203928100883',
    'https://fxbilibili.seria.moe/t/1161832131529277458': 'https://t.bilibili.com/1161832131529277458',
  });

  for (const [link, target] of [
    ['https://fxbilibili.seria.moe/BV1UCkbz9ECD', 'https://www.bilibili.com/video/BV1UCkbz9ECD'],
    ['https://fxbilibili.seria.moe/video/BV1UCkbz9ECD', 'https://www.bilibili.com/video/BV1UCkbz9ECD'],
    ['https://fxbilibili.seria.moe/opus/1275234203928100883', 'https://www.bilibili.com/opus/1275234203928100883'],
    ['https://fxbilibili.seria.moe/t/1161832131529277458', 'https://t.bilibili.com/1161832131529277458'],
  ]) {
    assert.equal(await cleanUrl(link!, { fetchImpl }), target);
  }
  // Its front page redirects to GitHub, so it is not a link to resolve.
  assert.equal(await cleanUrl('https://fxbilibili.seria.moe/', { fetchImpl }), null);
  assert.equal(fetchImpl.calls.length, 4);
});

test('real link: bili2233.cn resolves to the post and drops the share tokens', async () => {
  const fetchImpl = stubFetch({
    'https://bili2233.cn/7x1Q3od':
      'https://m.bilibili.com/opus/1275234203928100883?from_spmid=dt.dt.ywh.0&plat_id=186&share_from=dynamic&share_medium=iphone&share_plat=ios&share_session_id=3821ec18-2d44-4b2c-b328-a0f105bdbef6&share_source=COPY&share_tag=s_i&spmid=dt.opus-detail.0.0&timestamp=1795768227&unique_k=7x1Q3od',
  });

  assert.equal(await cleanUrl('https://bili2233.cn/7x1Q3od', { fetchImpl }), 'https://m.bilibili.com/opus/1275234203928100883');
});

test('a Bilibili video link keeps its part and start time, nothing else', async () => {
  const fetchImpl = stubFetch();

  assert.equal(
    await cleanUrl('https://www.bilibili.com/video/BV11pCEzHEA2/?spm_id_from=333.1007.tianma.1-1-1.click&vd_source=0123456789abcdef&p=2&t=30', { fetchImpl }),
    'https://www.bilibili.com/video/BV11pCEzHEA2/?p=2&t=30',
  );
  assert.equal(
    await cleanUrl('https://t.bilibili.com/1161832131529277458?share_source=pc_native&spm_id_from=333.999.0.0', { fetchImpl }),
    'https://t.bilibili.com/1161832131529277458',
  );
  // A search keeps its query.
  assert.equal(await cleanUrl('https://search.bilibili.com/all?keyword=%E5%85%89%E9%81%87', { fetchImpl }), null);
  // The first `p` is the part played: `?p=1&p=2` plays part 1, so dropping
  // `p=1` would change the video.
  assert.equal(
    await cleanUrl('https://www.bilibili.com/video/BV11pCEzHEA2?p=1&p=2&vd_source=0123456789abcdef', { fetchImpl }),
    'https://www.bilibili.com/video/BV11pCEzHEA2?p=1&p=2',
  );
});
