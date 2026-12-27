// still.gregthegreek.com: one page that offers the newest Still release.
//
// The page is rendered from GitHub's releases API on each request (cached for
// five minutes), so a new release shows up here without editing this file.
// Downloads link to the release files on GitHub, the same files the in-app
// updater uses. Screenshots and fonts are served from this repository's main
// branch, so the page matches the README.
//
// The page presents Still as an instrument: a working miniature of the editor
// (the `demo` function below, inlined as the page's only script) with keys for
// focus mode, typewriter mode, Syntax Highlight and the theme.

const REPO = "GregTheGreek/still";
const RAW = `https://raw.githubusercontent.com/${REPO}/main`;
const RELEASES_PAGE = `https://github.com/${REPO}/releases`;
const RELEASES_TTL = 300;
const STATIC_TTL = 86400;

// Files the page may serve from the repository, by the path it serves them at.
const STATIC_FILES = {
  "/img/still-light.png": ["docs/images/still-light.png", "image/png"],
  "/img/still-dark.png": ["docs/images/still-dark.png", "image/png"],
  "/img/syntax-highlight.png": ["docs/images/syntax-highlight.png", "image/png"],
  "/img/hover-chrome.gif": ["docs/images/hover-chrome.gif", "image/gif"],
  "/img/icon.png": ["src-tauri/icons/128x128@2x.png", "image/png"],
  "/practice/template.md": ["docs/practice/template.md", "text/markdown; charset=utf-8"],
  "/practice/prompt.md": ["docs/practice/prompt.md", "text/markdown; charset=utf-8"],
  "/fonts/sans.woff2": ["src/styles/fonts/IBMPlexSans-Regular.woff2", "font/woff2"],
  "/fonts/sans-bold.woff2": ["src/styles/fonts/IBMPlexSans-Bold.woff2", "font/woff2"],
  "/fonts/mono.woff2": ["src/styles/fonts/IBMPlexMono-Regular.woff2", "font/woff2"],
  "/fonts/mono-bold.woff2": ["src/styles/fonts/IBMPlexMono-Bold.woff2", "font/woff2"],
};

// The builds people download, by file ending. The updater's .tar.gz, .sig and
// latest.json files are left out.
const BUILDS = [
  { key: "mac", ending: ".dmg", label: "macOS", kind: ".dmg", detail: "Apple silicon, macOS 13 or later" },
  { key: "appimage", ending: ".AppImage", label: "Linux", kind: "AppImage", detail: "x86_64, any distribution with WebKitGTK 4.1" },
  { key: "deb", ending: ".deb", label: "Linux", kind: ".deb", detail: "Debian and Ubuntu, x86_64" },
];

// The page's only script, and the headers every page response carries. The
// policy allows that one script by its hash, the page's own style block, and
// images, fonts and the Practice files from this site. Nothing may frame the page.
const SCRIPT = `(${demo})();`;
let pageHeaders;
async function securityHeaders() {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(SCRIPT));
  const hash = btoa(String.fromCharCode(...new Uint8Array(digest)));
  return {
    "content-security-policy": [
      "default-src 'none'",
      `script-src 'sha256-${hash}'`,
      "style-src 'unsafe-inline'",
      "img-src 'self'",
      "font-src 'self'",
      "connect-src 'self'",
      "base-uri 'none'",
      "form-action 'none'",
      "frame-ancestors 'none'",
    ].join("; "),
    "x-frame-options": "DENY",
    "x-content-type-options": "nosniff",
    "referrer-policy": "strict-origin-when-cross-origin",
  };
}

const handler = {
  async fetch(request, env, ctx) {
    const url = new URL(request.url);
    if (request.method !== "GET" && request.method !== "HEAD") {
      return new Response("Method not allowed", { status: 405 });
    }

    if (url.pathname === "/") {
      const releases = await loadReleases(env, ctx);
      return new Response(renderPage(releases), {
        headers: {
          "content-type": "text/html; charset=utf-8",
          "cache-control": `public, max-age=60`,
          ...(await (pageHeaders ??= securityHeaders())),
        },
      });
    }

    // A stable link to the newest build of each kind, such as /download/mac.
    const download = url.pathname.match(/^\/download\/([a-z]+)$/);
    if (download) {
      const releases = await loadReleases(env, ctx);
      const asset = releases?.[0] && buildsOf(releases[0]).find((b) => b.key === download[1]);
      return Response.redirect(asset ? asset.url : `${RELEASES_PAGE}/latest`, 302);
    }

    const file = STATIC_FILES[url.pathname];
    if (file) {
      const upstream = await fetch(`${RAW}/${file[0]}`, {
        cf: { cacheTtl: STATIC_TTL, cacheEverything: true },
      });
      if (!upstream.ok) return new Response("Not found", { status: 404 });
      return new Response(upstream.body, {
        headers: {
          "content-type": file[1],
          "cache-control": `public, max-age=${STATIC_TTL}`,
          "x-content-type-options": "nosniff",
        },
      });
    }

    return new Response("Not found", { status: 404, headers: { "content-type": "text/plain" } });
  },
};

// Published releases, newest first, or null when none could be loaded.
// GitHub allows 60 anonymous API requests an hour per IP address, and Workers
// share addresses, so the last good list is kept in KV and served whenever
// GitHub refuses.
async function loadReleases(env, ctx) {
  const saved = await env.RELEASES.get("releases", "json");
  if (saved && Date.now() - saved.at < RELEASES_TTL * 1000) return saved.releases;
  const fresh = await fetchReleases();
  if (!fresh) return saved?.releases ?? null;
  ctx.waitUntil(env.RELEASES.put("releases", JSON.stringify({ at: Date.now(), releases: fresh })));
  return fresh;
}

async function fetchReleases() {
  try {
    const response = await fetch(`https://api.github.com/repos/${REPO}/releases?per_page=30`, {
      headers: { "user-agent": "still.gregthegreek.com", accept: "application/vnd.github+json" },
    });
    if (!response.ok) return null;
    const all = await response.json();
    return all
      .filter((r) => !r.draft && !r.prerelease)
      .sort((a, b) => Date.parse(b.published_at) - Date.parse(a.published_at))
      .map((r) => ({
        tag_name: r.tag_name,
        html_url: r.html_url,
        published_at: r.published_at,
        assets: r.assets.map((a) => ({ name: a.name, size: a.size, browser_download_url: a.browser_download_url })),
      }));
  } catch {
    return null;
  }
}

function buildsOf(release) {
  return BUILDS.flatMap((build) => {
    const asset = release.assets.find((a) => a.name.endsWith(build.ending));
    return asset ? [{ ...build, url: asset.browser_download_url, name: asset.name, size: asset.size }] : [];
  });
}

const escape = (s) =>
  String(s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);

const version = (release) => release.tag_name.replace(/^v/, "");

const formatDate = (iso) =>
  new Date(iso).toLocaleDateString("en-US", { year: "numeric", month: "short", day: "numeric", timeZone: "UTC" });

const formatSize = (bytes) => `${(bytes / 1048576).toFixed(1)}&nbsp;MB`;

// The download button at the top of the page, with the version under it.
function renderHeroDownload(releases) {
  const latest = releases?.[0];
  const builds = latest ? buildsOf(latest) : [];
  const mac = builds.find((b) => b.key === "mac");
  if (!mac) {
    return `
      <a class="cta" href="${RELEASES_PAGE}/latest"><span>Download for Mac</span><i aria-hidden="true">↓</i></a>
      <p class="cta-meta lbl">From the latest release on GitHub</p>`;
  }
  const linux = builds.filter((b) => b.key !== "mac");
  return `
      <a class="cta" href="/download/mac"><span>Download for Mac</span><i aria-hidden="true">↓</i></a>
      <p class="cta-meta lbl">v${escape(version(latest))} · ${escape(mac.kind)} · ${formatSize(mac.size)} · Apple silicon</p>${
        linux.length
          ? `
      <p class="cta-meta lbl">Linux: ${linux.map((b) => `<a href="/download/${b.key}">${escape(b.kind)}</a>`).join(" · ")}</p>`
          : ""
      }`;
}

// Every build of the newest release, one row each.
function renderBuilds(releases) {
  const latest = releases?.[0];
  const builds = latest ? buildsOf(latest) : [];
  if (!builds.length) {
    return `
      <div class="rows"><div class="row">
        <span class="row-os">macOS</span><span class="row-detail">The newest release is on GitHub.</span><span></span>
        <a class="btn on" href="${RELEASES_PAGE}/latest">Open releases <i aria-hidden="true">↗</i></a>
      </div></div>`;
  }
  const rows = builds
    .map(
      (b) => `
        <div class="row${b.key === "mac" ? " first" : ""}">
          <span class="row-os">${escape(b.label)} <em>${escape(b.kind)}</em></span>
          <span class="row-detail">${escape(b.detail)}</span>
          <span class="row-size lbl">${formatSize(b.size)}</span>
          <a class="btn${b.key === "mac" ? " on" : ""}" href="/download/${b.key}">Download <i aria-hidden="true">↓</i></a>
        </div>`,
    )
    .join("");
  const deb = builds.find((b) => b.key === "deb");
  const linuxNote = deb
    ? `<p>On Debian or Ubuntu, install the .deb with <code>sudo apt install ./${escape(deb.name)}</code>. The AppImage runs anywhere with WebKitGTK 4.1: make it executable and open it.</p>`
    : `<p>Linux builds (.deb and AppImage) arrive in a coming release. Until then you can <a href="https://github.com/${REPO}#build-from-source">build Still from source</a>.</p>`;
  return `
      <p class="lbl rows-head">v${escape(version(latest))} · released ${formatDate(latest.published_at)} · <a href="${escape(latest.html_url)}">release notes ↗</a></p>
      <div class="rows">${rows}
      </div>
      <div class="notes">
        <p>Still isn't signed by Apple yet, so macOS blocks the first launch. Open <b>System Settings › Privacy &amp; Security</b>, scroll down, and choose <b>Open Anyway</b> next to Still. Updates from Settings › About don't ask again.</p>
        ${linuxNote}
      </div>`;
}

