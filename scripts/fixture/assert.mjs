// Runs inside the Playwright container, on the verify harness's Docker
// network. Loads ONE page with a real headless browser, waits for WebCM's
// automatic pageview round trip (its injected 'track' snippet calls
// `webcm.track('pageview')` the instant it runs — see cloudflare/webcm's
// src/browser/track.js — so no manual trigger is needed), then reads the
// resulting DOM. This is unavoidable for this platform: Zaraz/WebCM never put
// a literal <script> tag in the server-rendered HTML (see README.md, "What
// lands on the page") — the tag only exists in the DOM after a browser has
// actually run the injected JavaScript, so grep-the-response-body (the
// Drupal/Joomla/TYPO3 harnesses' technique) cannot see it at all here.
//
// One case per invocation, driven entirely by environment variables, so
// verify.sh's shell loop stays the single source of truth for what each case
// expects — the same shape as the Joomla harness's `check()` function.
//
// Env vars:
//   URL               page to load
//   LABEL             printed on pass/fail
//   EXPECT_SCRIPT     "1" | "0" — core script must (not) be present
//   EXPECT_DOMAIN     expected data-domain value, or "" for "attribute absent"
//   EXPECT_API        expected data-api value, or "" for "attribute absent"
//   EXPECT_SRC        the core script's expected src (default: Pulse Cloud's script)
//   EXPECT_CONSOLE    text a console message must contain, or "" for no check
//   WAIT_MS           how long to wait for the pageview round trip (default 2000)

import { chromium } from "playwright"

const SCRIPT_URL = "https://js.ciphera.net/script.js"
const INTERACTIONS_URL = "https://js.ciphera.net/script.interactions.js"

const env = (name, fallback) => (process.env[name] === undefined ? fallback : process.env[name])
const url = env("URL")
const label = env("LABEL", url)
const expectScript = env("EXPECT_SCRIPT", "1") === "1"
const expectDomain = env("EXPECT_DOMAIN", "")
const expectApi = env("EXPECT_API", "")
const expectSrc = env("EXPECT_SRC", "") || SCRIPT_URL
const expectConsole = env("EXPECT_CONSOLE", "")
const waitMs = Number(env("WAIT_MS", "2000"))

if (!url) {
  console.error("FAIL (no URL given)")
  process.exit(1)
}

const browser = await chromium.launch()
try {
  const page = await browser.newPage()
  const consoleLines = []
  page.on("console", (msg) => consoleLines.push(msg.text()))
  await page.goto(url, { waitUntil: "load" })
  // WebCM's injected runtime fires its pageview POST on load and evals the
  // response's `execute` array as soon as it returns — give it a moment
  // rather than racing it. (See the file header for why this cannot be
  // replaced with a response-body read.)
  await page.waitForTimeout(waitMs)

  const scripts = await page.evaluate(() =>
    Array.from(document.querySelectorAll("script")).map(s => ({
      src: s.src,
      domain: s.getAttribute("data-domain"),
      api: s.getAttribute("data-api"),
    }))
  )

  const core = scripts.find(s => s.src === expectSrc)
  const interactions = scripts.find(s => s.src === INTERACTIONS_URL)
  const failures = []

  if (expectScript && !core) failures.push(`expected ${expectSrc} present, it was not`)
  if (!expectScript && core) failures.push(`expected ${expectSrc} ABSENT, it was present`)
  // With no tag expected, no Pulse script may be on the page from any host.
  if (!expectScript && scripts.some(s => s.src.endsWith("/script.js"))) {
    failures.push(`expected no /script.js tag at all, found ${JSON.stringify(scripts.map(s => s.src))}`)
  }
  // A self-hosted case must never also load Pulse Cloud's script.
  if (expectSrc !== SCRIPT_URL && scripts.some(s => s.src.startsWith("https://js.ciphera.net/"))) {
    failures.push(`expected no js.ciphera.net script with a self-hosted server`)
  }
  if (expectConsole && !consoleLines.some(l => l.includes(expectConsole))) {
    failures.push(`expected a console message containing ${JSON.stringify(expectConsole)}, saw ${JSON.stringify(consoleLines)}`)
  }

  if (core) {
    const gotDomain = core.domain ?? ""
    if (gotDomain !== expectDomain) {
      failures.push(`data-domain: expected ${JSON.stringify(expectDomain || "(absent)")}, got ${JSON.stringify(gotDomain || "(absent)")}`)
    }
    const gotApi = core.api ?? ""
    if (gotApi !== expectApi) {
      failures.push(`data-api: expected ${JSON.stringify(expectApi || "(absent)")}, got ${JSON.stringify(gotApi || "(absent)")}`)
    }
  }

  // This component never adds the interactions script, whatever the settings
  // were. The tracker loads it by itself when the site's settings in Pulse ask.
  if (interactions) failures.push(`expected the interactions script ABSENT, it was present`)
  if (scripts.filter(s => s.src.startsWith("https://js.ciphera.net/")).length > 1) {
    failures.push(`expected exactly one js.ciphera.net script`)
  }
  if (scripts.filter(s => s.src === expectSrc).length > 1) {
    failures.push(`expected exactly one ${expectSrc} script`)
  }

  if (failures.length === 0) {
    console.log(`PASS: ${label}`)
    process.exit(0)
  } else {
    console.log(`FAIL: ${label}`)
    for (const f of failures) console.log(`  - ${f}`)
    process.exit(1)
  }
} finally {
  await browser.close()
}
