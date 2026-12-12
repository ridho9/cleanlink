// Per-site cleaning rules. Data only — the engine lives in clean.js.
//
// hosts:     base domains. A URL matches if its hostname equals one of these
//            or ends with ".<host>" (so www./m./vm. subdomains match too).
// share:     when the pathname matches, the URL is an opaque share link and
//            must be resolved via its redirect before cleaning.
// shorten:   exact hosts that are pure redirectors (never the final URL).
// drop:      query parameters to remove (regex, tested against the name).
//            Common trackers (utm_*, fbclid, ...) are dropped for every site.
// keepOnly:  a URL shape whose identity is one named parameter, e.g.
//            YouTube's `watch?v=`. Every other parameter is dropped.
// dropAllOn: paths where the whole query is decoration.
// pathRewrite: a path form that means the same page but is not the canonical
//            one. The first group replaces the path.
// defaults:  parameters set to the value the site assumes without them, e.g.
//            Bilibili's `p=1` (the first part of a video). Dropped.
// ua:        optional override of the request user agent. The engine default
//            is the bare "Mozilla/5.0", which is what these sites hand a
//            redirect to.
// failure:   resolved URLs that mean "the code was invalid" rather than a
//            real target. The engine also rejects root/parent-path redirects.
//
// Kept deliberately small: the sites below have been confirmed against real
// links. Reddit, Spotify and Google were dropped until someone checks them
// with a live link each.

export interface Rule {
  id: string;
  hosts: string[];
  drop: RegExp[];
  share?: RegExp;
  shorten?: string[];
  dropAllOn?: RegExp;
  keepOnly?: { path: RegExp; keep: RegExp[] };
  // rewrite:   a path form that means the same page but is not the canonical
  //            one. The first group replaces the path.
  pathRewrite?: RegExp;
  defaults?: Record<string, string>;
  ua?: string;
  failure?: RegExp[];
}

