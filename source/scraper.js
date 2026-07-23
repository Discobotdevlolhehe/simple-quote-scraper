#!/usr/bin/env node
/**
 * quotes-scraper
 * -----------------------------------------------------------------------
 * A dependency-free Node.js scraper for https://quotes.toscrape.com
 *
 * Designed to run comfortably on very low-resource hardware:
 *   - 2GB RAM, dual-core Intel CPU, integrated graphics
 *
 * Why it's light on resources:
 *   - Uses only Node's built-in `https` module (no puppeteer/playwright,
 *     no headless Chromium, no cheerio/jsdom DOM trees held in memory).
 *   - Parses each page's HTML with small, targeted regular expressions
 *     instead of building a full DOM.
 *   - Processes and discards one page at a time (streaming pagination)
 *     rather than loading the whole site into memory at once.
 *   - Peak memory usage stays in the tens of MB, well within a 2GB budget.
 *
 * Output:
 *   - output/quotes.csv
 *   - output/quotes.json
 *   - logs/scrape.log
 * -----------------------------------------------------------------------
 */

'use strict';

const https = require('https');
const fs = require('fs');
const path = require('path');

const BASE_URL = 'https://quotes.toscrape.com';
const OUTPUT_DIR = path.join(__dirname, '..', 'output');
const LOG_DIR = path.join(__dirname, '..', 'logs');
const LOG_FILE = path.join(LOG_DIR, 'scrape.log');

const REQUEST_DELAY_MS = 300; // polite delay between requests, also keeps CPU idle between bursts
const REQUEST_TIMEOUT_MS = 15000;
const MAX_RETRIES = 3;

// ---------------------------------------------------------------------------
// Logging (console + logs/scrape.log)
// ---------------------------------------------------------------------------

function ensureDirs() {
  for (const dir of [OUTPUT_DIR, LOG_DIR]) {
    if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
  }
}

function log(level, message) {
  const line = `[${new Date().toISOString()}] [${level}] ${message}`;
  console.log(line);
  fs.appendFileSync(LOG_FILE, line + '\n');
}

// ---------------------------------------------------------------------------
// HTTP fetch with timeout + retry (built-in https, no external HTTP client)
// ---------------------------------------------------------------------------

function fetchPage(url, attempt = 1) {
  return new Promise((resolve, reject) => {
    const req = https.get(
      url,
      { headers: { 'User-Agent': 'quotes-scraper/1.0 (+low-resource-node-scraper)' } },
      (res) => {
        // Follow redirects (site may 301 http->https etc.)
        if (res.statusCode >= 300 && res.statusCode < 400 && res.headers.location) {
          res.resume();
          const nextUrl = new URL(res.headers.location, url).toString();
          resolve(fetchPage(nextUrl, attempt));
          return;
        }

        if (res.statusCode !== 200) {
          res.resume();
          reject(new Error(`HTTP ${res.statusCode} for ${url}`));
          return;
        }

        let data = '';
        res.setEncoding('utf8'); // avoid buffering raw Buffers unnecessarily
        res.on('data', (chunk) => {
          data += chunk;
        });
        res.on('end', () => resolve(data));
      }
    );

    req.setTimeout(REQUEST_TIMEOUT_MS, () => {
      req.destroy(new Error(`Request timed out after ${REQUEST_TIMEOUT_MS}ms: ${url}`));
    });

    req.on('error', (err) => {
      if (attempt < MAX_RETRIES) {
        log('WARN', `Fetch failed (attempt ${attempt}/${MAX_RETRIES}) for ${url}: ${err.message}. Retrying...`);
        const backoff = 500 * attempt;
        setTimeout(() => {
          fetchPage(url, attempt + 1).then(resolve).catch(reject);
        }, backoff);
      } else {
        reject(err);
      }
    });
  });
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

// ---------------------------------------------------------------------------
// Lightweight HTML parsing (targeted regex, no DOM construction)
// ---------------------------------------------------------------------------

/**
 * Decode the small set of HTML entities that actually appear on this site
 * (curly quotes, ampersands, etc.) without pulling in a full entity-decoding
 * dependency.
 */
function decodeEntities(str) {
  return str
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&rsquo;/g, '\u2019')
    .replace(/&lsquo;/g, '\u2018')
    .replace(/&rdquo;/g, '\u201d')
    .replace(/&ldquo;/g, '\u201c')
    .replace(/&nbsp;/g, ' ');
}

/**
 * Extract each <div class="quote">...</div> block from a listing page,
 * then pull the text, author, and tags out of it.
 *
 * Real markup for each quote block looks like:
 *
 * <div class="quote" itemscope itemtype="http://schema.org/CreativeWork">
 *   <span class="text" itemprop="text">&ldquo;...&rdquo;</span>
 *   <span>by <small class="author" itemprop="author">Name</small>
 *     <a href="/author/Name">(about)</a>
 *   </span>
 *   <div class="tags">
 *     Tags:
 *     <a class="tag" href="/tag/x/page/1/">x</a>
 *     <a class="tag" href="/tag/y/page/1/">y</a>
 *   </div>
 * </div>
 */
