import { describe, expect, test } from "bun:test";

import { clientIp } from "./clientIp.ts";

describe("clientIp", () => {
  test("ignores a client-sent cf-connecting-ip and x-real-ip off Kubernetes", () => {
    const headers = {
      "cf-connecting-ip": "198.51.100.1",
      "x-real-ip": "198.51.100.2",
      "x-forwarded-for": "198.51.100.3, 203.0.113.7",
    };
    expect(clientIp(headers, "10.0.0.1", {})).toBe("203.0.113.7");
  });

  test("reads cf-connecting-ip on Kubernetes by default", () => {
    expect(
      clientIp({ "cf-connecting-ip": "203.0.113.8" }, "10.0.0.1", {
        KUBERNETES_SERVICE_HOST: "10.96.0.1",
      }),
    ).toBe("203.0.113.8");
  });

  test("counts trusted proxy hops from the right", () => {
    const headers = {
      "x-forwarded-for": "198.51.100.3, 203.0.113.9, 10.0.0.2",
    };
    expect(clientIp(headers, null, { TRUSTED_PROXY_HOPS: "2" })).toBe(
      "203.0.113.9",
    );
    expect(clientIp(headers, "10.0.0.1", { TRUSTED_PROXY_HOPS: "0" })).toBe(
      "10.0.0.1",
    );
  });

  test("falls back to the socket, then null", () => {
    expect(clientIp({ "x-real-ip": "198.51.100.2" }, "10.0.0.1", {})).toBe(
      "10.0.0.1",
    );
    expect(clientIp({}, null, {})).toBeNull();
  });
});
