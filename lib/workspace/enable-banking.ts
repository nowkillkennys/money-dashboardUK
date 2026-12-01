import { createSign, randomUUID } from "node:crypto";
import { HttpError } from "./http";

// A thin, read-only client for Enable Banking's AIS (Account Information
// Service) API. Deliberately does not implement /payments or any other
// Payment Initiation Service (PIS) endpoint — this app never initiates a
// payment through a bank connection, only reads balances/transactions.
//
// No official SDK exists (Enable Banking's own JS client is proprietary,
// available only on request from them). This client is written directly
// against their public API reference (https://enablebanking.com/docs/api/),
// in the same "no new dependency, use node:crypto directly" style as the
// rest of lib/workspace. Re-verify against current docs if Enable Banking
// changes their API shape — this was written from their documented AIS
// endpoints, not from runtime testing against a live app (no credentials
// exist yet for this project).

const BASE_URL = process.env.ENABLE_BANKING_BASE_URL ?? "https://api.enablebanking.com";

function base64url(input: Buffer): string {
  return input.toString("base64").replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

function privateKeyPem(): string {
  const raw = process.env.ENABLE_BANKING_PRIVATE_KEY;
  if (!raw) throw new HttpError(503, "Enable Banking is not configured");
  // Stored base64-encoded in the env file so the multi-line PEM survives a
  // single-line KEY=VALUE env file untouched; decode it here.
  const pem = raw.includes("BEGIN") ? raw : Buffer.from(raw, "base64").toString("utf8");
  if (!pem.includes("PRIVATE KEY")) throw new HttpError(503, "Enable Banking key is malformed");
  return pem;
}

function applicationId(): string {
  const id = process.env.ENABLE_BANKING_APPLICATION_ID;
  if (!id) throw new HttpError(503, "Enable Banking is not configured");
  return id;
}

// RS256 application JWT, signed fresh per call rather than cached — request
// volume here is low (a personal app, a handful of accounts), so the extra
// signing cost isn't worth a cache-invalidation path.
function appToken(): string {
  const header = { alg: "RS256", kid: applicationId(), typ: "JWT" };
  const now = Math.floor(Date.now() / 1000);
  const payload = { iss: "enablebanking.com", aud: "api.enablebanking.com", iat: now, exp: now + 3600 };
  const signingInput = `${base64url(Buffer.from(JSON.stringify(header)))}.${base64url(Buffer.from(JSON.stringify(payload)))}`;
  const signature = createSign("RSA-SHA256").update(signingInput).sign(privateKeyPem());
  return `${signingInput}.${base64url(signature)}`;
}

async function call<T>(method: "GET" | "POST", path: string, body?: unknown): Promise<T> {
  // Built outside the try block: a missing/malformed key must surface as
  // its own HttpError, not get masked as a generic network failure below.
  const headers = {
    Authorization: `Bearer ${appToken()}`,
    ...(body ? { "Content-Type": "application/json" } : {}),
  };
  let response: Response;
  try {
    response = await fetch(`${BASE_URL}${path}`, {
      method,
      headers,
      body: body ? JSON.stringify(body) : undefined,
    });
  } catch {
    throw new HttpError(502, "Could not reach Enable Banking");
  }
  if (!response.ok) {
    // Never include response headers/body verbatim — they could echo back
    // request details. 401/403 is kept as-is (not relabelled) so callers can
    // tell "consent lapsed, needs reauth" apart from a transient failure.
    throw new HttpError(response.status, `Enable Banking request failed (${response.status})`);
  }
  return response.json() as Promise<T>;
}

export interface Aspsp {
  name: string;
  country: string;
  logo?: string;
}

export function listAspsps(country: string): Promise<Aspsp[]> {
  return call<{ aspsps: Aspsp[] }>("GET", `/aspsps?country=${encodeURIComponent(country)}`).then(
    (r) => r.aspsps
  );
}

export interface StartAuthorizationResult {
  url: string;
  authorizationId: string;
}

export function startAuthorization(params: {
  aspspName: string;
  aspspCountry: string;
  redirectUrl: string;
  validUntil: string; // ISO 8601 date-time
  state: string;
}): Promise<StartAuthorizationResult> {
  return call<{ url: string; authorization_id: string }>("POST", "/auth", {
    aspsp: { name: params.aspspName, country: params.aspspCountry },
    access: { valid_until: params.validUntil },
    state: params.state,
    redirect_url: params.redirectUrl,
    psu_type: "personal",
  }).then((r) => ({ url: r.url, authorizationId: r.authorization_id }));
}

export interface AuthorizedAccount {
  uid: string;
}

export interface AuthorizeSessionResult {
  sessionId: string;
  accounts: AuthorizedAccount[];
  validUntil: string | null;
}

export function exchangeCode(code: string): Promise<AuthorizeSessionResult> {
  return call<{
    session_id: string;
    accounts: { uid: string }[];
    access?: { valid_until?: string };
  }>("POST", "/sessions", { code }).then((r) => ({
    sessionId: r.session_id,
    accounts: r.accounts.map((a) => ({ uid: a.uid })),
    validUntil: r.access?.valid_until ?? null,
  }));
}

export interface AccountDetails {
  accountId: string;
  name: string | null;
  currency: string;
}

export function getAccountDetails(accountUid: string): Promise<AccountDetails> {
  return call<{ uid?: string; account_id?: { iban?: string }; name?: string; currency: string }>(
    "GET",
    `/accounts/${encodeURIComponent(accountUid)}/details`
  ).then((r) => ({
    accountId: r.uid ?? r.account_id?.iban ?? accountUid,
    name: r.name ?? null,
    currency: r.currency,
  }));
}

export interface AccountBalance {
  amount: string;
  currency: string;
  type: string;
}

export function getAccountBalances(accountUid: string): Promise<AccountBalance[]> {
  return call<{ balances: { balance_amount: { amount: string; currency: string }; balance_type: string }[] }>(
    "GET",
    `/accounts/${encodeURIComponent(accountUid)}/balances`
  ).then((r) =>
    r.balances.map((b) => ({
      amount: b.balance_amount.amount,
      currency: b.balance_amount.currency,
      type: b.balance_type,
    }))
  );
}

export interface AccountTransaction {
  externalId: string;
  bookingDate: string | null;
  amount: string;
  currency: string;
  creditDebitIndicator: "CRDT" | "DBIT";
  remittanceInformation: string | null;
}

export interface AccountTransactionsPage {
  transactions: AccountTransaction[];
  continuationKey: string | null;
}

export function getAccountTransactions(
  accountUid: string,
  params: { dateFrom?: string; dateTo?: string; continuationKey?: string }
): Promise<AccountTransactionsPage> {
  const query = new URLSearchParams();
  if (params.dateFrom) query.set("date_from", params.dateFrom);
  if (params.dateTo) query.set("date_to", params.dateTo);
  if (params.continuationKey) query.set("continuation_key", params.continuationKey);
  const qs = query.toString();
  return call<{
    transactions: {
      entry_reference?: string;
      transaction_id?: string;
      booking_date?: string;
      transaction_amount: { amount: string; currency: string };
      credit_debit_indicator: "CRDT" | "DBIT";
      remittance_information?: string[] | string;
    }[];
    continuation_key?: string;
  }>("GET", `/accounts/${encodeURIComponent(accountUid)}/transactions${qs ? `?${qs}` : ""}`).then(
    (r) => ({
      transactions: r.transactions.map((t) => ({
        externalId: t.entry_reference ?? t.transaction_id ?? `${t.booking_date}:${t.transaction_amount.amount}`,
        bookingDate: t.booking_date ?? null,
        amount: t.transaction_amount.amount,
        currency: t.transaction_amount.currency,
        creditDebitIndicator: t.credit_debit_indicator,
        remittanceInformation: Array.isArray(t.remittance_information)
          ? t.remittance_information.join(" ")
          : (t.remittance_information ?? null),
      })),
      continuationKey: r.continuation_key ?? null,
    })
  );
}

export function newAuthorizationState(): string {
  return randomUUID();
}
