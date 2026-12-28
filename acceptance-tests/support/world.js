/* Hybrid World: one object per scenario. Holds an HTTP client (Node fetch + cheerio) used by
 * default, and — for @browser scenarios — a real Playwright page (set up by the @browser hook).
 * Page Objects hang off this World. */
const { setWorldConstructor, World } = require('@cucumber/cucumber');
const cheerio = require('cheerio');
const { loadAcceptanceConfig } = require('./acceptance-config');

class AcceptanceWorld extends World {
  constructor(options) {
    super(options);
    const p = options.parameters || {};
    this.baseUrl = process.env.ACCEPTANCE_BASE_URL || p.baseUrl || loadAcceptanceConfig().baseUrl;
    // Headed control (any of these): env ACCEPTANCE_HEADED=1 (open a visible browser) / =0 (force headless),
    // else the --world-parameters headless flag. Env wins so a plain `ACCEPTANCE_HEADED=1 npm test` works
    // cross-platform without the --world-parameters JSON-quoting headache.
    const envHeaded = process.env.ACCEPTANCE_HEADED;
    this.headless = envHeaded === '1' ? false : envHeaded === '0' ? true : (p.headless !== false);
    this.http = { status: null, body: '', $: null };
    this.browser = null; this.context = null; this.page = null; // populated by Before(@browser)
  }

  url(p) { return new URL(p, this.baseUrl).toString(); }

  // ---- HTTP path (server-rendered, deterministic) ----
  async httpGet(p) {
    const res = await fetch(this.url(p), { redirect: 'follow' });
    const body = await res.text();
    this.http = { status: res.status, body, $: cheerio.load(body) };
    return this.http;
  }
  httpTitle() { return this.http.$ ? this.http.$('title').first().text().trim() : ''; }

  // ---- Browser path (real Chromium, client-rendered) ----
  async browserOpen(p) { await this.page.goto(this.url(p), { waitUntil: 'domcontentloaded' }); }
  async browserTitle() { return (await this.page.title()).trim(); }
}

setWorldConstructor(AcceptanceWorld);
