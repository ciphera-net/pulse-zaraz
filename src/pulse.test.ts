import { describe, it, expect } from "vitest"

const INTERACTIONS_URL = "https://js.ciphera.net/script.interactions.js"
import {
  SCRIPT_URL,
  SERVER_WARNING,
  normalizeDomain,
  isValidDomain,
  isTruthy,
  resolveDomain,
  resolveApi,
  normalizeServer,
  isValidServer,
  resolveServer,
  buildBootstrap,
  buildServerWarning,
} from "./pulse.js"

// What 0.2.0 emitted, copied byte for byte from its build. A Self-hosted
// server that is unset or empty must leave the output exactly as it was.
const V020_ADD =
  'function add(src,domain,api){var ex=d.getElementsByTagName("script");for(var i=0;i<ex.length;i++){if(ex[i].src===src)return;}var s=d.createElement("script");s.async=false;s.defer=true;if(domain)s.setAttribute("data-domain",domain);if(api)s.setAttribute("data-api",api);s.src=src;h.appendChild(s);}'
const V020 = (call: string) =>
  `(function(){var d=document,h=d.head||d.documentElement;if(!h)return;${V020_ADD}${call}})();`

describe("normalizeDomain", () => {
  it("strips scheme, path, query, fragment, port and a trailing dot", () => {
    expect(normalizeDomain("https://Example.com/blog?x=1#y")).toBe("example.com")
    expect(normalizeDomain("  HTTP://example.com:8080/  ")).toBe("example.com")
    expect(normalizeDomain("example.com.")).toBe("example.com")
  })

  it("keeps www, because a Pulse site may be registered either way", () => {
    expect(normalizeDomain("https://www.example.com")).toBe("www.example.com")
  })

  it("agrees with pulse-astro's cuts on the cases that differ by order", () => {
    expect(normalizeDomain("a.com:8080/p?q#f")).toBe("a.com")
    expect(normalizeDomain("a.com/p:8080")).toBe("a.com")
  })
})

describe("isValidDomain", () => {
  it("accepts real hostnames", () => {
    for (const d of ["example.com", "www.example.com", "a.co", "sub.do-main.example.museum"]) {
      expect(isValidDomain(d), d).toBe(true)
    }
  })

  it("rejects anything that could break out of a JS string literal or isn't a hostname", () => {
    for (const d of [
      'a.com"',
      "a.com'",
      "a.com\\",
      "a.com\n",
      "a.com</script>",
      "a.com ",
      "a com.com",
      "localhost",
      "127.0.0.1",
      "",
      "-a.com",
      "a.com-",
    ]) {
      expect(isValidDomain(d), JSON.stringify(d)).toBe(false)
    }
  })
})

describe("isTruthy", () => {
  it("accepts a real boolean", () => {
    expect(isTruthy(true)).toBe(true)
    expect(isTruthy(false)).toBe(false)
  })

  it("accepts the strings a free-text Settings field can realistically hold", () => {
    for (const v of ["true", "TRUE", " true ", "1", "yes", "on"]) {
      expect(isTruthy(v), v).toBe(true)
    }
    for (const v of ["false", "0", "no", "off", "", "nope"]) {
      expect(isTruthy(v), v).toBe(false)
    }
  })

  it("never throws, and defaults anything else to off", () => {
    expect(isTruthy(undefined)).toBe(false)
    expect(isTruthy(null)).toBe(false)
    expect(isTruthy(0)).toBe(false)
    expect(isTruthy(1)).toBe(true)
    expect(isTruthy({})).toBe(false)
    expect(isTruthy([])).toBe(false)
  })
})

describe("resolveDomain", () => {
  it("reads a configured domain", () => {
    expect(resolveDomain({ domain: "Example.com" })).toBe("example.com")
  })

  it("returns null for an absent, empty or whitespace-only domain — auto-detect", () => {
    expect(resolveDomain({})).toBeNull()
    expect(resolveDomain({ domain: undefined })).toBeNull()
    expect(resolveDomain({ domain: null })).toBeNull()
    expect(resolveDomain({ domain: "" })).toBeNull()
    expect(resolveDomain({ domain: "   " })).toBeNull()
  })

  it("DROPS an invalid domain rather than throwing or injecting it", () => {
    // A Managed Component runs inside Zaraz's shared per-pageview execution;
    // an uncaught error here is a broken page for every tool on it, not a
    // failed build somebody is looking at. So this must never throw.
    expect(() => resolveDomain({ domain: 'a.com"+alert(1)+"' })).not.toThrow()
    expect(resolveDomain({ domain: 'a.com"+alert(1)+"' })).toBeNull()
    expect(resolveDomain({ domain: "not a domain" })).toBeNull()
  })

  it("coerces a non-string setting instead of crashing on it", () => {
    expect(resolveDomain({ domain: 123 as unknown as string })).toBeNull()
  })
})

