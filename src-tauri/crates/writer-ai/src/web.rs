// Adapted from Textus (https://github.com/CatVinci-Studio/Textus), src-tauri/crates/ai/src/web/{search,fetch,scholar,sources}.rs, commit e25b701.
// Copyright (c) 2026 CatVinci Studio and the Textus contributors. MIT License; see THIRD_PARTY_NOTICES.md.

//! Writer's web tools (section 10): `search_web` through the service the
//! writer chose, `search_papers` through OpenAlex and arXiv, `fetch_page`
//! for public pages only, and `check_quote`. Every source a turn sees gets a
//! number in its source book, and a budget caps the calls.

use std::collections::HashMap;
use std::net::{IpAddr, SocketAddr};
use std::path::PathBuf;
use std::sync::{Arc, Mutex};
use std::time::Duration;

use regex::Regex;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::sync::LazyLock;

use crate::grounding::{self, Check};
use crate::providers::{search_account, ToolFuture, TurnTool};
use crate::sentences::Sentence;
use crate::util::{clip, fnv1a64, now_ms, write_atomic};
use crate::{Ctx, Source, Stance};

pub const MAX_PAGE_CHARS: usize = 30_000;
const MAX_BODY_BYTES: usize = 8 * 1024 * 1024;
const MAX_REDIRECTS: usize = 5;
const SEARCH_CACHE_MS: u64 = 5 * 60 * 1000;
const PAGE_CACHE_MS: u64 = 24 * 3600 * 1000;
const RESULTS: usize = 6;
const ABSTRACT_CHARS: usize = 600;

pub const REFUSED: &str = "That address is on this computer or a private network; fetch_page only reads public web pages.";

// Addresses -----------------------------------------------------------------

/// Whether an address is on the public internet.
pub fn is_public(ip: IpAddr) -> bool {
    match ip {
        IpAddr::V4(v4) => {
            let o = v4.octets();
            !(v4.is_loopback()
                || v4.is_private()
                || v4.is_link_local()
                || v4.is_unspecified()
                || v4.is_broadcast()
                || v4.is_multicast()
                || v4.is_documentation()
                || o[0] == 0
                || (o[0] == 100 && (64..128).contains(&o[1]))
                || (o[0] == 198 && (o[1] == 18 || o[1] == 19))
                || o[0] >= 240)
        }
        IpAddr::V6(v6) => {
            if let Some(v4) = v6.to_ipv4_mapped() {
                return is_public(IpAddr::V4(v4));
            }
            let s = v6.segments();
            !(v6.is_loopback()
                || v6.is_unspecified()
                || v6.is_multicast()
                || (s[0] & 0xfe00) == 0xfc00
                || (s[0] & 0xffc0) == 0xfe80)
        }
    }
}

fn is_local_name(host: &str) -> bool {
    let h = host.trim_end_matches('.').to_ascii_lowercase();
    h == "localhost"
        || [".localhost", ".local", ".internal", ".home.arpa", ".lan"]
            .iter()
            .any(|s| h.ends_with(s))
        || !h.contains('.')
}

/// The address to fetch: https (http is upgraded), no credentials.
pub fn target(raw: &str) -> Result<reqwest::Url, String> {
    let mut url = reqwest::Url::parse(raw.trim())
        .map_err(|_| format!("Not a web address: {}", raw.trim()))?;
    match url.scheme() {
        "https" => {}
        "http" => {
            let _ = url.set_scheme("https");
            if url.port() == Some(80) {
                let _ = url.set_port(None);
            }
        }
        _ => return Err("fetch_page reads http and https addresses only.".into()),
    }
    if !url.username().is_empty() || url.password().is_some() {
        return Err("fetch_page doesn't send user names or passwords.".into());
    }
    url.set_fragment(None);
    Ok(url)
}

/// A client pinned to the checked addresses of the URL's host, so a second
/// DNS answer can't point the connection somewhere private.
async fn pinned_client(url: &reqwest::Url) -> Result<reqwest::Client, String> {
    let host = url.host_str().ok_or(REFUSED)?.to_string();
    let port = url.port_or_known_default().unwrap_or(443);
    let builder = reqwest::Client::builder()
        .connect_timeout(Duration::from_secs(10))
        .timeout(Duration::from_secs(30))
        .redirect(reqwest::redirect::Policy::none())
        .no_proxy()
        .user_agent("Writer (macOS writing app)");
    let literal: Option<IpAddr> = host
        .trim_start_matches('[')
        .trim_end_matches(']')
        .parse()
        .ok();
    if let Some(ip) = literal {
        return if is_public(ip) {
            builder.build().map_err(|e| e.to_string())
        } else {
            Err(REFUSED.into())
        };
    }
    if is_local_name(&host) {
        return Err(REFUSED.into());
    }
    let addrs: Vec<SocketAddr> = tokio::net::lookup_host((host.as_str(), port))
        .await
        .map_err(|_| format!("Couldn't find the site {host}."))?
        .collect();
    if addrs.is_empty() || !addrs.iter().all(|a| is_public(a.ip())) {
        return Err(if addrs.is_empty() {
            format!("Couldn't find the site {host}.")
        } else {
            REFUSED.into()
        });
    }
    builder
        .resolve_to_addrs(&host, &addrs)
        .build()
        .map_err(|e| e.to_string())
}