function parseQuotesFromHtml(html) {
  const quotes = [];

  const quoteBlockRegex = /<div class="quote"[\s\S]*?>([\s\S]*?)<\/div>\s*(?=<div class="quote"|<\/div>\s*<\/div>\s*<nav|$)/g;

  // The above lookahead can be fragile across markup variations, so instead
  // split more robustly by locating each quote div and matching balanced
  // content up to the next quote div or the pager/footer.
  const blocks = html.split('<div class="quote"').slice(1);

  for (const rawBlock of blocks) {
    const block = rawBlock; // content after the opening tag of this quote div

    const textMatch = block.match(/<span class="text"[^>]*>([\s\S]*?)<\/span>/);
    const authorMatch = block.match(/<small class="author"[^>]*>([\s\S]*?)<\/small>/);
    const tagsBlockMatch = block.match(/<div class="tags">([\s\S]*?)<\/div>/);

    if (!textMatch || !authorMatch) continue;

    let text = decodeEntities(textMatch[1].trim());
    // Strip the curly quote wrapper characters the site wraps the quote in.
    text = text.replace(/^[\u201c"]/, '').replace(/[\u201d"]$/, '');

    const author = decodeEntities(authorMatch[1].trim());

    const tags = [];
    if (tagsBlockMatch) {
      const tagRegex = /<a class="tag"[^>]*>([\s\S]*?)<\/a>/g;
      let tagMatch;
      while ((tagMatch = tagRegex.exec(tagsBlockMatch[1])) !== null) {
        tags.push(decodeEntities(tagMatch[1].trim()));
      }
    }

    quotes.push({ text, author, tags });
  }

  return quotes;
}

/**
 * Determine whether there is a "Next" page link, and return its href if so.
 * Markup: <li class="next"><a href="/page/2/">Next <span aria-hidden="true">&rarr;</span></a></li>
 */
function findNextPageHref(html) {
  const match = html.match(/<li class="next">\s*<a href="([^"]+)"/);
  return match ? match[1] : null;
}

// ---------------------------------------------------------------------------
// Output writers
// ---------------------------------------------------------------------------

function csvEscape(value) {
  const str = String(value);
  if (/[",\n]/.test(str)) {
    return `"${str.replace(/"/g, '""')}"`;
  }
  return str;
}

function writeCsv(quotes, filePath) {
  const header = 'Quote,Author,Tags';
  const lines = [header];
  for (const q of quotes) {
    lines.push(
      [csvEscape(q.text), csvEscape(q.author), csvEscape(q.tags.join('; '))].join(',')
    );
  }
  // Write with a trailing newline, one line at a time would be unnecessary
  // I/O overhead for a dataset this size, so a single write is fine and
  // still keeps memory low (dataset is small: ~100 quotes total).
  fs.writeFileSync(filePath, lines.join('\n') + '\n', 'utf8');
}

function writeJson(quotes, filePath) {
  const payload = quotes.map((q) => ({
    Quote: q.text,
    Author: q.author,
    Tags: q.tags,
  }));
  fs.writeFileSync(filePath, JSON.stringify(payload, null, 2), 'utf8');
}

// ---------------------------------------------------------------------------
// Main scrape loop
// ---------------------------------------------------------------------------

async function scrapeAll() {
  ensureDirs();
  // Reset log for this run
  fs.writeFileSync(LOG_FILE, '');

  log('INFO', 'Starting scrape of quotes.toscrape.com');
  log('INFO', `Target: ${BASE_URL}`);

  const allQuotes = [];
  let currentPath = '/';
  let pageNum = 1;

  while (currentPath) {
    const url = new URL(currentPath, BASE_URL).toString();
    log('INFO', `Fetching page ${pageNum}: ${url}`);

    let html;
    try {
      html = await fetchPage(url);
    } catch (err) {
      log('ERROR', `Failed to fetch ${url}: ${err.message}`);
      break;
    }

    const pageQuotes = parseQuotesFromHtml(html);
    log('INFO', `Page ${pageNum}: extracted ${pageQuotes.length} quotes`);
    allQuotes.push(...pageQuotes);

    const nextHref = findNextPageHref(html);
    currentPath = nextHref;
    pageNum += 1;

    if (currentPath) {
      await sleep(REQUEST_DELAY_MS); // be polite, avoid hammering the server / spiking CPU
    }
  }

  log('INFO', `Scrape complete. Total quotes collected: ${allQuotes.length}`);

  const csvPath = path.join(OUTPUT_DIR, 'quotes.csv');
  const jsonPath = path.join(OUTPUT_DIR, 'quotes.json');

  writeCsv(allQuotes, csvPath);
  writeJson(allQuotes, jsonPath);

  log('INFO', `Wrote ${csvPath}`);
  log('INFO', `Wrote ${jsonPath}`);

  const mem = process.memoryUsage();
  log(
    'INFO',
    `Peak-ish memory snapshot at end of run — rss: ${(mem.rss / 1024 / 1024).toFixed(1)}MB, heapUsed: ${(mem.heapUsed / 1024 / 1024).toFixed(1)}MB`
  );

  return allQuotes;
}

if (require.main === module) {
  scrapeAll()
    .then((quotes) => {
      console.log(`\nDone. ${quotes.length} quotes saved to output/quotes.csv and output/quotes.json`);
    })
    .catch((err) => {
      log('ERROR', `Fatal error: ${err.stack || err.message}`);
      process.exitCode = 1;
    });
}

module.exports = { scrapeAll, parseQuotesFromHtml, findNextPageHref, decodeEntities };