describe("resolveApi", () => {
  it("trims whitespace and a trailing slash", () => {
    expect(resolveApi({ api: "  https://proxy.example.com/  " })).toBe("https://proxy.example.com")
  })

  it("returns null when unset or empty", () => {
    expect(resolveApi({})).toBeNull()
    expect(resolveApi({ api: "" })).toBeNull()
  })
})

describe("buildBootstrap", () => {
  it("never injects a domain that fails validation, even if one reaches it directly", () => {
    const js = buildBootstrap('a.com"+alert(1)+"')
    expect(js).not.toContain("alert(1)")
    expect(js).toContain("add(" + JSON.stringify(SCRIPT_URL) + ",null,null)")
  })

  it("emits only the core script by default", () => {
    const js = buildBootstrap("example.com")
    expect(js).toContain(SCRIPT_URL)
    expect(js).not.toContain(INTERACTIONS_URL)
  })

  it("ignores a deprecated companion option: still only the core script", () => {
    const js = buildBootstrap("example.com", { companion: true })
    expect(js).toContain(SCRIPT_URL)
    expect(js).not.toContain(INTERACTIONS_URL)
  })

  it("carries a custom API origin as a data-api argument to add()", () => {
    const js = buildBootstrap("example.com", { api: "https://proxy.example.com" })
    expect(js).toContain('"https://proxy.example.com"')
    expect(js).toContain("data-api")
  })
})

// The injected string IS the product on this platform — Zaraz never puts a
// literal <script> tag in the server-rendered HTML (see README), so the only
// artefact that can be wrong in a way reading the source wouldn't show is the
// DOM this string builds when a browser actually runs it.
describe("the bootstrap, executed", () => {
  function run(js: string): HTMLScriptElement[] {
    document.head.innerHTML = ""
    // eslint-disable-next-line no-new-func
    new Function(js)()
    return Array.from(document.head.querySelectorAll("script"))
  }

  it("appends one deferred, ordered script carrying data-domain", () => {
    const [s, ...rest] = run(buildBootstrap("example.com"))
    expect(rest).toHaveLength(0)
    expect(s!.src).toBe(SCRIPT_URL)
    expect(s!.getAttribute("data-domain")).toBe("example.com")
    expect(s!.hasAttribute("data-api")).toBe(false)
    expect(s!.async).toBe(false)
    expect(s!.defer).toBe(true)
  })

  it("carries data-api as a real attribute on the core script, matching TagBuilder.php", () => {
    const [s] = run(buildBootstrap("example.com", { api: "https://proxy.example.com" }))
    expect(s!.getAttribute("data-api")).toBe("https://proxy.example.com")
  })

  it("omits data-domain entirely when auto-detecting — never an empty attribute", () => {
    const [s] = run(buildBootstrap(null))
    expect(s!.hasAttribute("data-domain")).toBe(false)
  })

  it("a deprecated companion option still builds exactly one script, with no flag attributes", () => {
    const scripts = run(
      buildBootstrap("example.com", { companion: true, api: "https://proxy.example.com" })
    )
    expect(scripts).toHaveLength(1)
    const [core] = scripts
    expect(core!.src).toBe(SCRIPT_URL)
    expect(core!.getAttribute("data-api")).toBe("https://proxy.example.com")
    for (const attr of core!.getAttributeNames()) {
      expect(attr.startsWith("data-no-") || attr.startsWith("data-ignore-")).toBe(false)
    }
  })

  it("an invalid domain is dropped, never injected, even executed end to end", () => {
    const [s] = run(buildBootstrap('bad" onload="x'))
    expect(s!.hasAttribute("data-domain")).toBe(false)
    expect(document.head.innerHTML).not.toContain("onload")
  })

  it("running the bootstrap twice in one document does not double-inject", () => {
    // Mutation-testable: delete the `ex[i].src===src` guard in pulse.ts and
    // this goes from 1 to 2.
    document.head.innerHTML = ""
    const js = buildBootstrap("example.com")
    // eslint-disable-next-line no-new-func
    new Function(js)()
    // eslint-disable-next-line no-new-func
    new Function(js)()
    const scripts = Array.from(document.head.querySelectorAll("script"))
    expect(scripts).toHaveLength(1) // one script, not 2
  })
})