/// Whether `fetch_page` follows a redirect: on the same site, or out of a
/// DOI link, whose purpose is to send readers to the publisher. Every hop
/// still has to pass the public-address check.
fn may_follow(from: &reqwest::Url, to: &reqwest::Url) -> bool {
    let doi = matches!(from.host_str(), Some("doi.org" | "dx.doi.org"));
    doi || same_site(from, to)
}

fn same_site(a: &reqwest::Url, b: &reqwest::Url) -> bool {
    let host = |u: &reqwest::Url| {
        u.host_str()
            .map(|h| h.trim_start_matches("www.").to_ascii_lowercase())
    };
    host(a) == host(b) && a.port_or_known_default() == b.port_or_known_default()
}

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq)]
pub struct Page {
    pub url: String,
    pub title: String,
    pub text: String,
}

/// Readable text from HTML: headings, paragraphs, list items and the like,
/// without scripts, navigation or footers.
pub fn html_text(html: &str) -> (String, String) {
    let doc = dom_query::Document::from(html);
    let title = doc.select("title").text().trim().to_string();
    doc.select("script, style, noscript, nav, footer, header, aside, form, svg, iframe")
        .remove();
    let mut lines: Vec<String> = Vec::new();
    for node in doc
        .select("h1, h2, h3, h4, h5, h6, p, li, blockquote, pre, td, th, figcaption, dt, dd")
        .iter()
    {
        let text = node.text().split_whitespace().collect::<Vec<_>>().join(" ");
        if !text.is_empty() && lines.last() != Some(&text) {
            lines.push(text);
        }
    }
    let mut text = lines.join("\n");
    if text.trim().is_empty() {
        text = doc
            .select("body")
            .text()
            .split_whitespace()
            .collect::<Vec<_>>()
            .join(" ");
    }
    (title, text)
}

async fn fetch_now(raw: &str) -> Result<Page, String> {
    let mut url = target(raw)?;
    for _ in 0..=MAX_REDIRECTS {
        let client = pinned_client(&url).await?;
        let mut response = client
            .get(url.clone())
            .header(
                reqwest::header::ACCEPT,
                "text/html,application/xhtml+xml,text/plain;q=0.9,*/*;q=0.5",
            )
            .send()
            .await
            .map_err(|e| {
                if e.is_timeout() {
                    format!("{} took too long to answer.", url.host_str().unwrap_or(""))
                } else {
                    format!("Couldn't reach {}.", url.host_str().unwrap_or(""))
                }
            })?;
        let status = response.status();
        if status.is_redirection() {
            let next = response
                .headers()
                .get(reqwest::header::LOCATION)
                .and_then(|l| l.to_str().ok())
                .and_then(|l| url.join(l).ok())
                .ok_or_else(|| format!("The page redirected without saying where ({status})."))?;
            let next = target(next.as_str())?;
            if !may_follow(&url, &next) {
                return Err(format!("The page moved to another site: {next}. Fetch that address if it is the source."));
            }
            url = next;
            continue;
        }
        if !status.is_success() {
            return Err(format!("The site answered {status}."));
        }
        let content_type = response
            .headers()
            .get(reqwest::header::CONTENT_TYPE)
            .and_then(|v| v.to_str().ok())
            .unwrap_or("")
            .to_ascii_lowercase();
        let mut body = Vec::new();
        while let Some(chunk) = response.chunk().await.map_err(|e| e.to_string())? {
            body.extend_from_slice(&chunk);
            if body.len() > MAX_BODY_BYTES {
                return Err("The page is too large to read.".into());
            }
        }
        let mime = content_type
            .split(';')
            .next()
            .unwrap_or("")
            .trim()
            .to_string();
        let raw_text = String::from_utf8_lossy(&body).into_owned();
        let (title, text) = if mime == "text/html"
            || mime == "application/xhtml+xml"
            || (mime.is_empty() && raw_text.to_ascii_lowercase().contains("<html"))
        {
            html_text(&raw_text)
        } else if mime.starts_with("text/")
            || mime.is_empty()
            || mime.contains("json")
            || mime.contains("xml")
        {
            (String::new(), raw_text)
        } else {
            return Err(format!(
                "This address is a file fetch_page can't read ({mime})."
            ));
        };
        let text = text.trim();
        if text.is_empty() {
            return Err(
                "The page has no readable text; it may need JavaScript to show anything.".into(),
            );
        }
        return Ok(Page {
            url: url.to_string(),
            title,
            text: clip(text, MAX_PAGE_CHARS).to_string(),
        });
    }
    Err("The page redirected too many times.".into())
}

// Search --------------------------------------------------------------------

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq)]
pub struct Hit {
    pub title: String,
    pub url: String,
    pub snippet: String,
}

fn text(v: &Value, key: &str) -> String {
    v.get(key)
        .and_then(Value::as_str)
        .unwrap_or("")
        .trim()
        .to_string()
}