export const RULES: Rule[] = [
  {
    id: 'threads',
    hosts: ['threads.com', 'threads.net'],
    share: /^\/(?:share|t)\/[A-Za-z0-9_-]+\/?$/i,
    dropAllOn: /\/post\/[A-Za-z0-9_-]+/i,
    drop: [/^xmt$/i, /^slof$/i],
  },
  {
    id: 'instagram',
    hosts: ['instagram.com', 'instagr.am'],
    share: /^\/share\//i,
    dropAllOn: /^\/(?:p|reel|reels|tv)\//i,
    // mdxt/psln are the newer share tokens; igsh/igshid are the older ones.
    drop: [/^igsh$/i, /^igshid$/i, /^mdxt$/i, /^psln$/i],
  },
  {
    id: 'reddit',
    hosts: ['reddit.com', 'redd.it'],
    // A share link is /r/<sub>/s/<code>, or /<id> on redd.it; a 301 names the
    // permalink.
    share: /^(?:\/r\/[^/]+\/s\/[A-Za-z0-9]+|\/[A-Za-z0-9]{4,10})\/?$/,
    // On a permalink every parameter is a share token or a tracker.
    dropAllOn: /\/comments\/[a-z0-9]+/i,
    drop: [],
    // Reddit answers the bare "Mozilla/5.0" with 403, and answers at all only
    // an agent that names itself. Measured 2026-11-09: 301 to an agent that
    // does, 403 to the default.
    ua: 'cleanlink/1.0 (+https://github.com/ridho9/cleanlink)',
  },
  {
    id: 'tiktok',
    hosts: ['tiktok.com'],
    shorten: ['vm.tiktok.com', 'vt.tiktok.com'],
    dropAllOn: /\/video\/\d+/i,
    // `_t` is the share token the shortener appends to its target.
    drop: [
      /^is_from_webapp$/i,
      /^sender_device$/i,
      /^web_id$/i,
      /^_r$/i,
      /^_t$/i,
      /^share_app_id$/i,
      /^share_link_id$/i,
    ],
  },
  {
    id: 'twitter',
    hosts: ['twitter.com', 'x.com'],
    // `s`, `t` and `a` are per-share tokens; the list only matters for
    // non-permalink URLs, since status links drop the whole query.
    dropAllOn: /\/status\/\d+/i,
    // `/status/<id>/en` is a fixupx and vxtwitter path; x.com answers 404 for
    // any two-letter tail (measured 2026-11-18), and the card reads the
    // language from the posted URL before the tail is cut.
    pathRewrite: /^(\/.*\/status\/\d+)\/[a-z]{2}$/i,
    drop: [/^s$/i, /^t$/i, /^a$/i, /^ref_src$/i, /^ref_url$/i],
  },
  {
    id: 'youtube',
    hosts: ['youtube.com', 'youtu.be'],
    drop: [/^si$/i, /^feature$/i],
    // A watch link carries the video in `v` and nothing else that matters:
    // `list`, `index`, `start_radio`, `pp` and `ab_channel` are all decoration.
    // Scoped to the watch path so `youtube.com/results?search_query=…` and
    // `/playlist?list=…` keep their parameters.
    keepOnly: { path: /^\/watch\/?$/, keep: [/^v$/i] },
  },
  {
    id: 'facebook',
    hosts: ['facebook.com', 'fb.com', 'fb.watch'],
    shorten: ['fb.watch'],
    share: /^\/share\//i,
    dropAllOn: /\/(?:posts|permalink|videos|reel)\b/i,
    // permalink.php and story.php carry the post in the query: keep only that.
    keepOnly: { path: /^\/(?:permalink|story)\.php$/, keep: [/^story_fbid$/i, /^id$/i] },
    // share_url is the back-reference to the share link we just unwrapped.
    drop: [/^rdid$/i, /^refid$/i, /^sfnsn$/i, /^__tn__$/i, /^share_url$/i],
    // An invalid fb.watch code lands on the watch page with no video id.
    failure: [/^https:\/\/(?:www\.)?facebook\.com\/watch\/?\??$/],
  },
  {
    id: 'bilibili',
    hosts: ['bilibili.com', 'b23.tv', 'bili2233.cn'],
    // The app's share sheet gives b23.tv, and bili2233.cn is the same
    // shortener: both name one code, and a bad code answers 200 with no
    // redirect (measured 2026-12-12).
    shorten: ['b23.tv', 'bili2233.cn'],
    // A video link carries the part (`p`) and the start time (`t`); the rest
    // is the share sheet's `share_*`, `unique_k`, `up_id`, `mid` (the sharer),
    // and the site's `spm_id_from` / `vd_source` click tracking.
    keepOnly: { path: /^\/(?:[a-z]{2}\/)?video\//i, keep: [/^p$/, /^t$/] },
    defaults: { p: '1' },
    // Posts (/opus/<id>, t.bilibili.com/<id>), live rooms, spaces and
    // bangumi episodes are named by the path alone.
    dropAllOn: /^\/(?:[a-z]{2}\/)?(?:opus|dynamic)\/\d+|^\/\d+\/?$|^\/bangumi\/play\//i,
    // b23.tv lands on `/id/video/<id>`, a locale prefix; `/video/<id>`
    // serves the same page.
    pathRewrite: /^\/[a-z]{2}(\/video\/.+)$/i,
    drop: [/^spm_id_from$/i, /^vd_source$/i, /^from_spmid$/i, /^spmid$/i, /^share_/i, /^unique_k$/i, /^up_id$/i, /^buvid$/i, /^plat_id$/i],
  },
  {
    // An embed fixer: it answers Discord's crawler with a player and sends
    // everyone else to the Bilibili link the path names (307), b23.tv for a
    // /b23/<code> path. Its front page redirects to GitHub, so only these
    // paths are resolved.
    id: 'fxbilibili',
    hosts: ['fxbilibili.seria.moe'],
    share: /^\/(?:b23\/[A-Za-z0-9]+|(?:video\/)?BV[0-9A-Za-z]{10}|opus\/\d+|t\/\d+)\/?$/,
    drop: [],
  },
];
