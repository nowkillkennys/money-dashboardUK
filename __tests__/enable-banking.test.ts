import { describe, test, expect, beforeEach, afterEach, vi } from "vitest";
import { generateKeyPairSync, createVerify } from "node:crypto";

// Enable Banking is not configured in this project yet (no application has
// been registered), so these tests mock fetch and use a throwaway RSA key
// pair rather than calling a sandbox — there's no way to do more than this
// without real application credentials. They exercise JWT construction,
// request shaping, and response mapping against Enable Banking's documented
// AIS API shapes (https://enablebanking.com/docs/api/reference/).

const { publicKey, privateKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });

function decodeJwt(token: string) {
  const [headerB64, payloadB64, signatureB64] = token.split(".");
  const b64urlToBuffer = (s: string) => Buffer.from(s.replace(/-/g, "+").replace(/_/g, "/"), "base64");
  return {
    header: JSON.parse(b64urlToBuffer(headerB64).toString("utf8")),
    payload: JSON.parse(b64urlToBuffer(payloadB64).toString("utf8")),
    signingInput: `${headerB64}.${payloadB64}`,
    signature: b64urlToBuffer(signatureB64),
  };
}

let fetchMock: ReturnType<typeof vi.fn>;

beforeEach(() => {
  process.env.ENABLE_BANKING_APPLICATION_ID = "test-app-id";
  process.env.ENABLE_BANKING_PRIVATE_KEY = Buffer.from(
    privateKey.export({ type: "pkcs8", format: "pem" }) as string
  ).toString("base64");
  fetchMock = vi.fn();
  vi.stubGlobal("fetch", fetchMock);
});

afterEach(() => {
  vi.unstubAllGlobals();
  delete process.env.ENABLE_BANKING_APPLICATION_ID;
  delete process.env.ENABLE_BANKING_PRIVATE_KEY;
  vi.resetModules();
});

function jsonResponse(body: unknown, ok = true, status = 200) {
  return { ok, status, json: async () => body } as Response;
}

describe("enable-banking JWT signing", () => {
  test("signs a well-formed RS256 app token with the configured application id", async () => {
    fetchMock.mockResolvedValue(jsonResponse({ aspsps: [] }));
    const { listAspsps } = await import("../lib/workspace/enable-banking");
    await listAspsps("GB");
    const [, init] = fetchMock.mock.calls[0];
    const auth = (init.headers as Record<string, string>).Authorization;
    expect(auth).toMatch(/^Bearer /);
    const token = auth.replace("Bearer ", "");
    const { header, payload, signingInput, signature } = decodeJwt(token);
    expect(header).toEqual({ alg: "RS256", kid: "test-app-id", typ: "JWT" });
    expect(payload.iss).toBe("enablebanking.com");
    expect(payload.aud).toBe("api.enablebanking.com");
    expect(payload.exp - payload.iat).toBe(3600);
    const verifier = createVerify("RSA-SHA256");
    verifier.update(signingInput);
    expect(verifier.verify(publicKey, signature)).toBe(true);
  });

  test("refuses to sign when no application is configured", async () => {
    delete process.env.ENABLE_BANKING_APPLICATION_ID;
    const { listAspsps } = await import("../lib/workspace/enable-banking");
    await expect(listAspsps("GB")).rejects.toThrow("Enable Banking is not configured");
    expect(fetchMock).not.toHaveBeenCalled();
  });
});