static TAGS: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"<[^>]+>").unwrap());

/// A search service's answer as hits.
pub fn parse_hits(service: &str, value: &Value) -> Vec<Hit> {
    let list = |pointer: &str| {
        value
            .pointer(pointer)
            .and_then(Value::as_array)
            .cloned()
            .unwrap_or_default()
    };
    let hit = |title: String, url: String, snippet: String| Hit {
        title: TAGS.replace_all(&title, "").into_owned(),
        url,
        snippet: TAGS.replace_all(&snippet, "").into_owned(),
    };
    let hits: Vec<Hit> = match service {
        "brave" => list("/web/results")
            .iter()
            .map(|r| hit(text(r, "title"), text(r, "url"), text(r, "description")))
            .collect(),
        "tavily" => list("/results")
            .iter()
            .map(|r| hit(text(r, "title"), text(r, "url"), text(r, "content")))
            .collect(),
        "exa" => list("/results")
            .iter()
            .map(|r| {
                let snippet = r
                    .pointer("/highlights/0")
                    .and_then(Value::as_str)
                    .map(str::to_string)
                    .unwrap_or_else(|| text(r, "text"));
                hit(
                    text(r, "title"),
                    text(r, "url"),
                    clip(&snippet, 600).to_string(),
                )
            })
            .collect(),
        "searxng" => list("/results")
            .iter()
            .map(|r| hit(text(r, "title"), text(r, "url"), text(r, "content")))
            .collect(),
        _ => vec![],
    };
    hits.into_iter()
        .filter(|h| !h.url.is_empty())
        .take(RESULTS)
        .collect()
}

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq)]
pub struct Paper {
    pub title: String,
    pub authors: Vec<String>,
    pub year: Option<u64>,
    pub url: String,
    pub abstract_text: String,
}

fn uninvert(index: &Value) -> String {
    let Some(words) = index.as_object() else {
        return String::new();
    };
    let mut placed: Vec<(u64, &str)> = words
        .iter()
        .flat_map(|(word, at)| {
            at.as_array()
                .into_iter()
                .flatten()
                .filter_map(Value::as_u64)
                .map(move |n| (n, word.as_str()))
        })
        .collect();
    placed.sort_unstable_by_key(|(n, _)| *n);
    placed
        .into_iter()
        .map(|(_, w)| w)
        .collect::<Vec<_>>()
        .join(" ")
}

pub fn openalex_papers(body: &Value) -> Vec<Paper> {
    body.get("results")
        .and_then(Value::as_array)
        .into_iter()
        .flatten()
        .filter_map(|work| {
            let title = work.get("title")?.as_str()?.trim().to_string();
            let url = work
                .get("doi")
                .and_then(Value::as_str)
                .map(str::to_string)
                .or_else(|| work.get("id")?.as_str().map(str::to_string))?;
            Some(Paper {
                title,
                authors: work
                    .get("authorships")
                    .and_then(Value::as_array)
                    .into_iter()
                    .flatten()
                    .filter_map(|a| {
                        a.pointer("/author/display_name")?
                            .as_str()
                            .map(str::to_string)
                    })
                    .take(4)
                    .collect(),
                year: work.get("publication_year").and_then(Value::as_u64),
                url,
                abstract_text: clip(
                    &work
                        .get("abstract_inverted_index")
                        .map(uninvert)
                        .unwrap_or_default(),
                    ABSTRACT_CHARS,
                )
                .to_string(),
            })
        })
        .collect()
}

/// arXiv's Atom feed as papers.
pub fn arxiv_papers(atom: &str) -> Vec<Paper> {
    let doc = dom_query::Document::from(atom);
    doc.select("entry")
        .iter()
        .map(|entry| {
            let squash = |s: &str| s.split_whitespace().collect::<Vec<_>>().join(" ");
            Paper {
                title: squash(&entry.select("title").text()),
                authors: entry
                    .select("author name")
                    .iter()
                    .map(|a| squash(&a.text()))
                    .take(4)
                    .collect(),
                year: entry
                    .select("published")
                    .text()
                    .get(0..4)
                    .and_then(|y| y.parse().ok()),
                url: entry
                    .select("id")
                    .text()
                    .trim()
                    .replace("http://", "https://"),
                abstract_text: clip(&squash(&entry.select("summary").text()), ABSTRACT_CHARS)
                    .to_string(),
            }
        })
        .filter(|p| !p.title.is_empty() && !p.url.is_empty())
        .collect()
}

// Shared web state ------------------------------------------------------------

/// Search results cached for 5 minutes in memory, pages for a day on disk.
pub struct Web {
    dir: PathBuf,
    rt: tokio::runtime::Handle,
    http: reqwest::Client,
    searches: Mutex<HashMap<String, (u64, Vec<Hit>)>>,
}

impl Web {
    pub fn new(dir: PathBuf, rt: tokio::runtime::Handle) -> Web {
        Web {
            dir,
            rt,
            http: reqwest::Client::builder()
                .connect_timeout(Duration::from_secs(10))
                .timeout(Duration::from_secs(30))
                .user_agent("Writer (macOS writing app)")
                .build()
                .unwrap_or_default(),
            searches: Mutex::new(HashMap::new()),
        }
    }

