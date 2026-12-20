type Env = Record<string, string | undefined>;

/** Headers carrying a forwarded chain, read only through `TRUSTED_PROXY_HOPS` */
const FORWARDED_CHAIN_HEADERS = new Set(["x-forwarded-for", "forwarded"]);

let warnedForwardedChain = false;

/**
 * Whether the API runs behind the Fractal edge (hosted Signet), which
 * overwrites `cf-connecting-ip`. The operator sets `FRACTAL_EDGE=cloudflare`;
 * any Kubernetes pod counts too until every service carries it
 */
const behindFractalEdge = (env: Env): boolean =>
  env.FRACTAL_EDGE === "cloudflare" || Boolean(env.KUBERNETES_SERVICE_HOST);

/**
 * Request headers trusted to carry the client IP, from
 * `TRUSTED_PROXY_HEADERS` (comma-separated; blank or `none` for none). Any
 * client can send one, so list a header only when a proxy in front of the API
 * always overwrites it. Unset trusts `cf-connecting-ip` behind the Fractal
 * edge and nothing elsewhere. A forwarded chain (`x-forwarded-for`,
 * `forwarded`) is never trusted as one address: it is ignored with a warning,
 * since `TRUSTED_PROXY_HOPS` reads it
 */
const trustedProxyHeaders = (env: Env): string[] => {
  if (env.TRUSTED_PROXY_HEADERS === undefined)
    return behindFractalEdge(env) ? ["cf-connecting-ip"] : [];

  const headers = env.TRUSTED_PROXY_HEADERS.split(",")
    .map((header) => header.trim().toLowerCase())
    .filter((header) => header && header !== "none");
  const chains = headers.filter((header) =>
    FORWARDED_CHAIN_HEADERS.has(header),
  );
  if (chains.length > 0 && !warnedForwardedChain) {
    warnedForwardedChain = true;
    console.warn(
      `TRUSTED_PROXY_HEADERS lists ${chains.join(", ")}, ignored: set TRUSTED_PROXY_HOPS for a forwarded chain`,
    );
  }

  return headers.filter((header) => !FORWARDED_CHAIN_HEADERS.has(header));
};

/**
 * Proxies in front of the API that each append to `x-forwarded-for`, from
 * `TRUSTED_PROXY_HOPS` (default one: the edge, or signet-app, which forwards
 * the one client address it resolved)
 */
const trustedProxyHops = (env: Env): number => {
  const value = env.TRUSTED_PROXY_HOPS?.trim();
  if (!value) return 1;
  const hops = Number(value);

  return Number.isInteger(hops) && hops >= 0 ? hops : 1;
};

/**
 * The client IP for the audit trail: the first trusted header that holds
 * one, else the `x-forwarded-for` entry `TRUSTED_PROXY_HOPS` positions from
 * the right (entries further left were written by the client and are never
 * read; `TRUSTED_PROXY_HOPS=0` reads none), else the socket address. `x-real-ip` is read only when trusted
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
