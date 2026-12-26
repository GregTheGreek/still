// still.gregthegreek.com: one page that offers the newest Still release.
//
// The page is rendered from GitHub's releases API on each request (cached for
// five minutes), so a new release shows up here without editing this file.
// Downloads link to the release files on GitHub, the same files the in-app
// updater uses. Screenshots and fonts are served from this repository's main
// branch, so the page matches the README.

const REPO = "GregTheGreek/still";
const RAW = `https://raw.githubusercontent.com/${REPO}/main`;
const RELEASES_PAGE = `https://github.com/${REPO}/releases`;
const RELEASES_TTL = 300;
const STATIC_TTL = 86400;

// Files the page may serve from the repository, by the path it serves them at.
const STATIC_FILES = {
  "/img/still-light.png": ["docs/images/still-light.png", "image/png"],
  "/img/still-dark.png": ["docs/images/still-dark.png", "image/png"],
  "/img/hover-chrome.gif": ["docs/images/hover-chrome.gif", "image/gif"],
  "/img/icon.png": ["src-tauri/icons/128x128@2x.png", "image/png"],
  "/fonts/sans.woff2": ["src/styles/fonts/IBMPlexSans-Regular.woff2", "font/woff2"],
  "/fonts/sans-bold.woff2": ["src/styles/fonts/IBMPlexSans-Bold.woff2", "font/woff2"],
  "/fonts/serif.woff2": ["src/styles/fonts/IBMPlexSerif-Regular.woff2", "font/woff2"],
  "/fonts/mono.woff2": ["src/styles/fonts/IBMPlexMono-Regular.woff2", "font/woff2"],
};

// The builds people download, by file ending. The updater's .tar.gz, .sig and
// latest.json files are left out.
const BUILDS = [
  { key: "mac", ending: ".dmg", label: "macOS", detail: "Apple silicon, macOS 13 or later" },
  { key: "appimage", ending: ".AppImage", label: "Linux AppImage", detail: "x86_64, needs WebKitGTK 4.1" },
  { key: "deb", ending: ".deb", label: "Linux .deb", detail: "Debian and Ubuntu, x86_64" },
];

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
        headers: { "content-type": file[1], "cache-control": `public, max-age=${STATIC_TTL}` },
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
  new Date(iso).toLocaleDateString("en-US", { year: "numeric", month: "long", day: "numeric", timeZone: "UTC" });

const formatSize = (bytes) => `${(bytes / 1048576).toFixed(1)}&nbsp;MB`;

function renderDownloads(releases, withOthers) {
  const latest = releases?.[0];
  const builds = latest ? buildsOf(latest) : [];
  const mac = builds.find((b) => b.key === "mac");
  const others = builds.filter((b) => b.key !== "mac");

  if (!latest || !mac) {
    return `
      <a class="button" href="${RELEASES_PAGE}/latest">Download for Mac</a>
      <p class="meta">From the latest release on GitHub.</p>`;
  }

  const linux = others.length
    ? `<ul class="builds">${others
        .map(
          (b) => `
        <li><a href="/download/${b.key}">${escape(b.label)}</a>
          <span class="meta">${escape(b.detail)} · ${formatSize(b.size)}</span></li>`,
        )
        .join("")}
      </ul>`
    : `<p class="meta">Linux builds (.deb and AppImage) arrive in a coming release. Until then you can
        <a href="https://github.com/${REPO}#build-from-source">build Still from source</a>.</p>`;

  return `
      <a class="button" href="/download/mac">Download for Mac</a>
      <p class="meta">Version ${escape(version(latest))} · ${escape(mac.detail)} · ${formatSize(mac.size)}</p>${
        withOthers ? "" : `<p class="meta"><a href="#download">Other builds and versions</a></p>`
      }${withOthers ? `
      <section class="other">
        <h3>Other builds</h3>
        ${linux}
      </section>` : ""}`;
}