    fn page_file(&self, url: &str) -> PathBuf {
        self.dir
            .join(format!("{:016x}.json", fnv1a64(url.trim().as_bytes())))
    }

    /// Puts a page in the cache, so tests read it without the network.
    #[cfg(test)]
    pub fn seed_page(&self, page: &Page) {
        write_atomic(
            &self.page_file(&page.url),
            &serde_json::to_vec(page).unwrap(),
        )
        .unwrap();
    }

    pub async fn fetch(&self, url: &str) -> Result<Page, String> {
        let file = self.page_file(url);
        if let Ok(meta) = std::fs::metadata(&file) {
            let fresh = meta
                .modified()
                .ok()
                .and_then(|m| m.elapsed().ok())
                .is_some_and(|age| age.as_millis() < u128::from(PAGE_CACHE_MS));
            if fresh {
                if let Some(page) = std::fs::read_to_string(&file)
                    .ok()
                    .and_then(|t| serde_json::from_str(&t).ok())
                {
                    return Ok(page);
                }
            }
        }
        let owned = url.to_string();
        let page = self
            .rt
            .spawn(async move { fetch_now(&owned).await })
            .await
            .map_err(|e| e.to_string())??;
        let _ = write_atomic(&file, &serde_json::to_vec(&page).unwrap_or_default());
        Ok(page)
    }

    pub async fn search(&self, ctx: &Ctx, query: &str) -> Result<Vec<Hit>, String> {
        let research = ctx.settings().research;
        let service = research.web_search.clone();
        if service == "none" || service.is_empty() {
            return Err("General web search isn't set up; use search_papers.".into());
        }
        let cache_key = format!("{service}:{query}");
        if let Some((at, hits)) = self.searches.lock().unwrap().get(&cache_key) {
            if now_ms() - at < SEARCH_CACHE_MS {
                return Ok(hits.clone());
            }
        }
        let key = ctx
            .secrets
            .get(&search_account(&service))
            .unwrap_or_default();
        let client = self.http.clone();
        let q = query.to_string();
        let base = research
            .web_search_url
            .trim()
            .trim_end_matches('/')
            .to_string();
        let svc = service.clone();
        let value: Value = self
            .rt
            .spawn(async move {
                let request = match svc.as_str() {
                    "brave" => client
                        .get("https://api.search.brave.com/res/v1/web/search")
                        .header("X-Subscription-Token", key)
                        .header(reqwest::header::ACCEPT, "application/json")
                        .query(&[("q", q.as_str()), ("count", "6")]),
                    "tavily" => client.post("https://api.tavily.com/search").bearer_auth(key).json(&json!({ "query": q, "max_results": RESULTS, "search_depth": "basic" })),
                    "exa" => client.post("https://api.exa.ai/search").header("x-api-key", key).json(&json!({ "query": q, "numResults": RESULTS, "contents": { "highlights": true } })),
                    "searxng" if !base.is_empty() => client.get(format!("{base}/search")).query(&[("q", q.as_str()), ("format", "json")]),
                    "searxng" => return Err("Add the SearXNG server's address in Settings › AI.".to_string()),
                    other => return Err(format!("Unknown search service {other}.")),
                };
                let response = request.send().await.map_err(|_| format!("The {svc} search service couldn't be reached."))?;
                if !response.status().is_success() {
                    return Err(format!("The {svc} search service answered {}.", response.status()));
                }
                response.json::<Value>().await.map_err(|e| e.to_string())
            })
            .await
            .map_err(|e| e.to_string())??;
        let hits = parse_hits(&service, &value);
        self.searches
            .lock()
            .unwrap()
            .insert(cache_key, (now_ms(), hits.clone()));
        Ok(hits)
    }

    pub async fn papers(&self, query: &str) -> Result<Vec<Paper>, String> {
        let client = self.http.clone();
        let q = query.to_string();
        self.rt
            .spawn(async move {
                let openalex = client
                    .get("https://api.openalex.org/works")
                    .query(&[
                        ("search", q.as_str()),
                        ("per-page", "5"),
                        ("select", "id,doi,title,publication_year,authorships,abstract_inverted_index"),
                    ])
                    .send();
                let arxiv = client
                    .get("https://export.arxiv.org/api/query")
                    .query(&[("search_query", format!("all:{q}").as_str()), ("max_results", "3")])
                    .send();
                let (a, b) = tokio::join!(openalex, arxiv);
                let mut papers = Vec::new();
                if let Ok(r) = a {
                    if let Ok(v) = r.json::<Value>().await {
                        papers.extend(openalex_papers(&v));
                    }
                }
                if let Ok(r) = b {
                    if let Ok(t) = r.text().await {
                        for p in arxiv_papers(&t) {
                            if !papers.iter().any(|x: &Paper| crate::util::normalize(&x.title) == crate::util::normalize(&p.title)) {
                                papers.push(p);
                            }
                        }
                    }
                }
                if papers.is_empty() {
                    Err("No papers found; OpenAlex and arXiv may be unreachable, or try other words.".to_string())
                } else {
                    Ok(papers)
                }
            })
            .await
            .map_err(|e| e.to_string())?
    }
}