describe("the Self-hosted server setting", () => {
  it("normalises case, spaces and one trailing slash, and nothing else", () => {
    expect(normalizeServer("  HTTPS://Analytics.Example.com/  ")).toBe("https://analytics.example.com")
    expect(normalizeServer("https://analytics.example.com//")).toBe("https://analytics.example.com/")
  })

  it("accepts an https origin with an optional port, and refuses everything else", () => {
    for (const ok of ["https://analytics.example.com", "https://pulse.example.co.uk:8443"]) {
      expect(isValidServer(ok), ok).toBe(true)
    }
    for (const bad of [
      "http://analytics.example.com",
      "analytics.example.com",
      "https://analytics.example.com/pulse",
      "https://analytics.example.com?x=1",
      "https://analytics.example.com#x",
      "https://user@analytics.example.com",
      "https://analytics.example.com:0",
      "https://analytics.example.com:65536",
      'https://a.com"+alert(1)+"',
      "https://a.com\\evil",
    ]) {
      expect(isValidServer(bad), JSON.stringify(bad)).toBe(false)
    }
  })

  it("reads unset, empty and blank as Pulse Cloud, never throwing on a free-text value", () => {
    for (const server of [undefined, null, "", "   "]) {
      expect(resolveServer({ server })).toEqual({ ok: true, server: null })
    }
    expect(resolveServer({ server: "https://analytics.example.com/" })).toEqual({
      ok: true,
      server: "https://analytics.example.com",
    })
    expect(resolveServer({ server: 42 })).toEqual({ ok: false })
    expect(resolveServer({ server: "https://analytics.example.com/pulse" })).toEqual({ ok: false })
  })
})

describe("buildBootstrap with and without a self-hosted server", () => {
  it("is byte for byte the 0.2.0 output when there is no server", () => {
    for (const server of [undefined, null]) {
      expect(buildBootstrap("example.com", { server })).toBe(V020('add("https://js.ciphera.net/script.js","example.com",null);'))
      expect(buildBootstrap(null, { server })).toBe(V020('add("https://js.ciphera.net/script.js",null,null);'))
      expect(buildBootstrap("chosen.dev", { server, api: "https://proxy.example.com" })).toBe(
        V020('add("https://js.ciphera.net/script.js","chosen.dev","https://proxy.example.com");'),
      )
    }
    expect(buildBootstrap("example.com")).toBe(V020('add("https://js.ciphera.net/script.js","example.com",null);'))
  })

  it("loads the script from the server and sends events to it", () => {
    expect(buildBootstrap("example.com", { server: "https://analytics.example.com" })).toBe(
      V020('add("https://analytics.example.com/script.js","example.com","https://analytics.example.com");'),
    )
  })

  it("lets the api setting keep deciding where events go", () => {
    expect(
      buildBootstrap("example.com", { server: "https://analytics.example.com", api: "https://proxy.example.com" }),
    ).toBe(V020('add("https://analytics.example.com/script.js","example.com","https://proxy.example.com");'))
  })

  it("loads nothing, and warns, for a server that did not pass validation", () => {
    const js = buildBootstrap("example.com", { server: 'https://a.com"+alert(1)+"' })
    expect(js).toBe(buildServerWarning())
    expect(js).not.toContain("createElement")
    expect(js).not.toContain(SCRIPT_URL)
  })

  it("executed with a server: one deferred, ordered script from the server, with data-api", () => {
    document.head.innerHTML = ""
    // eslint-disable-next-line no-new-func
    new Function(buildBootstrap("example.com", { server: "https://analytics.example.com" }))()
    const [s, ...rest] = Array.from(document.head.querySelectorAll("script"))
    expect(rest).toHaveLength(0)
    expect(s!.src).toBe("https://analytics.example.com/script.js")
    expect(s!.getAttribute("data-api")).toBe("https://analytics.example.com")
    expect(s!.getAttribute("data-domain")).toBe("example.com")
    expect(s!.async).toBe(false)
    expect(s!.defer).toBe(true)
  })

  it("the warning names the setting and what it needs, and adds nothing to the page when run", () => {
    expect(SERVER_WARNING).toBe(
      "Pulse Analytics did not load: the Self-hosted server setting needs an https address with no path, such as https://analytics.example.com. Leave it empty to use Pulse Cloud.",
    )
    document.head.innerHTML = ""
    const warn = console.warn
    const seen: unknown[] = []
    console.warn = (m: unknown) => seen.push(m)
    try {
      // eslint-disable-next-line no-new-func
      new Function(buildServerWarning())()
    } finally {
      console.warn = warn
    }
    expect(seen).toEqual([SERVER_WARNING])
    expect(document.head.querySelectorAll("script")).toHaveLength(0)
  })
})