function renderOlder(releases) {
  if (!releases || releases.length < 2) return "";
  const rows = releases
    .slice(1)
    .map((release) => {
      const links = buildsOf(release)
        .map((b) => `<a href="${escape(b.url)}">${escape(b.key === "mac" ? "macOS" : b.kind)}</a>`)
        .join("");
      return `
        <li><a class="v" href="${escape(release.html_url)}">${escape(version(release))}</a>
          <span class="d">${formatDate(release.published_at)}</span>
          <span class="f">${links}</span></li>`;
    })
    .join("");
  return `
      <details class="older">
        <summary><span class="lbl">Older versions</span><span class="lbl count">${releases.length - 1}</span></summary>
        <ul>${rows}</ul>
        <p class="lbl"><a href="${RELEASES_PAGE}">All releases on GitHub ↗</a></p>
      </details>`;
}

// Line drawings for the six features, 48 units square, drawn in the text colour.
const ICONS = {
  file: `<path d="M12 6h17l9 9v27H12z"/><path d="M29 6v9h9"/><text x="25" y="35" text-anchor="middle">.md</text>`,
  hash: `<text x="8" y="33" class="big">#</text><path d="M36 15v20" class="acc"/>`,
  edges: `<rect x="8" y="10" width="32" height="28" rx="3"/><path d="M8 15h32M13 10v28" stroke-dasharray="2 3"/><path d="M19 24h14M19 29h10"/>`,
  modes: `<circle cx="24" cy="24" r="15"/><circle cx="24" cy="24" r="8"/><circle cx="24" cy="24" r="2" class="fill"/>`,
  highlight: `<path d="M8 15h10" class="adj"/><path d="M21 15h19M8 24h7"/><path d="M18 24h12" class="adv"/><path d="M33 24h7M8 33h14"/><path d="M25 33h11" class="rep"/>`,
  off: `<rect x="6" y="15" width="36" height="18" rx="9"/><circle cx="15" cy="24" r="5"/><text x="33" y="27.5" text-anchor="middle" class="tiny">off</text>`,
};

const FEATURES = [
  ["file", "Plain files", "Every document is one <code>.md</code> file in a folder you own, on your computer or in iCloud Drive. Still saves as you type."],
  ["hash", "Formatting as you type", "Headings, bold, lists, quotes, tables and footnotes take effect as you write them, and the markers step out of the way."],
  ["edges", "Nothing on screen but your words", "Tabs, the library and the formatting bar appear when the pointer reaches the window's edges, then fade as you type."],
  ["modes", "Writing modes", "Focus mode, typewriter mode, an outline of your headings, find and replace, light and dark themes."],
  ["highlight", "Syntax Highlight and Style Check", "See adjectives, adverbs and repeated words, a readability score, and plain-English suggestions. Both run on your computer."],
  ["off", "Optional AI, off by default", "Bring your own provider for margin notes and suggested edits. It never writes in your document without your say."],
];

const icon = (name) =>
  `<svg class="ico" viewBox="0 0 48 48" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="1.5">${ICONS[name]}</svg>`;

const KEYS = [
  ["focus", "Focus", "⌘⇧F", "Meta+Shift+F", `<circle cx="12" cy="12" r="7"/><circle cx="12" cy="12" r="2" class="fill"/>`],
  ["type", "Typewriter", "⌘⇧T", "Meta+Shift+T", `<path d="M4 15h16"/><path d="M12 6v6" class="acc"/>`],
  ["hl", "Highlight", "⌘⇧H", "Meta+Shift+H", `<path d="M4 9h7" class="adj"/><path d="M13 9h7M4 15h5"/><path d="M11 15h9" class="adv"/>`],
  ["dark", "Theme", "light/dark", "", `<circle cx="12" cy="12" r="7"/><path d="M12 5a7 7 0 0 1 0 14z" class="fill"/>`],
];

function renderDevice(latest) {
  const keys = KEYS.map(
    ([k, name, hint, shortcut, svg]) => `
          <div class="key-wrap">
            <span class="led" aria-hidden="true"></span>
            <button class="key" type="button" data-k="${k}" aria-pressed="false"${shortcut ? ` aria-keyshortcuts="${shortcut}"` : ""}>
              <svg viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="1.6">${svg}</svg>
              <span class="sr">${name}</span>
            </button>
            <span class="klbl" aria-hidden="true">${name.toLowerCase()}<br><b>${hint}</b></span>
          </div>`,
  ).join("");
  return `
    <div class="device" id="device">
      <i class="screw s1"></i><i class="screw s2"></i><i class="screw s3"></i><i class="screw s4"></i>
      <div class="bezel">
        <div class="screen focus tw" data-theme="light">
          <div class="chrome top" aria-hidden="true"><i class="tl"></i><i class="tl"></i><i class="tl"></i><span class="tab">Welcome to Still</span><span class="tab on"><span class="tab-name">The quiet hour</span> <span class="x">×</span></span><span class="plus">+</span></div>
          <div class="chrome left" aria-hidden="true"><span class="search">Search library</span><span class="item on tab-name">The quiet hour</span><span class="item">Welcome to Still</span></div>
          <div class="chrome bottom" aria-hidden="true"><b>H</b><b>B</b><i>I</i><s>S</s><span>‹›</span><span class="sep"></span><span>•—</span><span>1—</span><span>☐—</span><span>“</span></div>
          <div class="vp">
            <div class="doc" contenteditable="true" spellcheck="false" role="textbox" aria-multiline="true" aria-label="Try writing in Still" autocapitalize="sentences"><div class="b h1" data-t="h1">The quiet hour</div><div class="b p" data-t="p">Every morning at six, before the house wakes, I sit at the kitchen table with a cup of coffee and write for one hour. No email, no news, no phone. Just the blinking cursor and whatever I was too busy to think about yesterday.</div><div class="b p" data-t="p">I started this habit three winters ago, after a year in which I had written almost nothing of my own. My days were full of words, but they were other people’s: meeting notes, review comments, messages that began with “Quick question”. By evening I had nothing left.</div><div class="b h2" data-t="h2">What the hour is for</div><div class="b p" data-t="p">The quiet hour is not for finishing things. It is for the slow, unglamorous work that never fits anywhere else:</div><div class="b li" data-t="li">turning a vague worry into a sentence I can argue with</div><div class="b li" data-t="li">rereading yesterday’s draft and cutting the paragraph I loved too much</div><div class="b li" data-t="li">writing the letter I keep meaning to send</div></div>
          </div>
          <div class="status" aria-hidden="true"></div>
        </div>
      </div>
      <div class="panel">
        <div class="lcd" aria-hidden="true">
          <div class="lcd-top"><span class="lcd-msg">still ${escape(latest)}</span><span class="lcd-rec"></span></div>
          <div class="lcd-big"><span class="lcd-words">0000</span><small>words</small></div>
          <div class="lcd-bars">${"<i></i>".repeat(16)}</div>
          <div class="lcd-foot"><span>wpm <b class="lcd-wpm">000</b></span><span class="lcd-flags"><i data-f="focus">foc</i><i data-f="type">typ</i><i data-f="hl">hl</i></span></div>
        </div>
        <div class="keys">${keys}
          <div class="key-wrap knob-wrap">
            <div class="knob" role="slider" tabindex="0" aria-label="Text size" aria-valuemin="13" aria-valuemax="21" aria-valuenow="16" aria-keyshortcuts="Meta+Equal Meta+Minus"><span class="notch"></span></div>
            <span class="klbl" aria-hidden="true">size<br><b>⌘= ⌘−</b></span>
          </div>
        </div>
        <p class="plate" aria-hidden="true">still<b>.</b> <span>writing instrument</span></p>
      </div>
    </div>`;
}