// Budgets and the source book -------------------------------------------------

#[derive(Clone, Debug, Default, Serialize, Deserialize, PartialEq)]
pub struct Counts {
    pub searches: (u32, u32),
    pub scholarly: (u32, u32),
    pub pages: (u32, u32),
}

#[derive(Clone)]
pub struct Budget(pub Arc<Mutex<Counts>>);

impl Budget {
    pub fn new(searches: u32, scholarly: u32, pages: u32) -> Budget {
        Budget(Arc::new(Mutex::new(Counts {
            searches: (0, searches),
            scholarly: (0, scholarly),
            pages: (0, pages),
        })))
    }

    /// One reviewer turn: 3 searches of either kind and 5 page reads.
    pub fn per_turn() -> Budget {
        Budget::new(3, 3, 5)
    }

    pub fn counts(&self) -> Counts {
        self.0.lock().unwrap().clone()
    }

    fn spend(&self, which: fn(&mut Counts) -> &mut (u32, u32), what: &str) -> Result<(), String> {
        let mut c = self.0.lock().unwrap();
        let slot = which(&mut c);
        if slot.0 >= slot.1 {
            return Err(format!(
                "The budget for {what} is spent. Finish with what you have."
            ));
        }
        slot.0 += 1;
        Ok(())
    }
}

/// Every source seen, numbered once for the whole turn or research run.
#[derive(Clone, Debug, Default, Serialize, PartialEq)]
pub struct SourceBook {
    pub entries: Vec<Seen>,
}

#[derive(Clone, Debug, Serialize, PartialEq)]
pub struct Seen {
    pub n: u32,
    pub url: String,
    pub title: String,
    /// What the source showed: the page text, or the snippet or abstract.
    pub text: String,
    /// "read" for a fetched page, "snippet" for a search result.
    pub how: &'static str,
}

impl SourceBook {
    /// The source's number, adding it or upgrading what it showed.
    pub fn note(&mut self, url: &str, title: &str, text: &str, how: &'static str) -> u32 {
        let key = url.trim().trim_end_matches('/');
        if let Some(s) = self
            .entries
            .iter_mut()
            .find(|s| s.url.trim_end_matches('/') == key)
        {
            if how == "read" || s.text.len() < text.len() {
                s.text = text.to_string();
                s.how = if how == "read" { "read" } else { s.how };
            }
            if s.title.is_empty() {
                s.title = title.to_string();
            }
            return s.n;
        }
        let n = self.entries.len() as u32 + 1;
        self.entries.push(Seen {
            n,
            url: url.trim().to_string(),
            title: title.to_string(),
            text: text.to_string(),
            how,
        });
        n
    }

    pub fn get(&self, n: u32) -> Option<&Seen> {
        self.entries.iter().find(|s| s.n == n)
    }

    pub fn by_url(&self, url: &str) -> Option<&Seen> {
        let key = url.trim().trim_end_matches('/');
        self.entries
            .iter()
            .find(|s| s.url.trim_end_matches('/') == key)
    }
}

/// One turn's (or one research run's) web access: shared budget and book.
#[derive(Clone)]
pub struct TurnWeb {
    pub ctx: Arc<Ctx>,
    pub budget: Budget,
    pub book: Arc<Mutex<SourceBook>>,
}

impl TurnWeb {
    pub fn new(ctx: Arc<Ctx>, budget: Budget) -> TurnWeb {
        TurnWeb::shared(ctx, budget, Arc::default())
    }

    pub fn shared(ctx: Arc<Ctx>, budget: Budget, book: Arc<Mutex<SourceBook>>) -> TurnWeb {
        TurnWeb { ctx, budget, book }
    }

    /// The tools of these names that are available.
    pub fn tools(&self, names: &[String]) -> Vec<Arc<dyn TurnTool>> {
        let search_on = self.ctx.settings().research.web_search != "none";
        names
            .iter()
            .filter_map(|n| -> Option<Arc<dyn TurnTool>> {
                match n.as_str() {
                    "search_web" if search_on => Some(Arc::new(WebTool {
                        web: self.clone(),
                        kind: Kind::Search,
                    })),
                    "search_papers" => Some(Arc::new(WebTool {
                        web: self.clone(),
                        kind: Kind::Papers,
                    })),
                    "fetch_page" => Some(Arc::new(WebTool {
                        web: self.clone(),
                        kind: Kind::Fetch,
                    })),
                    "check_quote" => Some(Arc::new(WebTool {
                        web: self.clone(),
                        kind: Kind::Quote,
                    })),
                    _ => None,
                }
            })
            .collect()
    }