function renderOlder(releases) {
  if (!releases || releases.length < 2) return "";
  const rows = releases
    .slice(1)
    .map((release) => {
      const links = buildsOf(release)
        .map((b) => `<a href="${escape(b.url)}">${escape(b.label)}</a>`)
        .join(" · ");
      return `
        <li><a class="version" href="${escape(release.html_url)}">${escape(version(release))}</a>
          <span class="meta">${formatDate(release.published_at)}</span>
          <span class="files">${links}</span></li>`;
    })
    .join("");
  return `
    <section id="older">
      <h2>Older versions</h2>
      <ul class="older">${rows}</ul>
      <p class="meta"><a href="${RELEASES_PAGE}">Release notes on GitHub</a></p>
    </section>`;
}

function renderPage(releases) {
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Still, a quiet writing app</title>
<meta name="description" content="Still is a quiet writing app for macOS. Plain Markdown files, formatting as you type, and nothing on screen but your words.">
<meta property="og:title" content="Still, a quiet writing app">
<meta property="og:description" content="Plain Markdown files, formatting as you type, and nothing on screen but your words.">
<meta property="og:image" content="https://still.gregthegreek.com/img/still-light.png">
<meta name="color-scheme" content="light dark">
<link rel="icon" type="image/png" href="/img/icon.png">
<style>
@font-face { font-family: "IBM Plex Sans"; src: url("/fonts/sans.woff2") format("woff2"); font-weight: 400; font-display: swap; }
@font-face { font-family: "IBM Plex Sans"; src: url("/fonts/sans-bold.woff2") format("woff2"); font-weight: 700; font-display: swap; }
@font-face { font-family: "IBM Plex Serif"; src: url("/fonts/serif.woff2") format("woff2"); font-weight: 400; font-display: swap; }
@font-face { font-family: "IBM Plex Mono"; src: url("/fonts/mono.woff2") format("woff2"); font-weight: 400; font-display: swap; }
:root {
  --paper: #fbfbfa; --ink: #1d1d1f; --faint: #8a8a8e; --line: rgba(29,29,31,.1); --accent: #007aff;
}
@media (prefers-color-scheme: dark) {
  :root { --paper: #1b1b1d; --ink: #e6e6e3; --faint: #7e7e83; --line: rgba(230,230,227,.12); --accent: #0a84ff; }
}
* { box-sizing: border-box; }
html { background: var(--paper); color: var(--ink); -webkit-font-smoothing: antialiased; }
body { margin: 0; font: 17px/1.6 "IBM Plex Sans", system-ui, sans-serif; }
a { color: inherit; text-decoration-color: var(--faint); text-underline-offset: 3px; }
a:hover { text-decoration-color: var(--ink); }
.column { max-width: 640px; margin: 0 auto; padding: 0 24px; }
header.column { padding-top: 96px; padding-bottom: 40px; text-align: center; }
header img.icon { width: 72px; height: 72px; }
h1 { font: 400 56px/1.1 "IBM Plex Serif", Georgia, serif; margin: 16px 0 12px; letter-spacing: -.01em; }
.lede { font-size: 20px; margin: 0 auto 32px; max-width: 30em; }
.button {
  display: inline-block; padding: 12px 28px; border-radius: 10px; background: var(--ink); color: var(--paper);
  text-decoration: none; font-weight: 700; font-size: 16px;
}
.button:hover { opacity: .85; }
.meta { color: var(--faint); font-size: 14px; }
header .meta { margin: 12px 0 0; }
.shot { display: block; max-width: 940px; margin: 24px auto 72px; padding: 0 24px; }
.shot img { width: 100%; height: auto; display: block; }
h2 { font: 400 28px/1.3 "IBM Plex Serif", Georgia, serif; margin: 64px 0 16px; }
h3 { font-size: 14px; font-weight: 700; text-transform: uppercase; letter-spacing: .06em; color: var(--faint); margin: 0 0 8px; }
ul.features { padding: 0; list-style: none; }
ul.features li { margin: 0 0 14px; }
ul.features b { font-weight: 700; }
figure { margin: 32px 0 0; }
figure img { width: 100%; height: auto; border-radius: 10px; border: 1px solid var(--line); }
figcaption { color: var(--faint); font-size: 14px; margin-top: 8px; }
code { font: 15px "IBM Plex Mono", ui-monospace, monospace; }
#download { text-align: center; }
.other { margin: 40px auto 0; max-width: 28em; text-align: center; }
ul.builds, ul.older { list-style: none; padding: 0; margin: 0; }
ul.builds li { margin: 0 0 6px; }
ul.builds .meta { display: block; }
ul.older li { display: flex; flex-wrap: wrap; gap: 4px 16px; align-items: baseline; padding: 10px 0; border-top: 1px solid var(--line); }
ul.older .version { font-family: "IBM Plex Mono", ui-monospace, monospace; min-width: 4.5em; }
ul.older .files { margin-left: auto; font-size: 15px; }
.note { border-top: 1px solid var(--line); margin-top: 40px; padding-top: 20px; font-size: 15px; text-align: left; }
footer { margin: 96px 0 48px; color: var(--faint); font-size: 14px; text-align: center; }
@media (max-width: 560px) {
  header.column { padding-top: 56px; }
  h1 { font-size: 44px; }
  .lede { font-size: 18px; }
  ul.older .files { margin-left: 0; width: 100%; }
}
</style>
</head>
<body>
<header class="column">
  <img class="icon" src="/img/icon.png" alt="">
  <h1>Still</h1>
  <p class="lede">A quiet writing app. Plain Markdown files, formatting as you type, and nothing on screen but your words.</p>
  ${renderDownloads(releases, false)}
</header>

<picture class="shot">
  <source media="(prefers-color-scheme: dark)" srcset="/img/still-dark.png">
  <img src="/img/still-light.png" width="1400" height="997" alt="Still showing an essay in a single column of text, with only a word count at the bottom of the window">
</picture>

<main class="column">
  <ul class="features">
    <li><b>Plain files.</b> Every document is one <code>.md</code> file in a folder you own, on your Mac or in iCloud Drive. Still saves as you type.</li>
    <li><b>Formatting as you type.</b> Headings, bold, lists, quotes, tables and footnotes take effect as you write them, and the markers step out of the way.</li>
    <li><b>Nothing on screen but your words.</b> Tabs, the library and the formatting bar appear when the pointer reaches the window's edges, then fade as you type.</li>
    <li><b>Writing modes.</b> Focus mode, typewriter mode, an outline of your headings, find and replace, light and dark themes.</li>
    <li><b>Syntax Highlight and Style Check.</b> See adjectives, adverbs and repeated words, a readability score, and plain-English suggestions. Both run on your Mac.</li>
    <li><b>Optional AI, off by default.</b> Bring your own provider for margin notes and suggested edits. It never writes in your document without your say.</li>
  </ul>

  <figure>
    <img src="/img/hover-chrome.gif" width="1000" height="690" loading="lazy" alt="The pointer reveals tabs, the library and the formatting bar, then they fade as the writer types">
    <figcaption>Move the pointer to an edge for your tabs, the library or the formatting bar. Start typing and they fade away.</figcaption>
  </figure>

  <section id="download">
    <h2>Download</h2>
    ${renderDownloads(releases, true)}
    <p class="note">Still isn't signed by Apple yet, so macOS blocks the first launch. Open <b>System Settings › Privacy &amp; Security</b>, scroll down, and choose <b>Open Anyway</b> next to Still. Updates from Settings › About don't ask again.</p>
  </section>

  ${renderOlder(releases)}
</main>

<footer class="column">
  Still is open source under Apache-2.0 · <a href="https://github.com/${REPO}">Source on GitHub</a>
</footer>
</body>
</html>`;
}

export default handler;
