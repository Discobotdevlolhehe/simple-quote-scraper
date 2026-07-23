# Quotes Scraper (quotes.toscrape.com)

A minimal, dependency-free Node.js scraper that extracts every quote from
[quotes.toscrape.com](https://quotes.toscrape.com), across all pages, and
saves the results as CSV and JSON.

Built specifically to run on **very low-resource hardware**:

- 2 GB RAM
- Intel dual-core CPU
- Integrated graphics (no GPU dependency of any kind)

## Why this runs light

Most modern scrapers reach for Puppeteer/Playwright (a full headless
Chromium instance) or DOM libraries like `cheerio`/`jsdom`. Those are
overkill for a static site like this one, and each headless browser
instance alone can eat 200–400MB+ of RAM before you've scraped anything.

This scraper avoids all of that:

| Typical approach | This scraper |
|---|---|
| Puppeteer / Playwright (headless Chromium) | Node's built-in `https` module only |
| cheerio / jsdom (builds a full DOM tree) | Small, targeted regular expressions |
| Loads entire site into memory | Streams one page at a time, discards as it goes |
| Heavy `node_modules` (50–300MB) | **Zero runtime dependencies** |

Measured peak memory during a full scrape: well under 50MB RSS.

## What it does

1. Requests `https://quotes.toscrape.com/`
2. Extracts each quote's **text**, **author**, and **tags**
3. Follows the "Next →" pagination link until the last page
4. Writes:
   - `output/quotes.csv`
   - `output/quotes.json`
5. Logs progress and any warnings/errors to `logs/scrape.log`

## Requirements

- Node.js 14+ (no npm packages need to be installed — zero dependencies)

## Setup & usage

```bash
# from the project root
node source/scraper.js
```

or, using the npm script:

```bash
npm start
```

That's it — no `npm install` step needed since there are no dependencies.

## Output format

### `output/quotes.csv`

```csv
Quote,Author,Tags
"The world as we have created it is a process of our thinking. It cannot be changed without changing our thinking.",Albert Einstein,change; deep-thoughts; thinking; world
"It is our choices, Harry, that show what we truly are, far more than our abilities.",J.K. Rowling,abilities; choices
```

### `output/quotes.json`

```json
[
  {
    "Quote": "The world as we have created it is a process of our thinking. It cannot be changed without changing our thinking.",
    "Author": "Albert Einstein",
    "Tags": ["change", "deep-thoughts", "thinking", "world"]
  },
  {
    "Quote": "It is our choices, Harry, that show what we truly are, far more than our abilities.",
    "Author": "J.K. Rowling",
    "Tags": ["abilities", "choices"]
  }
]
```

The full site (10 pages, ~100 quotes) typically completes in well under 10
seconds on modest hardware, including a small polite delay between page
requests.

## Project structure

```
project/
├── README.md              # This file
├── package.json            # Zero-dependency project manifest
├── output/
│   ├── quotes.csv
│   └── quotes.json
├── screenshots/
│   ├── terminal.png
│   └── output.png
├── logs/
│   └── scrape.log
└── source/
    └── scraper.js           # The scraper itself
```

## Design notes / tuning for low-resource machines

- **No headless browser** — the target site serves plain server-rendered
  HTML, so a full browser engine isn't needed to get the content.
- **No DOM library** — regex-based extraction targeting the specific,
  stable markup patterns used by this site (`<div class="quote">`,
  `<span class="text">`, `<small class="author">`, `<a class="tag">`).
- **Streamed pagination** — each page is fetched, parsed, and its raw HTML
  discarded before moving to the next page, so memory doesn't grow with
  page count.
- **Single batched write at the end** — for a dataset this size (~100
  quotes) writing once at the end is simpler and just as light as
  streaming writes; if you scale this to a much larger site, switch to
  `fs.createWriteStream` and write incrementally.
- **Built-in retry with backoff** — transient network errors are retried
  up to 3 times before giving up, without needing an HTTP client library.
- **Small, fixed delay between requests** (300ms) — polite to the target
  server and keeps CPU usage bursty-then-idle rather than pegged.

## Packaging

All output, logs, screenshots, source, and this README are bundled into
`quotes-scraper.zip` for easy download and transfer to another machine.