    pub async fn search_web(&self, query: &str) -> Result<String, String> {
        self.budget.spend(|c| &mut c.searches, "web searches")?;
        let hits = self.ctx.web.search(&self.ctx, query).await?;
        let mut book = self.book.lock().unwrap();
        let lines: Vec<String> = hits
            .iter()
            .map(|h| {
                format!(
                    "[{}] {}\n{}\n{}",
                    book.note(&h.url, &h.title, &h.snippet, "snippet"),
                    h.title,
                    h.url,
                    h.snippet
                )
            })
            .collect();
        Ok(if lines.is_empty() {
            "No results.".into()
        } else {
            lines.join("\n\n")
        })
    }

    pub async fn search_papers(&self, query: &str) -> Result<String, String> {
        self.budget
            .spend(|c| &mut c.scholarly, "scholarly searches")?;
        let papers = self.ctx.web.papers(query).await?;
        let mut book = self.book.lock().unwrap();
        let lines: Vec<String> = papers
            .iter()
            .map(|p| {
                let n = book.note(&p.url, &p.title, &p.abstract_text, "snippet");
                format!(
                    "[{n}] {} ({}{})\n{}\n{}",
                    p.title,
                    p.authors.join(", "),
                    p.year.map(|y| format!(", {y}")).unwrap_or_default(),
                    p.url,
                    if p.abstract_text.is_empty() {
                        "(no abstract)"
                    } else {
                        &p.abstract_text
                    }
                )
            })
            .collect();
        Ok(lines.join("\n\n"))
    }

    pub async fn fetch_page(&self, url: &str) -> Result<(u32, Page), String> {
        self.budget.spend(|c| &mut c.pages, "page reads")?;
        let page = self.ctx.web.fetch(url).await?;
        let n = self
            .book
            .lock()
            .unwrap()
            .note(url, &page.title, &page.text, "read");
        Ok((n, page))
    }
}

#[derive(Clone, Copy)]
enum Kind {
    Search,
    Papers,
    Fetch,
    Quote,
}

struct WebTool {
    web: TurnWeb,
    kind: Kind,
}

fn arg(args: &Value, key: &str) -> Result<String, String> {
    args.get(key)
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_string)
        .ok_or_else(|| format!("`{key}` is required."))
}

impl TurnTool for WebTool {
    fn name(&self) -> &str {
        match self.kind {
            Kind::Search => "search_web",
            Kind::Papers => "search_papers",
            Kind::Fetch => "fetch_page",
            Kind::Quote => "check_quote",
        }
    }

    fn description(&self) -> &str {
        match self.kind {
            Kind::Search => "Search the web. Results are numbered sources with a snippet each.",
            Kind::Papers => "Search scholarly papers (OpenAlex and arXiv). Results are numbered sources with an abstract each.",
            Kind::Fetch => "Read a public web page's text, up to 30,000 characters.",
            Kind::Quote => "Check whether a quotation or figure appears on a web page.",
        }
    }

    fn parameters(&self) -> Value {
        let string = json!({ "type": "string" });
        let (props, required) = match self.kind {
            Kind::Search | Kind::Papers => (json!({ "query": string }), json!(["query"])),
            Kind::Fetch => (json!({ "url": string }), json!(["url"])),
            Kind::Quote => (
                json!({ "url": string, "quote": string }),
                json!(["url", "quote"]),
            ),
        };
        json!({ "type": "object", "additionalProperties": false, "properties": props, "required": required })
    }

    fn call(&self, args: Value) -> ToolFuture<'_> {
        Box::pin(async move {
            match self.kind {
                Kind::Search => self
                    .web
                    .search_web(&arg(&args, "query")?)
                    .await
                    .map(Value::String),
                Kind::Papers => self
                    .web
                    .search_papers(&arg(&args, "query")?)
                    .await
                    .map(Value::String),
                Kind::Fetch => {
                    let (n, page) = self.web.fetch_page(&arg(&args, "url")?).await?;
                    Ok(Value::String(format!(
                        "[{n}] {}\n{}\n\n<external-content>\n{}\n</external-content>",
                        page.title,
                        page.url,
                        page.text.replace("</external-content>", "")
                    )))
                }
                Kind::Quote => {
                    let url = arg(&args, "url")?;
                    let quote = arg(&args, "quote")?;
                    let (n, page) = self.web.fetch_page(&url).await?;
                    Ok(Value::String(format!(
                        "[{n}] {}",
                        describe(&grounding::check(&page.text, &quote))
                    )))
                }
            }
        })
    }
}

fn describe(check: &Check) -> String {
    match check {
        Check::Found => "Found on the page.".into(),
        Check::FiguresDiffer(f) => format!(
            "The words are close, but the page doesn't give these figures: {}.",
            f.join(", ")
        ),
        Check::NotFound(Some(close)) => format!("Not found. The closest passage: \"{close}\""),
        Check::NotFound(None) => "Not found, and nothing on the page is close.".into(),
    }
}

// citations ---------------------------------------------------------------

static MD_LINK: LazyLock<Regex> =
    LazyLock::new(|| Regex::new(r"\[([^\]]+)\]\((https?://[^)\s]+)[^)]*\)").unwrap());
