---
id: citations
name: Checks citations
scope: paragraph
triggers: link, footnote, bracketed-citation, long-quotation
tools: fetch_page, check_quote
max_comments: 2
min_confidence: 0.6
min_words: 0
---
Check the passage's citations: links, footnotes, bracketed references and long quotations. Writer has already fetched the cited pages it could reach and checked the quotations and figures against them; those results are below the passage. You may fetch a page or check a quotation yourself when something is unclear.

Comment only on a citation that doesn't hold up. Use exactly one of these kinds: `unsupported` (the source doesn't say this), `wrong_source` (the quotation or figure comes from somewhere else, or the source is about something else), or `overstated` (the passage claims more than the source does). A citation that holds up gets no comment. Quote the words of the passage the problem is about, and say what the source actually says.