describe("enable-banking AIS calls", () => {
  test("listAspsps requests GET /aspsps with the country filter", async () => {
    fetchMock.mockResolvedValue(
      jsonResponse({ aspsps: [{ name: "Monzo", country: "GB" }] })
    );
    const { listAspsps } = await import("../lib/workspace/enable-banking");
    const result = await listAspsps("GB");
    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe("https://api.enablebanking.com/aspsps?country=GB");
    expect(init.method).toBe("GET");
    expect(result).toEqual([{ name: "Monzo", country: "GB" }]);
  });

  test("startAuthorization posts the documented StartAuthorizationRequest shape", async () => {
    fetchMock.mockResolvedValue(
      jsonResponse({ url: "https://bank.example/consent", authorization_id: "auth-1" })
    );
    const { startAuthorization } = await import("../lib/workspace/enable-banking");
    const result = await startAuthorization({
      aspspName: "Monzo",
      aspspCountry: "GB",
      redirectUrl: "https://app.example/callback",
      validUntil: "2027-01-01T00:00:00Z",
      state: "abc-state",
    });
    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe("https://api.enablebanking.com/auth");
    expect(init.method).toBe("POST");
    expect(JSON.parse(init.body)).toEqual({
      aspsp: { name: "Monzo", country: "GB" },
      access: { valid_until: "2027-01-01T00:00:00Z" },
      state: "abc-state",
      redirect_url: "https://app.example/callback",
      psu_type: "personal",
    });
    expect(result).toEqual({ url: "https://bank.example/consent", authorizationId: "auth-1" });
  });

  test("exchangeCode posts the code and maps discovered accounts", async () => {
    fetchMock.mockResolvedValue(
      jsonResponse({
        session_id: "sess-1",
        accounts: [{ uid: "acc-1" }, { uid: "acc-2" }],
        access: { valid_until: "2027-03-01T00:00:00Z" },
      })
    );
    const { exchangeCode } = await import("../lib/workspace/enable-banking");
    const result = await exchangeCode("auth-code-xyz");
    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe("https://api.enablebanking.com/sessions");
    expect(JSON.parse(init.body)).toEqual({ code: "auth-code-xyz" });
    expect(result).toEqual({
      sessionId: "sess-1",
      accounts: [{ uid: "acc-1" }, { uid: "acc-2" }],
      validUntil: "2027-03-01T00:00:00Z",
    });
  });

  test("getAccountBalances maps HalBalances into a flat list", async () => {
    fetchMock.mockResolvedValue(
      jsonResponse({
        balances: [
          { balance_amount: { amount: "123.45", currency: "GBP" }, balance_type: "interimAvailable" },
        ],
      })
    );
    const { getAccountBalances } = await import("../lib/workspace/enable-banking");
    const result = await getAccountBalances("acc-1");
    expect(fetchMock.mock.calls[0][0]).toBe("https://api.enablebanking.com/accounts/acc-1/balances");
    expect(result).toEqual([{ amount: "123.45", currency: "GBP", type: "interimAvailable" }]);
  });

  test("getAccountTransactions passes date filters and maps credit/debit entries", async () => {
    fetchMock.mockResolvedValue(
      jsonResponse({
        transactions: [
          {
            entry_reference: "ext-1",
            booking_date: "2026-11-20",
            transaction_amount: { amount: "9.99", currency: "GBP" },
            credit_debit_indicator: "DBIT",
            remittance_information: ["Coffee shop"],
          },
        ],
        continuation_key: "next-page",
      })
    );
    const { getAccountTransactions } = await import("../lib/workspace/enable-banking");
    const result = await getAccountTransactions("acc-1", {
      dateFrom: "2026-11-01",
      dateTo: "2026-11-30",
    });
    const [url] = fetchMock.mock.calls[0];
    expect(url).toBe(
      "https://api.enablebanking.com/accounts/acc-1/transactions?date_from=2026-11-01&date_to=2026-11-30"
    );
    expect(result).toEqual({
      transactions: [
        {
          externalId: "ext-1",
          bookingDate: "2026-11-20",
          amount: "9.99",
          currency: "GBP",
          creditDebitIndicator: "DBIT",
          remittanceInformation: "Coffee shop",
        },
      ],
      continuationKey: "next-page",
    });
  });

  test("a non-2xx response is surfaced as a clear HttpError, not swallowed", async () => {
    fetchMock.mockResolvedValue(jsonResponse({}, false, 503));
    const { listAspsps } = await import("../lib/workspace/enable-banking");
    await expect(listAspsps("GB")).rejects.toThrow(/Enable Banking request failed \(503\)/);
  });

  test("never implements a payments/PIS endpoint", async () => {
    const client = await import("../lib/workspace/enable-banking");
    expect((client as Record<string, unknown>).createPayment).toBeUndefined();
    expect((client as Record<string, unknown>).startPayment).toBeUndefined();
  });
});