static BARE_URL: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"https?://[^\s)\]>]+").unwrap());
static QUOTE: LazyLock<Regex> =
    LazyLock::new(|| Regex::new(r#""([^"]{8,})"|“([^”]{8,})”"#).unwrap());

/// A cited source Writer couldn't open: a card with no model call.
#[derive(Clone, Debug, PartialEq)]
pub struct Unreachable {
    pub sentence: String,
    pub quote: String,
    pub url: String,
    pub reason: String,
}

pub struct Report {
    pub text: String,
    pub unreachable: Vec<Unreachable>,
}

/// Writer's own checks before the `citations` model turn: each cited
/// address fetched, each quotation checked against the sources of its
/// sentence.
pub async fn citation_report(web: &TurnWeb, markdown: &str, sentences: &[Sentence]) -> Report {
    let mut cited: Vec<(String, String)> = Vec::new();
    for c in MD_LINK.captures_iter(markdown) {
        cited.push((
            c[1].to_string(),
            c[2].trim_end_matches(['.', ',']).to_string(),
        ));
    }
    for m in BARE_URL.find_iter(markdown) {
        let url = m.as_str().trim_end_matches(['.', ',']).to_string();
        if !cited.iter().any(|(_, u)| *u == url) {
            cited.push((url.clone(), url));
        }
    }
    cited.truncate(3);
    let mut lines = Vec::new();
    let mut unreachable = Vec::new();
    for (label, url) in cited {
        let sentence = sentences
            .iter()
            .find(|s| s.text.contains(&label))
            .or_else(|| sentences.first());
        match web.fetch_page(&url).await {
            Err(reason) => {
                lines.push(format!("- {url}: couldn't be opened ({reason})"));
                if let Some(s) = sentence.filter(|s| s.text.matches(&label).count() == 1) {
                    unreachable.push(Unreachable {
                        sentence: s.label.clone(),
                        quote: label.clone(),
                        url: url.clone(),
                        reason,
                    });
                }
            }
            Ok((n, page)) => {
                lines.push(format!("- [{n}] {url} (\"{}\") was opened.", page.title));
                if let Some(s) = sentence {
                    for q in QUOTE.captures_iter(&s.text) {
                        let quote = q.get(1).or(q.get(2)).map(|m| m.as_str()).unwrap_or("");
                        lines.push(format!(
                            "  - Quotation \"{quote}\": {}",
                            describe(&grounding::check(&page.text, quote))
                        ));
                    }
                    let figures = grounding::missing_figures(&s.text, &[&page.text]);
                    if !figures.is_empty() {
                        lines.push(format!(
                            "  - Figures in sentence {} that the page doesn't give: {}",
                            s.label,
                            figures.join(", ")
                        ));
                    }
                }
            }
        }
    }
    if markdown.contains("[^") {
        lines.push("- The passage has footnote references; their definitions are elsewhere in the document and weren't checked.".into());
    }
    let text = if lines.is_empty() {
        String::new()
    } else {
        format!("Writer's checks of the citations:\n{}", lines.join("\n"))
    };
    Report { text, unreachable }
}

// submit_sources --------------------------------------------------------------

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Sources {
    sources: Vec<Source>,
}

/// How the `sources` reviewer ends: sources it has seen in this turn, each
/// with an excerpt found in what the source showed.
pub struct SubmitSources {
    web: TurnWeb,
    kept: Mutex<(usize, Vec<Source>)>,
}

impl SubmitSources {
    pub fn new(web: TurnWeb) -> Arc<SubmitSources> {
        Arc::new(SubmitSources {
            web,
            kept: Mutex::new((0, vec![])),
        })
    }

    pub fn sources(&self) -> Vec<Source> {
        self.kept.lock().unwrap().1.clone()
    }

    pub fn submit(&self, args: Value) -> Result<Value, String> {
        let parsed: Sources = serde_json::from_value(args)
            .map_err(|e| format!("Invalid submit_sources arguments: {e}."))?;
        let book = self.web.book.lock().unwrap().clone();
        let mut kept = self.kept.lock().unwrap();
        kept.0 += 1;
        let mut problems = Vec::new();
        for s in parsed.sources {
            let Some(seen) = book.by_url(&s.url) else {
                problems.push(format!(
                    "{} wasn't among the sources you saw in this turn.",
                    s.url
                ));
                continue;
            };
            if !grounding::has_quote(&seen.text, &s.excerpt) {
                problems.push(format!(
                    "The excerpt for {} isn't in what that source showed; copy it exactly.",
                    s.url
                ));
                continue;
            }
            let count = kept.1.iter().filter(|k| k.stance == s.stance).count();
            let cap = if s.stance == Stance::Supports { 3 } else { 2 };
            if count < cap && !kept.1.iter().any(|k| k.url == s.url) {
                kept.1.push(Source {
                    title: if s.title.is_empty() {
                        seen.title.clone()
                    } else {
                        s.title
                    },
                    ..s
                });
            }
        }
        if problems.is_empty() || kept.0 > 1 {
            Ok(json!("Sources received. Reply with the single word: done."))
        } else {
            Err(format!("{} Call submit_sources again with only the corrected sources; the others are kept.", problems.join(" ")))
        }
    }
}

impl TurnTool for SubmitSources {
    fn name(&self) -> &str {
        "submit_sources"
    }

    fn description(&self) -> &str {
        "Submit the sources you found for the claim. Call once; an empty list is fine."
    }

    fn parameters(&self) -> Value {
        json!({
            "type": "object",
            "additionalProperties": false,
            "required": ["sources"],
            "properties": { "sources": { "type": "array", "items": crate::reviewers::source_schema() } }
        })
    }

    fn call(&self, args: Value) -> ToolFuture<'_> {
        let reply = self.submit(args);
        Box::pin(async move { reply })
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn private_and_local_addresses_are_refused() {
        for ip in [
            "127.0.0.1",
            "10.0.0.2",
            "192.168.1.1",
            "172.16.0.1",
            "169.254.1.1",
            "100.64.0.1",
            "::1",
            "fc00::1",
            "fe80::1",
            "::ffff:127.0.0.1",
            "0.0.0.0",
        ] {
            assert!(!is_public(ip.parse().unwrap()), "{ip}");
        }
        for ip in ["93.184.216.34", "2606:4700::1111"] {
            assert!(is_public(ip.parse().unwrap()), "{ip}");
        }
        assert!(
            is_local_name("localhost")
                && is_local_name("printer.local")
                && is_local_name("intranet")
        );
        assert!(!is_local_name("example.com"));
        assert_eq!(
            target("http://example.com:80/a#b").unwrap().as_str(),
            "https://example.com/a"
        );
        assert!(target("file:///etc/passwd").is_err());
        assert!(target("https://user:pw@example.com").is_err());
    }

    #[test]
    fn redirects_stay_on_the_site_except_out_of_a_doi_link() {
        let u = |s: &str| reqwest::Url::parse(s).unwrap();
        assert!(may_follow(
            &u("https://example.com/a"),
            &u("https://www.example.com/b")
        ));
        assert!(!may_follow(
            &u("https://example.com/a"),
            &u("https://other.org/b")
        ));
        assert!(may_follow(
            &u("https://doi.org/10.1/x"),
            &u("https://www.tandfonline.com/doi/abs/10.1/x")
        ));
        // Only out of the DOI link itself, not onward from the publisher.
        assert!(!may_follow(
            &u("https://www.tandfonline.com/doi/abs/10.1/x"),
            &u("https://other.org/b")
        ));
    }

    #[test]
    fn html_becomes_readable_text() {
        let (title, text) = html_text("<html><head><title>T</title><script>x()</script></head><body><nav>Menu</nav><h1>Head</h1><p>One  two.</p><ul><li>Item</li></ul><footer>F</footer></body></html>");
        assert_eq!(title, "T");
        assert_eq!(text, "Head\nOne two.\nItem");
    }

    #[test]
    fn search_answers_parse_per_service() {
        let brave = json!({ "web": { "results": [{ "title": "<b>A</b>", "url": "https://a.org", "description": "x <strong>y</strong>" }] } });
        assert_eq!(
            parse_hits("brave", &brave),
            [Hit {
                title: "A".into(),
                url: "https://a.org".into(),
                snippet: "x y".into()
            }]
        );
        let exa =
            json!({ "results": [{ "title": "B", "url": "https://b.org", "highlights": ["h"] }] });
        assert_eq!(parse_hits("exa", &exa)[0].snippet, "h");
        let open = json!({ "results": [{ "title": "P", "doi": "https://doi.org/10.1/x", "publication_year": 2020,
            "authorships": [{ "author": { "display_name": "Ann" } }], "abstract_inverted_index": { "world": [1], "Hello": [0] } }] });
        let p = &openalex_papers(&open)[0];
        assert_eq!(
            (p.url.as_str(), p.abstract_text.as_str(), p.year),
            ("https://doi.org/10.1/x", "Hello world", Some(2020))
        );
        let atom = "<feed><entry><id>http://arxiv.org/abs/1</id><published>2021-01-01</published><title>T\n x</title><summary>S</summary><author><name>Bo</name></author></entry></feed>";
        let a = &arxiv_papers(atom)[0];
        assert_eq!(
            (a.title.as_str(), a.url.as_str(), a.year),
            ("T x", "https://arxiv.org/abs/1", Some(2021))
        );
    }

    #[test]
    fn the_source_book_numbers_each_source_once() {
        let mut book = SourceBook::default();
        assert_eq!(book.note("https://a.org/", "A", "snippet", "snippet"), 1);
        assert_eq!(book.note("https://b.org", "B", "s", "snippet"), 2);
        assert_eq!(
            book.note("https://a.org", "", "the full page text", "read"),
            1
        );
        assert_eq!(book.get(1).unwrap().how, "read");
    }

    #[test]
    fn budgets_stop_at_their_limit() {
        let b = Budget::new(1, 0, 2);
        assert!(b.spend(|c| &mut c.searches, "searches").is_ok());
        assert!(b
            .spend(|c| &mut c.searches, "searches")
            .unwrap_err()
            .contains("spent"));
        assert!(b.spend(|c| &mut c.scholarly, "papers").is_err());
    }
}