function renderPage(releases) {
  const latest = releases?.[0];
  const latestVersion = latest ? version(latest) : "";
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Still, a quiet writing app</title>
<meta name="description" content="Still is a quiet writing app for macOS and Linux. Plain Markdown files, formatting as you type, and nothing on screen but your words.">
<meta property="og:title" content="Still, a quiet writing app">
<meta property="og:description" content="Plain Markdown files, formatting as you type, and nothing on screen but your words.">
<meta property="og:image" content="https://still.gregthegreek.com/img/still-light.png">
<meta name="twitter:card" content="summary_large_image">
<meta name="color-scheme" content="light dark">
<meta name="theme-color" content="#ecece8" media="(prefers-color-scheme: light)">
<meta name="theme-color" content="#111112" media="(prefers-color-scheme: dark)">
<link rel="icon" type="image/png" href="/img/icon.png">
<link rel="preload" href="/fonts/mono.woff2" as="font" type="font/woff2" crossorigin>
<link rel="preload" href="/fonts/sans-bold.woff2" as="font" type="font/woff2" crossorigin>
<style>${CSS}</style>
</head>
<body>
<nav class="top wrap">
  <a class="brand" href="/"><img src="/img/icon.png" width="24" height="24" alt="">Still</a>
  <span class="lbl ver">${latestVersion ? `v${escape(latestVersion)}` : ""}</span>
  <span class="links lbl"><a href="#specs">features</a><a href="#screens">screens</a><a href="#practice">practice</a><a href="#download">download</a><a href="https://github.com/${REPO}">source ↗</a></span>
  <a class="pill" href="#download">Download</a>
</nav>

<header class="hero wrap">
  <h1 class="mark">still<span>.</span></h1>
  <div class="hero-side">
    <p class="lede">A quiet writing app. Plain Markdown files, formatting as you type, and nothing on screen but your words.</p>
    <div class="cta-box">${renderHeroDownload(releases)}
    </div>
    <dl class="spec">
      <div><dt>runs on</dt><dd>macOS 13+ on Apple silicon · Linux x86_64</dd></div>
      <div><dt>files</dt><dd>plain Markdown, in a folder you own</dd></div>
      <div><dt>price</dt><dd>free and open source, Apache-2.0</dd></div>
      <div><dt>ai</dt><dd>off until you bring your own</dd></div>
    </dl>
  </div>
</header>

<section class="stage wrap" aria-label="Try Still">
  <p class="hint lbl"><span class="live"></span>Live. Click the page and write; the keys are Still's own shortcuts.</p>
  ${renderDevice(latestVersion)}
  <p class="fig lbl"><span>fig. 1</span><span>focus mode and typewriter mode start on, as they do in the app</span></p>
</section>

<section id="specs" class="wrap sec">
  <header class="sec-head rv"><span class="lbl n">02</span><h2>Six things,<br>and nothing else.</h2></header>
  <ol class="specs">${FEATURES.map(
    ([ico, title, text], i) => `
    <li class="rv"><div class="spec-top"><span class="lbl">0${i + 1}</span>${icon(ico)}</div><h3>${title}</h3><p>${text}</p></li>`,
  ).join("")}
  </ol>
</section>

<section id="screens" class="wrap sec">
  <header class="sec-head rv"><span class="lbl n">03</span><h2>The real thing.</h2><p class="lbl aside">Screens from the app itself.</p></header>
  <figure class="window rv" data-mode="auto">
    <div class="window-imgs">
      <img class="img-light" src="/img/still-light.png" width="1400" height="997" loading="lazy" alt="Still showing an essay in a single column of text, with only a word count at the bottom of the window">
      <img class="img-dark" src="/img/still-dark.png" width="1400" height="997" loading="lazy" alt="" aria-hidden="true">
    </div>
    <figcaption>
      <span class="lbl">One column of text. The rest waits at the edges.</span>
      <button class="switch" type="button" aria-pressed="false" aria-label="Dark theme"><span class="lbl">light</span><span class="track"><span class="thumb"></span></span><span class="lbl">dark</span></button>
    </figcaption>
  </figure>
  <div class="tiles">
    <figure class="tile rv">
      <img src="/img/hover-chrome.gif" width="1000" height="690" loading="lazy" alt="The pointer reveals tabs at the top, the library on the left and the formatting bar at the bottom, then they fade as the writer types">
      <figcaption><span class="lbl">a</span>Move the pointer to an edge for your tabs, the library or the formatting bar. Start typing and they fade away.</figcaption>
    </figure>
    <figure class="tile rv">
      <img src="/img/syntax-highlight.png" width="1400" height="997" loading="lazy" alt="Syntax Highlight coloring adjectives and adverbs and marking a repeated word, with a readability score in the status line">
      <figcaption><span class="lbl">b</span>Syntax Highlight (⌘⇧H) colors adjectives and adverbs, marks repeated words, and adds a readability score.</figcaption>
    </figure>
  </div>
</section>

<section class="wrap sec" id="practice">
  <header class="sec-head rv"><span class="lbl n">04</span><h2>Practice.</h2><p class="lbl aside">An experiment: one small exercise each time you sit down to write.</p></header>
  <div class="practice rv">
    <ol class="steps">
      <li><span class="lbl">1</span><span>Open <b>Practice</b> at the bottom of the library.</span></li>
      <li><span class="lbl">2</span><span>Start <i>The Crossing Book</i>, seven sessions that come with Still, or import a course of your own.</span></li>
      <li><span class="lbl">3</span><span>Write. The exercise waits above the page until you type, and a question to look back on comes after.</span></li>
    </ol>
    <div class="carts">
      <div class="cart">
        <p class="cart-tag lbl"><span>template</span><span>.md</span></p>
        <h3>One Room</h3>
        <p>A three-session course to fill in with your own exercises. Its introduction lists the format, and it imports as it is.</p>
        <div class="cart-acts"><a class="btn on" href="/practice/template.md" download="One Room.md">Download <i aria-hidden="true">↓</i></a><a class="lbl" href="/practice/template.md">view</a></div>
      </div>
      <div class="cart">
        <p class="cart-tag lbl"><span>ai prompt</span><span>any chatbot</span></p>
        <h3>Your idea, as a course</h3>
        <p>Paste it into any AI chat with your idea or teaching method. Save the course it answers with as a .md file, then import it.</p>
        <div class="cart-acts"><button class="btn copy" type="button" data-src="/practice/prompt.md">Copy prompt <i aria-hidden="true">⧉</i></button><a class="lbl" href="/practice/prompt.md">view</a></div>
      </div>
    </div>
  </div>
</section>

<section class="wrap sec ai" id="ai">
  <header class="sec-head rv"><span class="lbl n">05</span><h2>AI, off<br>by default.</h2></header>
  <div class="ai-body rv">
    <p>Connect your own Anthropic, OpenAI or OpenAI-compatible provider, such as Ollama, LM Studio or OpenRouter, for margin notes, research and proposed edits. It comments and suggests. It never writes in your document without your say.</p>
    <div class="ai-demo">
      <button class="toggle" type="button" aria-pressed="false" aria-label="AI"><span class="lbl">off</span><span class="lbl">on</span><span class="thumb"></span></button>
      <div class="note" aria-live="polite"><span class="lbl">margin note</span><p>“By evening I had nothing left” lands harder on its own line.</p><span class="lbl">suggests · never writes</span></div>
    </div>
  </div>
</section>

<section id="download" class="wrap sec">
  <header class="sec-head rv"><span class="lbl n">06</span><h2>Get Still.</h2></header>
  <div class="dl rv">${renderBuilds(releases)}${renderOlder(releases)}
  </div>
</section>

<footer class="wrap foot">
  <p class="giant" aria-hidden="true">still<span>.</span></p>
  <div class="foot-row lbl">
    <span>Still is open source under Apache-2.0</span>
    <a href="https://github.com/${REPO}">Source on GitHub ↗</a>
    <span>Set in IBM Plex</span>
  </div>
</footer>
<script>${SCRIPT}</script>
</body>
</html>`;
}

const CSS = `
@font-face { font-family: "Plex Sans"; src: url("/fonts/sans.woff2") format("woff2"); font-weight: 400; font-display: swap; }
@font-face { font-family: "Plex Sans"; src: url("/fonts/sans-bold.woff2") format("woff2"); font-weight: 700; font-display: swap; }
@font-face { font-family: "Plex Mono"; src: url("/fonts/mono.woff2") format("woff2"); font-weight: 400; font-display: swap; }
@font-face { font-family: "Plex Mono"; src: url("/fonts/mono-bold.woff2") format("woff2"); font-weight: 700; font-display: swap; }
:root {
  --bg: #ecece8; --panel: #f5f5f2; --ink: #1d1d1f; --mute: #5f5f64; --faint: #98989d; --line: rgba(29,29,31,.13);
  --acc: #ff4f00; --acc-deep: #c23a00;
  --dev-hi: #e8e8e4; --dev-lo: #d2d2cc; --dev-edge: #bdbdb6;
  --key-hi: #fdfdfb; --key-lo: #e9e9e4; --key-edge: #b3b3ab; --key-ink: #3a3a3d;
  --mono: "Plex Mono", ui-monospace, Menlo, monospace;
  --sans: "Plex Sans", system-ui, -apple-system, sans-serif;
}
@media (prefers-color-scheme: dark) {
  :root {
    --bg: #111112; --panel: #19191b; --ink: #e8e8e5; --mute: #a3a3a8; --faint: #6e6e73; --line: rgba(232,232,229,.12);
    --acc: #ff5a14; --acc-deep: #a83500;
    --dev-hi: #2f2f32; --dev-lo: #222225; --dev-edge: #121213;
    --key-hi: #3d3d41; --key-lo: #2e2e31; --key-edge: #101011; --key-ink: #d8d8d5;
  }
}
* { box-sizing: border-box; }
html { background: var(--bg); color: var(--ink); -webkit-font-smoothing: antialiased; scroll-behavior: smooth; text-size-adjust: 100%; }
body { margin: 0; font: 16px/1.55 var(--sans); overflow-x: hidden; }
a { color: inherit; text-decoration-color: color-mix(in srgb, currentColor 35%, transparent); text-underline-offset: 3px; }
a:hover { text-decoration-color: currentColor; }
:focus-visible { outline: 2px solid var(--acc); outline-offset: 3px; }
code { font: .9em var(--mono); }
.sr { position: absolute; width: 1px; height: 1px; overflow: hidden; clip-path: inset(50%); white-space: nowrap; }
.wrap { max-width: 1240px; margin: 0 auto; padding: 0 28px; }
.lbl { font: 400 12px/1.5 var(--mono); letter-spacing: .01em; color: var(--mute); }
.lbl a { color: var(--ink); }

/* Top bar */
nav.top { display: flex; align-items: center; gap: 18px; height: 72px; }
.brand { display: flex; align-items: center; gap: 10px; font: 700 17px var(--sans); text-decoration: none; letter-spacing: -.01em; }
.brand img { border-radius: 6px; }
.ver { padding: 2px 7px; border: 1px solid var(--line); border-radius: 99px; }
.ver:empty { display: none; }
.links { margin-left: auto; display: flex; gap: 22px; }
.links a { text-decoration: none; color: var(--mute); }
.links a:hover { color: var(--ink); }
.pill { font: 700 13px var(--sans); text-decoration: none; padding: 8px 15px; border-radius: 99px; background: var(--ink); color: var(--bg); }
.pill:hover { background: var(--acc); color: #fff; }

/* Hero */
.hero { display: grid; grid-template-columns: minmax(0, 1.25fr) minmax(0, 1fr); gap: 40px; align-items: end; padding-top: 48px; padding-bottom: 56px; }
.mark { margin: 0; font: 700 clamp(104px, 19vw, 264px)/.78 var(--sans); letter-spacing: -.065em; margin-left: -.05em; }
.mark span, .giant span, .plate b { color: var(--acc); }
.hero-side { padding-bottom: 6px; }
.lede { font-size: clamp(19px, 1.8vw, 23px); line-height: 1.4; margin: 0 0 28px; max-width: 24em; letter-spacing: -.005em; }
.cta { display: inline-flex; align-items: center; gap: 28px; padding: 17px 22px 17px 26px; border-radius: 14px; text-decoration: none;
  background: var(--acc); color: #fff; font: 700 18px var(--sans); letter-spacing: -.01em;
  box-shadow: 0 4px 0 var(--acc-deep), 0 14px 28px -10px color-mix(in srgb, var(--acc) 70%, transparent), inset 0 1px 0 rgba(255,255,255,.25);
  transition: transform .08s, box-shadow .08s; }
.cta i { font-style: normal; font-family: var(--mono); display: grid; place-items: center; width: 28px; height: 28px; border-radius: 50%; background: rgba(0,0,0,.14); }
.cta:hover i { animation: nudge .9s ease-in-out infinite; }
.cta:active { transform: translateY(4px); box-shadow: 0 0 0 var(--acc-deep), 0 6px 14px -8px var(--acc); }
@keyframes nudge { 50% { transform: translateY(3px); } }
.cta-meta { margin: 12px 0 0; }
.cta-meta + .cta-meta { margin-top: 2px; }
.spec { margin: 36px 0 0; border-top: 1px solid var(--line); }
.spec div { display: grid; grid-template-columns: 88px 1fr; gap: 12px; padding: 9px 0; border-bottom: 1px solid var(--line); }
.spec dt { font: 12px/1.5 var(--mono); color: var(--faint); }
.spec dd { margin: 0; font: 12px/1.5 var(--mono); }

/* The instrument */
.stage { padding-bottom: 24px; }
.hint { display: flex; align-items: center; gap: 10px; margin: 0 0 14px; }
.live { width: 8px; height: 8px; border-radius: 50%; background: var(--acc); box-shadow: 0 0 0 0 color-mix(in srgb, var(--acc) 60%, transparent); animation: pulse 2s infinite; }
@keyframes pulse { 70% { box-shadow: 0 0 0 8px transparent; } 100% { box-shadow: 0 0 0 0 transparent; } }
.fig { display: flex; gap: 18px; margin: 16px 0 0; }
.fig span:first-child { color: var(--faint); }
.device { position: relative; display: grid; grid-template-columns: minmax(0, 1fr) 248px; gap: 22px; padding: 22px;
  border-radius: 26px; background: linear-gradient(170deg, var(--dev-hi), var(--dev-lo));
  box-shadow: inset 0 1px 0 rgba(255,255,255,.55), inset 0 -2px 0 rgba(0,0,0,.06), 0 1px 0 var(--dev-edge), 0 40px 80px -40px rgba(0,0,0,.45), 0 8px 18px -10px rgba(0,0,0,.25); }
@media (prefers-color-scheme: dark) { .device { box-shadow: inset 0 1px 0 rgba(255,255,255,.08), 0 1px 0 #000, 0 40px 80px -30px #000; } }
.screw { position: absolute; width: 9px; height: 9px; border-radius: 50%; background: radial-gradient(circle at 35% 35%, var(--key-hi), var(--dev-edge)); box-shadow: inset 0 0 0 1px rgba(0,0,0,.12); }
.screw::after { content: ""; position: absolute; left: 2px; right: 2px; top: 4px; height: 1px; background: rgba(0,0,0,.3); transform: rotate(35deg); }
.screw.s1 { top: 8px; left: 8px; } .screw.s2 { top: 8px; right: 8px; } .screw.s3 { bottom: 8px; left: 8px; } .screw.s4 { bottom: 8px; right: 8px; }
.bezel { background: #0d0d0e; border-radius: 14px; padding: 9px; box-shadow: inset 0 2px 6px #000, 0 1px 0 rgba(255,255,255,.5); }
.screen { --sp: #fbfbfa; --si: #1d1d1f; --sf: #9a9a9e; --chrome: #f1f1ef; --adj: color-mix(in oklab, #a8800a 70%, var(--si)); --adv: color-mix(in oklab, #8e44ad 70%, var(--si));
  position: relative; height: clamp(420px, 56vh, 560px); border-radius: 7px; overflow: hidden; background: var(--sp); color: var(--si); transition: background .35s, color .35s; }
.screen[data-theme="dark"] { --sp: #1b1b1d; --si: #e6e6e3; --sf: #6e6e73; --chrome: #232326; }
.vp { position: absolute; inset: 0; overflow-y: auto; scrollbar-width: none; overscroll-behavior: contain; }
.vp::-webkit-scrollbar { display: none; }
.doc { --tw: 0px; max-width: 37em; margin: 0 auto; padding: 56px 32px 80px 44px; font: 16px/1.72 var(--mono); outline: none; white-space: pre-wrap; overflow-wrap: break-word;
  caret-color: var(--acc); font-variant-ligatures: none; transition: font-size .2s; }
.tw .doc { padding-top: calc(var(--vph, 480px) * .4); padding-bottom: calc(var(--vph, 480px) * .6); }
.b { position: relative; }
.b + .b { margin-top: 1.1em; }
.b.h1, .b.h2 { font-weight: 700; }
.b.h1:not(:first-child), .b.h2:not(:first-child) { margin-top: 1.8em; }
.b.h1::before, .b.h2::before { position: absolute; right: 100%; margin-right: .55em; font-size: .7em; line-height: calc(1.72 / .7); letter-spacing: -.05em; font-weight: 400; color: color-mix(in srgb, var(--sf) 70%, transparent); }
.b.h1::before { content: "#"; } .b.h2::before { content: "##"; }
.b.li { padding-left: 1.6em; }
.b.li + .b.li { margin-top: .1em; }
.b.li::before { content: ""; position: absolute; left: .55em; top: .75em; width: .32em; height: .32em; border-radius: 50%; background: var(--sf); }
.mk { color: var(--sf); }
.s { transition: color .25s; }
.focus .s { color: color-mix(in srgb, var(--si) 30%, transparent); }
.focus .s.cur { color: var(--si); }
.focus .b.h1::before, .focus .b.h2::before, .focus .b.li::before { opacity: .5; }
.hl .adj { color: var(--adj); }
.hl .adv { color: var(--adv); }
.hl .rep { background: color-mix(in srgb, var(--si) 9%, transparent); border-radius: 2px; }
.focus.hl .s:not(.cur) .adj, .focus.hl .s:not(.cur) .adv { color: inherit; }
.caret { display: inline-block; width: 0; height: 1.25em; vertical-align: -.25em; position: relative; }
.caret::after { content: ""; position: absolute; left: 0; top: 0; bottom: 0; width: 2px; background: var(--acc); animation: blink 1.06s steps(1) infinite; }
.typing .caret::after { animation: none; }
@keyframes blink { 50% { opacity: 0; } }
.status { position: absolute; left: 0; right: 0; bottom: 0; display: flex; justify-content: center; gap: 22px; padding: 12px; font: 12px var(--sans); color: var(--sf);
  background: linear-gradient(transparent, var(--sp) 45%); transition: opacity .6s; pointer-events: none; }
.status.hush { opacity: 0; transition-duration: .25s; }
.chrome { position: absolute; z-index: 2; opacity: 0; pointer-events: none; transition: opacity .25s, transform .25s; font: 12px var(--sans); color: color-mix(in srgb, var(--si) 75%, transparent); }
.chrome.show { opacity: 1; transform: none; }
.chrome.top { top: 0; left: 0; right: 0; height: 34px; display: flex; align-items: center; gap: 10px; padding: 0 12px; background: var(--chrome); border-bottom: 1px solid color-mix(in srgb, var(--si) 8%, transparent); transform: translateY(-6px); }
.tl { width: 11px; height: 11px; border-radius: 50%; background: #ff5f57; } .tl + .tl { background: #febc2e; } .tl + .tl + .tl { background: #28c840; margin-right: 18px; }
.tab { padding: 4px 12px; border-radius: 6px; width: 170px; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.tab.on { background: color-mix(in srgb, var(--si) 8%, transparent); color: var(--si); display: flex; justify-content: space-between; }
.tab .x, .plus { color: var(--sf); }
.chrome.left { top: 0; bottom: 0; left: 0; width: 210px; display: flex; flex-direction: column; gap: 2px; padding: 16px 8px; background: var(--chrome); border-right: 1px solid color-mix(in srgb, var(--si) 8%, transparent); transform: translateX(-8px); }
.search { padding: 6px 9px; margin-bottom: 10px; border-radius: 6px; background: color-mix(in srgb, var(--si) 6%, transparent); color: var(--sf); }
.item { padding: 6px 9px; border-radius: 6px; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.item.on { background: color-mix(in srgb, var(--si) 9%, transparent); color: var(--si); }
.chrome.bottom { bottom: 14px; left: 50%; display: flex; gap: 14px; align-items: center; padding: 7px 14px; border-radius: 9px; background: var(--sp); border: 1px solid color-mix(in srgb, var(--si) 12%, transparent);
  box-shadow: 0 6px 20px -8px rgba(0,0,0,.25); transform: translate(-50%, 6px); font-size: 13px; }
.chrome.bottom.show { transform: translate(-50%, 0); }
.chrome.bottom .sep { width: 1px; height: 14px; background: color-mix(in srgb, var(--si) 15%, transparent); }
.panel { display: flex; flex-direction: column; gap: 22px; padding: 4px 4px 2px; }
.lcd { position: relative; border-radius: 10px; padding: 12px 14px; background: #0b0c0b; color: #f2efe6; font: 11px/1.3 var(--mono); text-transform: lowercase; overflow: hidden;
  box-shadow: inset 0 2px 8px #000, 0 1px 0 rgba(255,255,255,.45); }
.lcd::after { content: ""; position: absolute; inset: 0; background: repeating-linear-gradient(0deg, rgba(255,255,255,.035) 0 1px, transparent 1px 3px); pointer-events: none; }
.lcd-top { display: flex; justify-content: space-between; align-items: center; color: var(--acc); min-height: 15px; }
.lcd-rec { width: 6px; height: 6px; border-radius: 50%; background: #3a3a3a; transition: background .1s; }
.lcd-rec.on { background: var(--acc); box-shadow: 0 0 6px var(--acc); }
.lcd-big { display: flex; align-items: baseline; gap: 8px; margin: 6px 0 8px; }
.lcd-words { font: 700 34px/1 var(--mono); letter-spacing: -.02em; font-variant-numeric: tabular-nums; }
.lcd-big small { color: #8d8a82; font-size: 11px; }
.lcd-bars { display: grid; grid-template-columns: repeat(16, 1fr); gap: 3px; height: 26px; align-items: end; }
.lcd-bars i { display: block; height: 2px; background: #f2efe6; opacity: .85; transition: height .3s; }
.lcd-bars i.hot { background: var(--acc); }
.lcd-foot { display: flex; justify-content: space-between; margin-top: 8px; color: #8d8a82; }
.lcd-foot b { color: #f2efe6; font-weight: 400; font-variant-numeric: tabular-nums; }
.lcd-flags { display: flex; gap: 6px; }
.lcd-flags i { font-style: normal; padding: 0 3px; border-radius: 2px; color: #4a4943; }
.lcd-flags i.on { color: #0b0c0b; background: #f2efe6; }
.keys { display: grid; grid-template-columns: repeat(3, 1fr); gap: 20px 14px; }
.key-wrap { display: flex; flex-direction: column; align-items: center; gap: 8px; }
.led { width: 6px; height: 6px; border-radius: 50%; background: color-mix(in srgb, var(--key-edge) 70%, transparent); transition: background .15s, box-shadow .15s; }
.key-wrap.on .led { background: var(--acc); box-shadow: 0 0 8px var(--acc), 0 0 2px var(--acc); }
.key { width: 58px; height: 58px; border-radius: 12px; border: 0; padding: 0; cursor: pointer; color: var(--key-ink); display: grid; place-items: center;
  background: linear-gradient(180deg, var(--key-hi), var(--key-lo));
  box-shadow: 0 4px 0 var(--key-edge), 0 7px 10px -4px rgba(0,0,0,.35), inset 0 1px 0 rgba(255,255,255,.6);
  transition: transform .07s, box-shadow .07s; -webkit-tap-highlight-color: transparent; }
.key svg { width: 24px; height: 24px; }
.key:active, .key.press { transform: translateY(4px); box-shadow: 0 0 0 var(--key-edge), 0 2px 4px -2px rgba(0,0,0,.35), inset 0 1px 0 rgba(255,255,255,.5); }
svg .fill { fill: currentColor; stroke: none; }
svg .acc { stroke: var(--acc); stroke-width: 2.2; }
svg .adj { stroke: #b08a1c; stroke-width: 2.4; } svg .adv { stroke: #9b59b6; stroke-width: 2.4; } svg .rep { stroke: var(--faint); stroke-width: 6; opacity: .45; }
.klbl { font: 10px/1.35 var(--mono); color: var(--mute); text-align: center; }
.klbl b { font-weight: 400; color: var(--faint); }
.knob { --a: 0deg; position: relative; width: 58px; height: 58px; border-radius: 50%; cursor: grab; touch-action: none;
  background: radial-gradient(circle at 38% 30%, #ff8a4c, var(--acc) 45%, var(--acc-deep));
  box-shadow: 0 4px 0 var(--acc-deep), 0 8px 14px -5px rgba(0,0,0,.45), inset 0 1px 1px rgba(255,255,255,.45), 0 0 0 5px color-mix(in srgb, var(--key-edge) 35%, transparent); }
.knob:active { cursor: grabbing; }
.notch { position: absolute; inset: 0; transform: rotate(var(--a)); transition: transform .12s; }
.notch::after { content: ""; position: absolute; left: 50%; top: 6px; width: 3px; height: 14px; margin-left: -1.5px; border-radius: 2px; background: #fff; }
.plate { margin: auto 0 0; font: 700 15px var(--sans); letter-spacing: -.02em; display: flex; align-items: baseline; gap: 2px; }
.plate span { margin-left: auto; font: 10px var(--mono); color: var(--faint); letter-spacing: .02em; }
.boot .led { animation: boot .9s steps(1) both; }
.boot .key-wrap:nth-child(2) .led { animation-delay: .1s; } .boot .key-wrap:nth-child(3) .led { animation-delay: .2s; } .boot .key-wrap:nth-child(4) .led { animation-delay: .3s; }
@keyframes boot { 0%, 40% { background: var(--acc); box-shadow: 0 0 8px var(--acc); } 20%, 60% { background: color-mix(in srgb, var(--key-edge) 70%, transparent); box-shadow: none; } }

/* Sections */
.sec { padding-top: 120px; }
.sec-head { display: grid; grid-template-columns: 1fr 3fr; gap: 28px; align-items: start; border-top: 1px solid var(--ink); padding-top: 18px; margin-bottom: 44px; }
.sec-head .n { padding-top: 8px; }
.sec-head h2 { margin: 0; font: 400 clamp(38px, 5.6vw, 76px)/.98 var(--sans); letter-spacing: -.045em; }
.sec-head .aside { grid-column: 2; margin: -8px 0 0; }
.specs { list-style: none; margin: 0; padding: 0; display: grid; grid-template-columns: repeat(3, 1fr); border-top: 1px solid var(--line); border-left: 1px solid var(--line); }
.specs li { padding: 22px 24px 30px; border-right: 1px solid var(--line); border-bottom: 1px solid var(--line); background: var(--panel); transition: background .2s; }
.specs li:hover { background: color-mix(in srgb, var(--panel) 60%, var(--bg)); }
.spec-top { display: flex; justify-content: space-between; align-items: start; margin-bottom: 34px; }
.ico { width: 52px; height: 52px; color: var(--ink); }
.ico text { font: 9px var(--mono); fill: currentColor; stroke: none; }
.ico text.big { font: 700 30px var(--mono); }
.ico text.tiny { font: 8px var(--mono); fill: var(--faint); }
.specs h3 { margin: 0 0 8px; font: 700 17px/1.3 var(--sans); letter-spacing: -.01em; }
.specs p { margin: 0; color: var(--mute); font-size: 15px; }
.window { margin: 0; }
.window-imgs { position: relative; border-radius: 18px; overflow: hidden; background: var(--panel); }
.window-imgs img { display: block; width: 100%; height: auto; transition: opacity .45s; }
.window-imgs .img-dark { position: absolute; inset: 0; opacity: 0; background: #2a2a2c; }
.window[data-mode="dark"] .img-dark { opacity: 1; }
@media (prefers-color-scheme: dark) { .window[data-mode="auto"] .img-dark { opacity: 1; } }
.window figcaption { display: flex; justify-content: space-between; align-items: center; gap: 16px; padding: 14px 4px 0; }
.switch { display: inline-flex; align-items: center; gap: 10px; background: none; border: 0; padding: 4px; cursor: pointer; color: var(--ink); }
.track { position: relative; width: 46px; height: 24px; border-radius: 99px; background: var(--dev-lo); box-shadow: inset 0 1px 3px rgba(0,0,0,.25); }
.track .thumb { position: absolute; top: 3px; left: 3px; width: 18px; height: 18px; border-radius: 50%; background: var(--key-hi); box-shadow: 0 1px 3px rgba(0,0,0,.35); transition: transform .2s; }
.switch[aria-pressed="true"] .thumb { transform: translateX(22px); background: var(--acc); }
.tiles { display: grid; grid-template-columns: 1fr 1fr; gap: 24px; margin-top: 24px; }
.tile { margin: 0; }
.tile img { display: block; width: 100%; height: auto; border-radius: 14px; background: var(--panel); }
.tile figcaption { display: grid; grid-template-columns: 22px 1fr; gap: 6px; padding: 12px 4px 0; font-size: 14px; color: var(--mute); }
.practice { display: grid; grid-template-columns: 1fr 2fr; gap: 28px; }
.steps { list-style: none; margin: 0; padding: 0; border-top: 1px solid var(--line); }
.steps li { display: grid; grid-template-columns: 28px 1fr; padding: 14px 0; border-bottom: 1px solid var(--line); font-size: 15px; color: var(--mute); }
.steps b, .steps i { color: var(--ink); }
.carts { display: grid; grid-template-columns: 1fr 1fr; gap: 20px; }
.cart { position: relative; display: flex; flex-direction: column; padding: 0 22px 22px; border-radius: 6px 6px 16px 16px; background: linear-gradient(170deg, var(--dev-hi), var(--dev-lo));
  box-shadow: inset 0 1px 0 rgba(255,255,255,.5), 0 1px 0 var(--dev-edge), 0 20px 40px -24px rgba(0,0,0,.4); transition: transform .25s cubic-bezier(.2,.7,.2,1); }
.cart:hover { transform: translateY(-4px) rotate(-.4deg); }
.cart-tag { display: flex; justify-content: space-between; margin: 0 -22px 22px; padding: 9px 22px 8px; border-radius: 6px 6px 0 0; background: var(--acc); color: #fff; }
.cart:last-child .cart-tag { background: var(--ink); color: var(--bg); }
.cart h3 { margin: 0 0 8px; font: 700 26px/1.1 var(--sans); letter-spacing: -.03em; }
.cart > p:not(.cart-tag) { margin: 0 0 22px; font-size: 15px; color: var(--mute); }
.cart-acts { margin-top: auto; display: flex; align-items: center; gap: 18px; }
button.btn { border: 0; cursor: pointer; }
.ai-body { display: grid; grid-template-columns: 1fr 1fr; gap: 28px 48px; align-items: center; margin-left: calc((100% - 28px) / 4 + 28px); }
.ai-body > p { margin: 0; font-size: 18px; line-height: 1.5; max-width: 30em; }
.ai-demo { display: flex; align-items: center; gap: 28px; }
.toggle { position: relative; flex: none; width: 112px; height: 52px; border-radius: 99px; border: 0; cursor: pointer; display: flex; justify-content: space-between; align-items: center; padding: 0 16px;
  background: var(--dev-lo); box-shadow: inset 0 2px 6px rgba(0,0,0,.25), 0 1px 0 rgba(255,255,255,.4); }
.toggle .lbl { position: relative; z-index: 1; }
.toggle .thumb { position: absolute; top: 5px; left: 5px; width: 54px; height: 42px; border-radius: 99px; background: linear-gradient(180deg, var(--key-hi), var(--key-lo));
  box-shadow: 0 2px 0 var(--key-edge), 0 4px 8px -2px rgba(0,0,0,.35); transition: transform .25s cubic-bezier(.3,1.4,.6,1), background .2s; }
.toggle[aria-pressed="true"] .thumb { transform: translateX(48px); background: linear-gradient(180deg, #ff7a3d, var(--acc)); box-shadow: 0 2px 0 var(--acc-deep), 0 4px 10px -2px var(--acc); }
.note { flex: 1; max-width: 300px; padding: 14px 16px; border-radius: 12px; background: var(--panel); border: 1px solid var(--line); opacity: .35; filter: grayscale(1); transform: translateX(-6px); transition: opacity .3s, transform .3s, filter .3s; }
.ai.on .note { opacity: 1; filter: none; transform: none; }
.note p { margin: 6px 0; font: 14px/1.5 var(--mono); }
.note .lbl:first-child { color: var(--acc); }
.dl { margin-left: calc((100% - 28px) / 4 + 28px); }
.rows-head { margin: 0 0 12px; }
.rows { border-top: 1px solid var(--line); }
.row { display: grid; grid-template-columns: 170px 1fr 90px 150px; gap: 16px; align-items: center; padding: 16px 0; border-bottom: 1px solid var(--line); }
.row-os { font: 700 17px var(--sans); letter-spacing: -.01em; }
.row-os em { font: 400 12px var(--mono); color: var(--mute); margin-left: 6px; }
.row-detail { color: var(--mute); font-size: 15px; }
.row-size { text-align: right; }
.btn { display: inline-flex; justify-content: space-between; align-items: center; gap: 12px; padding: 10px 14px; border-radius: 10px; text-decoration: none; font: 700 14px var(--sans);
  background: linear-gradient(180deg, var(--key-hi), var(--key-lo)); color: var(--key-ink); box-shadow: 0 3px 0 var(--key-edge), 0 5px 8px -4px rgba(0,0,0,.3); transition: transform .07s, box-shadow .07s; }
.btn i { font-style: normal; font-family: var(--mono); }
.btn.on { background: var(--acc); color: #fff; box-shadow: 0 3px 0 var(--acc-deep), 0 6px 12px -6px var(--acc); }
.btn:active { transform: translateY(3px); box-shadow: 0 0 0 var(--key-edge); }
.notes { display: grid; grid-template-columns: 1fr 1fr; gap: 28px; margin-top: 24px; }
.notes p { margin: 0; font-size: 14px; color: var(--mute); }
.notes b { color: var(--ink); }
.notes code { overflow-wrap: anywhere; color: var(--ink); }
.older { margin-top: 44px; border-top: 1px solid var(--line); }
.older summary { display: flex; justify-content: space-between; padding: 14px 0; cursor: pointer; list-style: none; }
.older summary::-webkit-details-marker { display: none; }
.older summary .lbl:first-child::before { content: "+ "; color: var(--acc); }
.older[open] summary .lbl:first-child::before { content: "− "; }
.older ul { list-style: none; margin: 0; padding: 0; }
.older li { display: grid; grid-template-columns: 90px 130px 1fr; gap: 12px; padding: 9px 0; border-top: 1px solid var(--line); font: 13px var(--mono); }
.older .d { color: var(--faint); }
.older .f { display: flex; gap: 16px; justify-content: flex-end; flex-wrap: wrap; }
.older > p { margin: 12px 0 0; }
.foot { padding-top: 140px; padding-bottom: 36px; overflow: hidden; }
.giant { margin: 0 0 18px; font: 700 min(34vw, 430px)/.75 var(--sans); letter-spacing: -.07em; color: color-mix(in srgb, var(--ink) 7%, transparent); margin-left: -.05em; user-select: none; }
.giant span { color: color-mix(in srgb, var(--acc) 55%, transparent); }
.foot-row { display: flex; gap: 28px; flex-wrap: wrap; border-top: 1px solid var(--line); padding-top: 16px; }
.foot-row span:last-child { margin-left: auto; }

/* Reveal on scroll, only when scripts run and motion is welcome */
.js .rv { opacity: 0; transform: translateY(18px); transition: opacity .7s, transform .7s cubic-bezier(.2,.7,.2,1); }
.js .rv.in { opacity: 1; transform: none; }

@media (max-width: 1000px) {
  .hero { grid-template-columns: 1fr; gap: 28px; padding-top: 24px; }
  .device { grid-template-columns: 1fr; }
  .panel { display: grid; grid-template-columns: 220px 1fr; align-items: center; }
  .keys { grid-template-columns: repeat(5, 1fr); }
  .plate { display: none; }
  .ai-body, .dl { margin-left: 0; }
  .practice { grid-template-columns: 1fr; }
}
@media (max-width: 760px) {
  .wrap { padding: 0 18px; }
  .links { display: none; }
  .pill { margin-left: auto; }
  .mark { font-size: 33vw; }
  .cta { width: 100%; justify-content: space-between; }
  .device { padding: 12px; gap: 14px; border-radius: 20px; }
  .screw { display: none; }
  .bezel { padding: 6px; border-radius: 11px; }
  .screen { height: 62vh; min-height: 380px; max-height: 520px; }
  .doc { padding-left: 30px; padding-right: 18px; }
  .chrome { display: none; }
  .status { gap: 14px; font-size: 11px; }
  .panel { grid-template-columns: 1fr; gap: 14px; }
  .lcd { display: grid; grid-template-columns: auto 1fr; gap: 0 14px; align-items: center; }
  .lcd-top, .lcd-foot { grid-column: 1 / -1; }
  .lcd-big { margin: 4px 0; }
  .keys { gap: 8px; }
  .key, .knob { width: 50px; height: 50px; }
  .fig { flex-direction: column; gap: 2px; }
  .sec { padding-top: 88px; }
  .sec-head { grid-template-columns: 1fr; gap: 6px; margin-bottom: 28px; }
  .sec-head .aside { grid-column: 1; margin: 4px 0 0; }
  .specs { grid-template-columns: 1fr; }
  .spec-top { margin-bottom: 18px; }
  .tiles, .notes, .ai-body, .practice, .carts { grid-template-columns: 1fr; }
  .ai-demo { flex-direction: column; align-items: flex-start; }
  .window figcaption { flex-direction: column; align-items: flex-start; }
  .row { grid-template-columns: 1fr auto; gap: 4px 12px; }
  .row-os { grid-column: 1; }
  .row-detail { grid-column: 1; grid-row: 2; font-size: 14px; }
  .row-size { grid-column: 2; grid-row: 1; }
  .btn { grid-column: 2; grid-row: 2; }
  .older li { grid-template-columns: 64px 1fr; }
  .older .f { grid-column: 1 / -1; justify-content: flex-start; }
  .foot-row span:last-child { margin-left: 0; }
}
@media (min-width: 761px) and (max-width: 1000px) { .specs { grid-template-columns: 1fr 1fr; } }
@media (prefers-reduced-motion: reduce) {
  html { scroll-behavior: auto; }
  *, *::before, *::after { animation: none !important; transition: none !important; }
  .js .rv { opacity: 1; transform: none; }
}
`;

// The page's script, inlined through Function.prototype.toString. It runs the
// miniature editor: a contenteditable kept in step with a list of blocks,
// re-rendered on each edit so focus mode, Syntax Highlight and the Markdown
// input rules work as they do in the app, with the native caret restored.
function demo() {
  const root = document.documentElement;
  root.classList.add("js");
  const reduce = matchMedia("(prefers-reduced-motion: reduce)").matches;
  const hover = matchMedia("(hover: hover) and (pointer: fine)").matches;

  // Sections fade in once as they scroll into view.
  const reveal = document.querySelectorAll(".rv");
  if (!reduce && "IntersectionObserver" in window) {
    const io = new IntersectionObserver(
      (entries) => entries.forEach((e) => e.isIntersecting && (e.target.classList.add("in"), io.unobserve(e.target))),
      { rootMargin: "0px 0px -8% 0px" },
    );
    reveal.forEach((el) => io.observe(el));
  } else reveal.forEach((el) => el.classList.add("in"));

  // The light and dark screenshot, and the AI toggle.
  const win = document.querySelector(".window");
  const winSwitch = win && win.querySelector(".switch");
  if (winSwitch) {
    winSwitch.setAttribute("aria-pressed", String(matchMedia("(prefers-color-scheme: dark)").matches));
    winSwitch.addEventListener("click", () => {
      const dark = winSwitch.getAttribute("aria-pressed") !== "true";
      winSwitch.setAttribute("aria-pressed", String(dark));
      win.dataset.mode = dark ? "dark" : "light";
    });
  }
  const ai = document.querySelector(".ai");
  const aiToggle = ai && ai.querySelector(".toggle");
  if (aiToggle) {
    aiToggle.addEventListener("click", () => {
      const on = aiToggle.getAttribute("aria-pressed") !== "true";
      aiToggle.setAttribute("aria-pressed", String(on));
      ai.classList.toggle("on", on);
    });
  }

  // Copy the Practice prompt. It loads once the section is near, so the copy
  // itself stays inside the click, as Safari requires.
  for (const btn of document.querySelectorAll(".copy")) {
    let text = null;
    const load = () => text || fetch(btn.dataset.src).then((r) => (r.ok ? r.text() : Promise.reject())).then((t) => (text = t));
    if ("IntersectionObserver" in window) {
      const io = new IntersectionObserver((e) => e[0].isIntersecting && (io.disconnect(), load().catch(() => {})), { rootMargin: "400px" });
      io.observe(btn);
    }
    const label = btn.firstChild.textContent;
    btn.addEventListener("click", async () => {
      try {
        if (text) await navigator.clipboard.writeText(text);
        else await navigator.clipboard.write([new ClipboardItem({ "text/plain": load().then((t) => new Blob([t], { type: "text/plain" })) })]);
        btn.firstChild.textContent = "Copied ";
      } catch {
        location.href = btn.dataset.src;
        return;
      }
      setTimeout(() => (btn.firstChild.textContent = label), 1600);
    });
  }

  const dev = document.getElementById("device");
  if (!dev) return;
  const $ = (s) => dev.querySelector(s);
  const screen = $(".screen"), vp = $(".vp"), doc = $(".doc"), status = $(".status");
  const lcdMsg = $(".lcd-msg"), lcdWords = $(".lcd-words"), lcdWpm = $(".lcd-wpm"), lcdRec = $(".lcd-rec");
  const bars = [...dev.querySelectorAll(".lcd-bars i")];
  const keys = [...dev.querySelectorAll(".key")];
  const knob = $(".knob");
  const small = matchMedia("(max-width: 760px)").matches;

  const state = { focus: true, type: true, hl: false, dark: matchMedia("(prefers-color-scheme: dark)").matches, size: small ? 14 : 16 };
  const NAMES = { focus: "focus", type: "typewriter", hl: "highlight", dark: "dark" };

  // The document, read from the server-rendered page so the two never differ.
  let blocks = [...doc.children].map((el) => ({ t: el.dataset.t, x: el.textContent }));
  const TYPED = 2;
  const script = blocks[TYPED].x;
  if (!reduce) blocks[TYPED].x = "";
  let caret = { b: TYPED, o: blocks[TYPED].x.length };
  let focused = false, composing = false, auto = null;

  // Syntax Highlight's word lists, small enough for a page.
  const ADJ = new Set(("quiet busy own full other slow unglamorous vague quick good bad new old long short small big great little last first calm soft dark bright cold " +
    "warm late simple plain empty real true hard easy blank kind strange whole best better beautiful lovely happy sad tired gentle loud silent clear free sudden deep " +
    "wide white black red blue green grey gray open sharp heavy perfect important difficult possible different certain clean busy lonely ugly early likely silly " +
    "friendly quick fast brief strong weak rich poor young brave proud wild final nice fine wrong right huge tiny entire").split(" "));
  const ADV = new Set("just too not never almost very really quite rather always often else anywhere soon perhaps maybe already even ever again here there".split(" "));
  const NOT_ADV = new Set("only early family reply holy ugly lonely likely daily fly july italy apply supply belly bully jelly rally ally silly lovely friendly".split(" "));
  const STOP = new Set("that this with from have were they them their there then than what when which while about would could should into your yours mine ours just".split(" "));
  const isAdv = (w) => ADV.has(w) || (w.length > 4 && w.endsWith("ly") && !NOT_ADV.has(w));
  const wordOf = (m) => m.toLowerCase().replace(/[’']s$/, "");
  const esc = (s) => s.replace(/[&<>]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;" })[c]);

  function repeats(text) {
    const seen = new Set(), out = new Set();
    for (const m of text.matchAll(/[A-Za-z’']+/g)) {
      const w = wordOf(m[0]);
      if (w.length < 4 || STOP.has(w)) continue;
      if (seen.has(w)) out.add(w);
      seen.add(w);
    }
    return out;
  }

  function sentences(text) {
    const out = [];
    const re = /[.!?…]+["”’)\]]*\s*/g;
    let start = 0, m;
    while ((m = re.exec(text))) out.push([start, (start = m.index + m[0].length)]);
    if (start < text.length || !out.length) out.push([start, text.length]);
    return out;
  }

  function words(s, reps) {
    return s.replace(/\*\*([^*]+)\*\*|[A-Za-z’']+|[^A-Za-z’'*]+|\*/g, (m, bold) => {
      if (bold !== undefined) return `<span class="mk">**</span><b>${esc(bold)}</b><span class="mk">**</span>`;
      if (!/^[A-Za-z]/.test(m)) return esc(m);
      const w = wordOf(m);
      const cls = [reps.has(w) && "rep", ADJ.has(w) && "adj", !ADJ.has(w) && isAdv(w) && "adv"].filter(Boolean).join(" ");
      return cls ? `<span class="${cls}">${esc(m)}</span>` : esc(m);
    });
  }

  function blockHTML(b, i) {
    const head = `<div class="b ${b.t}" data-t="${b.t}">`;
    if (!b.x) return `${head}<br></div>`;
    const reps = repeats(b.x);
    const at = i === caret.b ? caret.o : -1;
    let lit = false;
    const html = sentences(b.x)
      .map(([s, e]) => {
        const cur = !lit && at >= s && at <= e;
        if (cur) lit = true;
        return `<span class="s${cur ? " cur" : ""}">${words(b.x.slice(s, e), reps)}</span>`;
      })
      .join("");
    return head + html + "</div>";
  }

  // A text position inside a block, as a DOM node and offset.
  function locate(el, o) {
    const walk = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
    let n, last = null;
    while ((n = walk.nextNode())) {
      if (o <= n.length) return [n, o];
      o -= n.length;
      last = n;
    }
    return last ? [last, last.length] : [el, 0];
  }

  function render() {
    if (!blocks.length) blocks = [{ t: "p", x: "" }];
    caret.b = Math.max(0, Math.min(caret.b, blocks.length - 1));
    caret.o = Math.max(0, Math.min(caret.o, blocks[caret.b].x.length));
    doc.innerHTML = blocks.map(blockHTML).join("");
    const [n, o] = locate(doc.children[caret.b], caret.o);
    if (focused) {
      getSelection().collapse(n, o);
    } else {
      const mark = document.createElement("span");
      mark.className = "caret";
      mark.contentEditable = "false";
      const r = document.createRange();
      r.setStart(n, o);
      r.insertNode(mark);
    }
    for (const el of dev.querySelectorAll(".tab-name")) el.textContent = blocks[0].x || "Untitled";
    count();
    follow();
  }

  // Where the caret is, in blocks, read from the selection.
  function readCaret() {
    const sel = getSelection();
    if (!sel.rangeCount || !doc.contains(sel.focusNode)) return null;
    const kids = [...doc.children];
    if (sel.focusNode === doc) {
      const b = Math.min(sel.focusOffset, kids.length - 1);
      return sel.focusOffset >= kids.length ? { b, o: kids[b].textContent.length } : { b, o: 0 };
    }
    let top = sel.focusNode;
    while (top.parentNode !== doc) top = top.parentNode;
    const b = kids.indexOf(top);
    if (b < 0) return null;
    const r = document.createRange();
    r.setStart(top, 0);
    r.setEnd(sel.focusNode, sel.focusOffset);
    return { b, o: r.toString().length };
  }

  // After the browser edits the page itself, read the blocks back from it.
  function sync() {
    const c = readCaret();
    const next = [];
    for (const node of doc.childNodes) {
      const text = node.textContent.replace(/\u00a0/g, " ").replace(/\n/g, "");
      if (node.nodeType === 1 && node.dataset && node.dataset.t) next.push({ t: node.dataset.t, x: text });
      else if (text) next.push({ t: "p", x: text });
    }
    blocks = next;
    if (c) caret = c;
    // Markdown input rules: "# ", "## " and "- " at the start of a paragraph.
    const b = blocks[caret.b];
    const m = b && b.t === "p" && caret.o >= 2 && b.x.match(/^(##?|[-*]) /);
    if (m) {
      b.t = m[1] === "#" ? "h1" : m[1] === "##" ? "h2" : "li";
      b.x = b.x.slice(m[0].length);
      caret.o -= m[0].length;
    }
    render();
    typed();
  }

  function insertText(text) {
    const lines = text.replace(/\r/g, "").split("\n");
    const b = blocks[caret.b];
    const after = b.x.slice(caret.o);
    b.x = b.x.slice(0, caret.o) + lines[0];
    let at = caret.b, o = b.x.length;
    for (const line of lines.slice(1)) {
      blocks.splice(++at, 0, { t: "p", x: line });
      o = line.length;
    }
    blocks[at].x += after;
    caret = { b: at, o };
    render();
    typed();
  }

  function split() {
    const b = blocks[caret.b];
    if (b.t === "li" && !b.x) b.t = "p";
    else if (caret.o === 0 && b.x) {
      blocks.splice(caret.b, 0, { t: "p", x: "" });
      caret.b++;
    } else {
      blocks.splice(caret.b + 1, 0, { t: b.t === "li" ? "li" : "p", x: b.x.slice(caret.o) });
      b.x = b.x.slice(0, caret.o);
      caret = { b: caret.b + 1, o: 0 };
    }
    render();
    typed();
  }

  // Undo history: one step per pause in typing, kept in this page only.
  const undo = [], redo = [];
  let lastSnap = 0;
  function snapshot(force) {
    const now = Date.now();
    if (!force && now - lastSnap < 900) return;
    lastSnap = now;
    undo.push(JSON.stringify({ blocks, caret }));
    if (undo.length > 200) undo.shift();
    redo.length = 0;
  }
  function history(back) {
    const from = back ? undo : redo, to = back ? redo : undo;
    const s = from.pop();
    if (!s) return;
    to.push(JSON.stringify({ blocks, caret }));
    ({ blocks, caret } = JSON.parse(s));
    lastSnap = 0;
    render();
  }

  doc.addEventListener("beforeinput", (e) => {
    stopAuto();
    const t = e.inputType;
    if (composing && t !== "insertParagraph") return;
    if (t === "historyUndo" || t === "historyRedo") {
      e.preventDefault();
      history(t === "historyUndo");
      return;
    }
    const sel = getSelection();
    if (!sel.isCollapsed && /^(insertParagraph|insertLineBreak|insertFromPaste|insertFromDrop)$/.test(t)) {
      snapshot(true);
      document.execCommand("delete");
    }
    const c = readCaret();
    if (c) caret = c;
    if (t === "insertParagraph" || t === "insertLineBreak") {
      e.preventDefault();
      snapshot(true);
      split();
    } else if (t === "insertFromPaste" || t === "insertFromDrop") {
      e.preventDefault();
      const text = ((e.dataTransfer && e.dataTransfer.getData("text/plain")) || "").slice(0, 4000);
      if (text) (snapshot(true), insertText(text));
    } else if (sel.isCollapsed && t === "deleteContentBackward" && caret.o === 0) {
      e.preventDefault();
      snapshot(true);
      const b = blocks[caret.b];
      if (b.t !== "p") b.t = "p";
      else if (caret.b > 0) {
        const prev = blocks[caret.b - 1];
        caret = { b: caret.b - 1, o: prev.x.length };
        prev.x += b.x;
        blocks.splice(caret.b + 1, 1);
      }
      render();
      typed();
    } else if (sel.isCollapsed && t === "deleteContentForward" && caret.o === blocks[caret.b].x.length && caret.b < blocks.length - 1) {
      e.preventDefault();
      snapshot(true);
      blocks[caret.b].x += blocks[caret.b + 1].x;
      blocks.splice(caret.b + 1, 1);
      render();
      typed();
    } else snapshot(false);
  });
  doc.addEventListener("input", () => composing || sync());
  doc.addEventListener("compositionstart", () => (composing = true));
  doc.addEventListener("compositionend", () => {
    composing = false;
    sync();
  });
  doc.addEventListener("focus", () => {
    focused = true;
    stopAuto();
    // Wait for the click to place the selection, then drop the drawn caret.
    setTimeout(() => {
      const c = readCaret();
      if (c) caret = c;
      render();
    });
  });
  doc.addEventListener("blur", () => {
    focused = false;
    render();
  });
  // Clicking or arrowing moves the current sentence in focus mode.
  document.addEventListener("selectionchange", () => {
    if (!focused || composing) return;
    const c = readCaret();
    if (!c || (c.b === caret.b && c.o === caret.o) || !getSelection().isCollapsed) return;
    caret = c;
    const el = doc.children[c.b];
    const prev = doc.querySelector(".s.cur");
    if (prev) prev.classList.remove("cur");
    let o = 0;
    for (const s of el.querySelectorAll(".s")) {
      const end = o + s.textContent.length;
      if (c.o >= o && c.o <= end) {
        s.classList.add("cur");
        break;
      }
      o = end;
    }
    follow();
  });

  // The app's own shortcuts, while the instrument has focus.
  dev.addEventListener("keydown", (e) => {
    const mod = e.metaKey || e.ctrlKey;
    if (!mod || e.altKey) return;
    const k = e.code;
    if (k === "KeyZ" && focused) history(!e.shiftKey);
    else if (k === "KeyY" && focused) history(false);
    else if (e.shiftKey && k === "KeyF") press("focus");
    else if (e.shiftKey && k === "KeyT") press("type");
    else if (e.shiftKey && k === "KeyH") press("hl");
    else if (k === "Equal" || k === "NumpadAdd") setSize(state.size + 1);
    else if (k === "Minus" || k === "NumpadSubtract") setSize(state.size - 1);
    else return;
    e.preventDefault();
  });

  // Keep the caret's line in view; in typewriter mode, at 40% of the height.
  let vph = 0;
  function follow() {
    const h = vp.clientHeight;
    if (h !== vph) doc.style.setProperty("--vph", (vph = h) + "px");
    let rect;
    const mark = doc.querySelector(".caret");
    if (mark) rect = mark.getBoundingClientRect();
    else {
      const sel = getSelection();
      if (sel.rangeCount) rect = sel.getRangeAt(0).getClientRects()[0];
      if (!rect && doc.children[caret.b]) rect = doc.children[caret.b].getBoundingClientRect();
    }
    if (!rect) return;
    const y = rect.top - vp.getBoundingClientRect().top + vp.scrollTop;
    let top;
    if (state.type) top = y + rect.height / 2 - h * 0.4;
    else if (y < vp.scrollTop + 32) top = y - 32;
    else if (y + rect.height > vp.scrollTop + h - 56) top = y + rect.height - h + 56;
    else return;
    if (Math.abs(top - vp.scrollTop) < 2) return;
    vp.scrollTo({ top, behavior: reduce ? "auto" : "smooth" });
  }

  // Counts as the app's status line gives them, and Flesch reading ease.
  function count() {
    const text = blocks.map((b) => b.x).join("\n");
    const n = (text.match(/[\p{L}\p{N}][\p{L}\p{N}'’-]*/gu) || []).length;
    let chars = 0;
    for (const ch of text) if (!/\s/.test(ch)) chars++;
    let parts = `<span>${n} words</span><span>${chars} characters</span><span>${n ? Math.max(1, Math.round(n / 230)) : 0} min read</span>`;
    if (state.hl) {
      const score = ease(text);
      const label = score >= 90 ? "very easy" : score >= 80 ? "easy" : score >= 70 ? "fairly easy" : score >= 60 ? "plain English" : score >= 50 ? "fairly hard" : score >= 30 ? "hard" : "very hard";
      parts += `<span>Readability ${score}, ${label}</span>`;
    }
    status.innerHTML = parts;
    lcdWords.textContent = String(n).padStart(4, "0");
  }
  function ease(text) {
    let w = 0, syl = 0, sent = 0;
    for (const s of text.split(/[.!?…]+(?=[\s"'”’)\]]|$)|\n+/)) {
      let found = 0;
      for (const [word] of s.matchAll(/[a-z]+/gi)) (found++, (syl += syllables(word.toLowerCase())));
      if (found) (sent++, (w += found));
    }
    if (!w) return 100;
    return Math.round(Math.min(100, Math.max(0, 206.835 - 1.015 * (w / sent) - 84.6 * (syl / w))));
  }
  function syllables(w) {
    if (w.length <= 3) return 1;
    let end = w.length;
    const last = w[end - 1];
    const trail = last === "e" ? 1 : (last === "s" || last === "d") && w[end - 2] === "e" ? 2 : 0;
    if (trail && !/[aeiouy]/.test(w[end - trail - 1]) && w[end - trail - 1] !== "l") end -= trail;
    let groups = 0, inVowel = false;
    for (let i = w[0] === "y" ? 1 : 0; i < end; i++) {
      const v = /[aeiouy]/.test(w[i]);
      if (v && !inVowel) groups++;
      inVowel = v;
    }
    return Math.max(1, groups);
  }

  // Typing hides the status line, as in the app, and feeds the LCD's meter.
  const hits = [];
  let hushTimer = 0;
  function typed(byDemo) {
    hits.push(Date.now());
    screen.classList.add("typing");
    status.classList.add("hush");
    lcdRec.classList.add("on");
    if (!byDemo) for (const c of dev.querySelectorAll(".chrome.show")) c.classList.remove("show");
    clearTimeout(hushTimer);
    hushTimer = setTimeout(() => {
      screen.classList.remove("typing");
      status.classList.remove("hush");
      lcdRec.classList.remove("on");
    }, 1300);
  }
  const levels = bars.map(() => 0);
  setInterval(() => {
    const now = Date.now();
    while (hits.length && now - hits[0] > 8000) hits.shift();
    const wpm = Math.round((hits.length / 5) * (60 / 8));
    lcdWpm.textContent = String(Math.min(wpm, 999)).padStart(3, "0");
    const recent = hits.filter((t) => now - t < 500).length;
    levels.shift();
    levels.push(Math.min(1, recent / 8));
    bars.forEach((bar, i) => {
      bar.style.height = Math.max(2, Math.round(levels[i] * 26)) + "px";
      bar.classList.toggle("hot", levels[i] > 0.7);
    });
  }, 500);

  // A message on the LCD's top line for a moment.
  let msgTimer = 0;
  const idle = lcdMsg.textContent;
  function flash(text) {
    lcdMsg.textContent = text;
    clearTimeout(msgTimer);
    msgTimer = setTimeout(() => (lcdMsg.textContent = idle), 1400);
  }

  function apply() {
    screen.classList.toggle("focus", state.focus);
    screen.classList.toggle("tw", state.type);
    screen.classList.toggle("hl", state.hl);
    screen.dataset.theme = state.dark ? "dark" : "light";
    for (const key of keys) {
      const on = state[key.dataset.k];
      key.setAttribute("aria-pressed", String(on));
      key.parentNode.classList.toggle("on", on);
    }
    for (const f of dev.querySelectorAll(".lcd-flags i")) f.classList.toggle("on", state[f.dataset.f]);
    count();
    requestAnimationFrame(follow);
  }
  function press(k) {
    state[k] = !state[k];
    const key = keys.find((el) => el.dataset.k === k);
    key.classList.add("press");
    setTimeout(() => key.classList.remove("press"), 120);
    apply();
    flash(`${NAMES[k]} ${k === "dark" ? (state.dark ? "on" : "off") : state[k] ? "on" : "off"}`);
  }
  for (const key of keys) {
    // Pressing a key leaves the writer's caret where it was.
    key.addEventListener("mousedown", (e) => e.preventDefault());
    key.addEventListener("click", () => press(key.dataset.k));
  }

  // The knob sets the text size, like Bigger Text and Smaller Text.
  function setSize(v, quiet) {
    v = Math.max(13, Math.min(21, v));
    if (v === state.size && !quiet) return;
    state.size = v;
    doc.style.fontSize = v + "px";
    knob.style.setProperty("--a", -135 + ((v - 13) / 8) * 270 + "deg");
    knob.setAttribute("aria-valuenow", String(v));
    knob.setAttribute("aria-valuetext", v + " point");
    if (!quiet) flash(`size ${v}`);
    setTimeout(follow, 220);
  }
  knob.addEventListener("mousedown", (e) => e.preventDefault());
  knob.addEventListener("pointerdown", (e) => {
    knob.setPointerCapture(e.pointerId);
    const x0 = e.clientX, y0 = e.clientY, v0 = state.size;
    const move = (m) => setSize(v0 + Math.round((y0 - m.clientY + (m.clientX - x0)) / 16));
    const up = () => (knob.removeEventListener("pointermove", move), knob.removeEventListener("pointerup", up));
    knob.addEventListener("pointermove", move);
    knob.addEventListener("pointerup", up);
  });
  let wheel = 0;
  knob.addEventListener("wheel", (e) => {
    e.preventDefault();
    wheel += e.deltaY;
    if (Math.abs(wheel) > 40) (setSize(state.size + (wheel < 0 ? 1 : -1)), (wheel = 0));
  }, { passive: false });
  knob.addEventListener("keydown", (e) => {
    const step = { ArrowUp: 1, ArrowRight: 1, ArrowDown: -1, ArrowLeft: -1 }[e.key];
    if (step) setSize(state.size + step);
    else if (e.key === "Home") setSize(13);
    else if (e.key === "End") setSize(21);
    else return;
    e.preventDefault();
  });

  // The window's edges reveal tabs, the library and the formatting bar.
  if (hover) {
    const top = $(".chrome.top"), left = $(".chrome.left"), bottom = $(".chrome.bottom");
    screen.addEventListener("pointermove", (e) => {
      const r = screen.getBoundingClientRect();
      const x = e.clientX - r.left, y = e.clientY - r.top;
      top.classList.toggle("show", y < 30 || (top.classList.contains("show") && y < 40));
      left.classList.toggle("show", x < 24 || (left.classList.contains("show") && x < 214));
      bottom.classList.toggle("show", r.height - y < 30 || (bottom.classList.contains("show") && r.height - y < 64));
    });
    screen.addEventListener("pointerleave", () => [top, left, bottom].forEach((c) => c.classList.remove("show")));
  }

  // Someone typing: the paragraph writes itself once the instrument is in view.
  function stopAuto() {
    if (auto !== null) clearTimeout(auto);
    auto = null;
  }
  function startAuto() {
    let i = 0;
    const step = () => {
      if (i >= script.length || focused) return (auto = null);
      const ch = script[i++];
      const b = blocks[TYPED];
      b.x += ch;
      caret = { b: TYPED, o: b.x.length };
      render();
      typed(true);
      auto = setTimeout(step, /[.:”]/.test(ch) ? 480 : ch === "," ? 260 : ch === " " ? 90 + Math.random() * 60 : 45 + Math.random() * 85);
    };
    auto = setTimeout(step, 700);
  }

  setSize(state.size, true);
  apply();
  render();
  if (!reduce) {
    dev.classList.add("boot");
    setTimeout(() => dev.classList.remove("boot"), 1300);
    const io = new IntersectionObserver((entries) => {
      if (!entries[0].isIntersecting) return;
      io.disconnect();
      startAuto();
    }, { threshold: 0.35 });
    io.observe(dev);
  }
  new ResizeObserver(() => follow()).observe(vp);
}

export default handler;
