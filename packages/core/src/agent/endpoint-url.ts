/** Normalize openai-compat base URLs (models.dev often omits `/v1`). */
export function normalizeCompatBaseUrl(base: string | undefined): string | undefined {
  if (!base) return base;
  const trimmed = base.replace(/\/+$/, "");
  if (!trimmed || trimmed === "https:" || trimmed === "http:") return undefined;
  if (trimmed === "https://" || trimmed === "http://") return undefined;
  try {
    const u = new URL(trimmed);
    if (!u.hostname) return undefined;
  } catch {
    return undefined;
  }
  // Already versioned or non-/v1 APIs (Anthropic-style paths left alone by callers)
  if (/\/v\d+$/i.test(trimmed) || /\/openai\/v\d+$/i.test(trimmed)) {
    return trimmed;
  }
  return `${trimmed}/v1`;
}

export function isLocalHostname(hostname: string): boolean {
  const h = hostname.toLowerCase();
  return h === "localhost" || h === "127.0.0.1" || h === "::1" || h === "[::1]";
}

export function isLocalBaseUrl(baseUrl: string | undefined): boolean {
  if (!baseUrl) return false;
  try {
    return isLocalHostname(new URL(baseUrl).hostname);
  } catch {
    return false;
  }
}

/**
 * Probe egress guard: http(s) only; block cloud metadata / link-local.
 * Allows localhost (Ollama) and private LAN hosts for local gateways.
 */
export function assertProbeBaseUrl(baseUrl: string): { ok: true } | { ok: false; message: string } {
  let u: URL;
  try {
    u = new URL(baseUrl);
  } catch {
    return { ok: false, message: "invalid base_url" };
  }
  if (u.protocol !== "http:" && u.protocol !== "https:") {
    return { ok: false, message: "base_url must be http(s)" };
  }
  const host = u.hostname.toLowerCase().replace(/^\[|\]$/g, "");
  if (
    host === "169.254.169.254" ||
    host === "metadata.google.internal" ||
    host.endsWith(".metadata.google.internal")
  ) {
    return { ok: false, message: "blocked metadata host" };
  }
  // IPv4 link-local
  if (/^169\.254\./.test(host)) {
    return { ok: false, message: "blocked link-local host" };
  }
  if (u.protocol === "http:" && !isLocalHostname(host) && !isPrivateIpv4(host)) {
    return { ok: false, message: "http only allowed for localhost/private LAN" };
  }
  return { ok: true };
}

function isPrivateIpv4(host: string): boolean {
  const m = /^(\d+)\.(\d+)\.(\d+)\.(\d+)$/.exec(host);
  if (!m) return false;
  const a = Number(m[1]);
  const b = Number(m[2]);
  if (a === 10) return true;
  if (a === 192 && b === 168) return true;
  if (a === 172 && b >= 16 && b <= 31) return true;
  return false;
}
