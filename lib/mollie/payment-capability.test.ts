import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { sql } from "drizzle-orm";
import { loadIsolated } from "../testing/isolated-module";

// Mollie's 200 example from https://docs.mollie.com/reference/list-capabilities.
const dashboard = { href: "https://my.mollie.com/dashboard/...", type: "text/html" };
const documentedResponse = {
  count: 2,
  _embedded: {
    capabilities: [
      { resource: "capability", name: "payments", status: "enabled", statusReason: null, requirements: [] },
      {
        resource: "capability", name: "settlements", status: "pending", statusReason: "onboarding-information-needed",
        requirements: [
          { id: "process-first-payment", dueDate: null, status: "requested", _links: { dashboard } },
          { id: "needs-data", dueDate: "2024-05-14T01:29:09+00:00", status: "past-due", _links: { dashboard } },
        ],
      },
    ],
  },
  _links: { documentation: { href: "https://docs.mollie.com/reference/list-capabilities", type: "text/html" } },
};

function getSummary(response: Response) {
  const execute = async () => ({ rows: [{
    status: "connected",
    grantedScopes: connections.REQUIRED_MOLLIE_CONNECT_SCOPES,
    accessTokenCiphertext: "fixture-access",
    refreshTokenCiphertext: "fixture-refresh",
    accessTokenExpiresAt: new Date(Date.now() + 3_600_000).toISOString(),
  }] });
  const connections = loadIsolated<typeof import("./tenant-connections")>("lib/mollie/tenant-connections.ts", {
    "server-only": {}, "node:crypto": {}, "drizzle-orm": { sql },
    "@/lib/db": { transaction: (work: (tx: { execute: typeof execute }) => unknown) => work({ execute }) },
    "@/lib/env": {}, "@/lib/mollie/tenant-credentials": {},
    "@/lib/tenant-credential-encryption": { decryptTenantCredential: () => "fixture-token" },
  }, {
    process: { env: {} },
    fetch: async (url: string) => {
      assert.equal(url, "https://api.mollie.com/v2/capabilities");
      return response;
    },
  });
  return connections.getTenantMollieCapabilitySummary("fixture-tenant");
}

describe("Mollie payment capability readiness", () => {
  it("reports payments ready for Mollie's example while settlements await a first payment", async () => {
    const result = await getSummary(Response.json(documentedResponse));
    assert.equal(result.state, "ready");
    assert.equal(result.paymentReady, true);
  });

  for (const status of ["pending", "disabled", "unrequested", undefined]) {
    it(`requires action when payments is ${status ?? "missing"} even if settlements are enabled`, async () => {
      const capabilities = [
        { name: "settlements", status: "enabled" },
        ...(status ? [{ name: "payments", status }] : []),
      ];
      const result = await getSummary(Response.json({ _embedded: { capabilities } }));
      assert.equal(result.state, "action_required");
      assert.equal(result.paymentReady, false);
    });
  }

  it("keeps payment readiness unavailable on a failed capability request", async () => {
    const result = await getSummary(new Response(null, { status: 503 }));
    assert.equal(result.state, "unavailable");
    assert.equal(result.paymentReady, false);
  });
});
