type Env = Record<string, string | undefined>;

/**
 * Request headers trusted to carry the client IP, from
 * `TRUSTED_PROXY_HEADERS` (comma-separated, or `none`). Any client can send
 * one, so list a header only when a proxy in front of the API always
 * overwrites it. Unset trusts `cf-connecting-ip` on Kubernetes
 * (`KUBERNETES_SERVICE_HOST`), where hosted Signet runs behind the Fractal
 * edge, and nothing elsewhere
 */
const trustedProxyHeaders = (env: Env): string[] => {
  if (env.TRUSTED_PROXY_HEADERS === undefined)
    return env.KUBERNETES_SERVICE_HOST ? ["cf-connecting-ip"] : [];

  return env.TRUSTED_PROXY_HEADERS.split(",")
    .map((header) => header.trim().toLowerCase())
    .filter((header) => header && header !== "none");
};

/**
 * Proxies in front of the API that each append to `x-forwarded-for`, from
 * `TRUSTED_PROXY_HOPS` (default one: the edge, or signet-app, which forwards
 * the one client address it resolved)
 */
const trustedProxyHops = (env: Env): number => {
  const hops = Number(env.TRUSTED_PROXY_HOPS ?? 1);

  return Number.isInteger(hops) && hops >= 0 ? hops : 1;
};

/**
 * The client IP for the audit trail: the first trusted header that holds
 * one, else the `x-forwarded-for` entry `TRUSTED_PROXY_HOPS` positions from
 * the right (entries further left were written by the client and are never
 * read), else the socket address. `x-real-ip` is read only when trusted
 * @param headers - The request's headers, keyed in lowercase
 * @param socketAddress - The socket peer address
 * @param env - Environment to read, `process.env` by default
 */
export const clientIp = (
  headers: Record<string, string | undefined>,
  socketAddress?: string | null,
  env: Env = process.env,
): string | null => {
  for (const name of trustedProxyHeaders(env)) {
    const value = headers[name]?.trim();
    if (value) return value;
  }

  const hops = trustedProxyHops(env);
  const entries = (headers["x-forwarded-for"] ?? "")
    .split(",")
    .map((entry) => entry.trim())
    .filter(Boolean);
  const forwarded =
    hops > 0 ? entries[Math.max(0, entries.length - hops)] : undefined;

  return forwarded || socketAddress || null;
};
