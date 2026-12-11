import type { ComponentSettings, Manager, MCEvent } from "@managed-components/types"
import {
  buildBootstrap,
  buildServerWarning,
  resolveDomain,
  resolveApi,
  resolveServer,
  isTruthy,
  SERVER_WARNING,
  type PulseSettings,
} from "./pulse.js"

export type { PulseSettings, BootstrapOptions, ServerSetting } from "./pulse.js"
export {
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

/**
 * Pulse Analytics — privacy-first web analytics, as a Cloudflare Zaraz
 * Managed Component.
 *
 * Deliberately the smallest component this could be: one event listener, one
 * permission (`execute_unsafe_scripts`), no cookies, no server-side request of
 * our own, no `manager.fetch`. It puts Pulse's real tracker on the page —
 * `js.ciphera.net/script.js`, the exact file every other Pulse install loads
 * — rather than reimplementing any of its measurement logic inside Zaraz.
 * See README.md ("Why client-side injection instead of server-side forwarding")
 * for the reasoning and the trade-off this costs.
 *
 * Settings are resolved once, outside the event listener: they come from the
 * tool's configuration, not from any per-request state, so there is nothing
 * to recompute per pageview.
 */
export default async function (manager: Manager, settings: ComponentSettings) {
  const pulseSettings = settings as PulseSettings
  const domain = resolveDomain(pulseSettings)
  const api = resolveApi(pulseSettings)
  const server = resolveServer(pulseSettings)

  // A Self-hosted server setting that is not an https origin loads nothing,
  // rather than the Pulse Cloud script: said once here and, on every
  // pageview, in the browser console where a site owner looks for it.
  if (!server.ok) {
    console.warn(SERVER_WARNING)
  }

  // The old `companion` value is accepted and ignored: a tool deployed before
  // 0.2.0 may still pass it. One line, once, at start-up.
  if (isTruthy(pulseSettings.companion)) {
    console.warn(
      "Pulse Analytics: the companion option has been ignored since 0.2.0: switch it in your site's settings in Pulse."
    )
  }

  manager.addEventListener("pageview", async (event: MCEvent) => {
    event.client.execute(server.ok ? buildBootstrap(domain, { api, server: server.server }) : buildServerWarning())
  })
}
