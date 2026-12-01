import type { PoolClient } from "pg";
import { HttpError } from "./http";
import { encryptSecret } from "./secrets";
import { withUserDb } from "./db";

// Read-only lookup for the bank-sync callback route: finds the connection a
// consent redirect belongs to by its correlation state, scoped to the
// signed-in owner the same way every other read in this app is.
export function findBankConnectionByState(
  owner: string,
  state: string
): Promise<{ id: string; version: number } | undefined> {
  return withUserDb(owner, async (c) => {
    return (
      await c.query(
        "SELECT id,version FROM money_bank_connections WHERE user_id=$1 AND state=$2 AND status='pending_consent'",
        [owner, state]
      )
    ).rows[0];
  });
}

// Read-only lookup for the cron-protected sync run route: everything it
// needs to call Enable Banking and then replay results through sync.apply.
export interface SyncTarget {
  connectionId: string;
  connectionVersion: number;
  connectionAccountId: string;
  accountUid: string;
  moneyAccountVersion: number;
  lastSyncedAt: string | null;
}
export function findActiveSyncTargets(owner: string): Promise<SyncTarget[]> {
  return withUserDb(owner, async (c) => {
    return (
      await c.query(
        `SELECT conn.id AS connection_id, conn.version AS connection_version,
                ca.id AS connection_account_id, ca.enable_banking_account_id AS account_uid,
                a.version AS money_account_version, ca.last_synced_at
         FROM money_bank_connection_accounts ca
         JOIN money_bank_connections conn ON conn.id = ca.connection_id AND conn.user_id = ca.user_id
         JOIN money_accounts a ON a.id = ca.money_account_id AND a.user_id = ca.user_id
         WHERE ca.user_id=$1 AND conn.status='active' AND ca.money_account_id IS NOT NULL`,
        [owner]
      )
    ).rows.map((r) => ({
      connectionId: r.connection_id,
      connectionVersion: r.connection_version,
      connectionAccountId: r.connection_account_id,
      accountUid: r.account_uid,
      moneyAccountVersion: r.money_account_version,
      lastSyncedAt: r.last_synced_at,
    }));
  });
}

// Field allowlists per action category, merged into executeMainCommand's
// `allowed` map the same way goalFields/preferenceFields etc. are.
export const bankSyncFields: Record<string, string[]> = {
  bank_connection: [
    "aspsp_name",
    "aspsp_country",
    "state",
    "session_id",
    "consent_valid_until",
    "accounts",
    "connection_account_id",
    "money_account_id",
  ],
  sync: ["connection_account_id", "account_version", "transactions", "balance"],
};

function bad(message: string): never {
  throw new HttpError(400, message);
}
function uuid(value: unknown): string {
  if (
    typeof value !== "string" ||
    !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(value)
  )
    bad("Invalid identifier");
  return value.toLowerCase();
}
function amount(value: unknown): string {
  if (
    (typeof value !== "string" && typeof value !== "number") ||
    !/^(0|[1-9]\d{0,7})(\.\d{1,2})?$/.test(String(value))
  )
    bad("Enter a positive GBP amount with at most two decimal places");
  const result = String(value);
  const [whole, fraction = ""] = result.split(".");
  if (BigInt(whole + fraction.padEnd(2, "0")) === BigInt(0)) bad("Enter a positive amount");
  return result;
}
function civilDate(value: unknown): string {
  if (
    typeof value !== "string" ||
    !/^\d{4}-\d{2}-\d{2}$/.test(value) ||
    value.slice(0, 4) === "0000" ||
    !Number.isFinite(Date.parse(value + "T12:00:00Z")) ||
    new Date(value + "T12:00:00Z").toISOString().slice(0, 10) !== value
  )
    bad("Invalid date");
  return value;
}
function shortText(value: unknown, max: number, label: string): string {
  if (typeof value !== "string" || !value.trim() || value.length > max) bad(`Invalid ${label}`);
  return value.trim();
}
function version(observed: unknown, actual: unknown) {
  if (!Number.isSafeInteger(observed) || observed !== actual)
    throw new HttpError(409, "This item is out of date. Refresh before continuing.");
}

// Never let session_id_ciphertext/session_id_nonce reach a command response —
// they're encrypted, but there's no reason the browser or the command
// receipt/journal needs the bytes at all.
const CONNECTION_COLUMNS =
  "id,user_id,aspsp_name,aspsp_country,status,consent_valid_until,last_synced_at,last_error,version,created_at";

async function executeBankConnectionCommand(
  c: PoolClient,
  owner: string,
  input: Record<string, any>
): Promise<any | undefined> {
  const [, action] = String(input.action).split(".");

  if (action === "create") {
    if (
      Object.keys(input).some(
        (k) => !["action", "aspsp_name", "aspsp_country", "state"].includes(k)
      )
    )
      bad("Unknown command field");
    const aspspName = shortText(input.aspsp_name, 120, "bank name");
    const aspspCountry = shortText(input.aspsp_country, 2, "country code").toUpperCase();
    const state = shortText(input.state, 200, "consent state");
    return (
      await c.query(
        `INSERT INTO money_bank_connections(user_id,aspsp_name,aspsp_country,state) VALUES($1,$2,$3,$4) RETURNING ${CONNECTION_COLUMNS}`,
        [owner, aspspName, aspspCountry, state]
      )
    ).rows[0];
  }

  if (action === "activate") {
    if (
      Object.keys(input).some(
        (k) =>
          ![
            "action",
            "id",
            "version",
            "session_id",
            "consent_valid_until",
            "accounts",
          ].includes(k)
      )
    )
      bad("Unknown command field");
    const id = uuid(input.id);
    const connection = (
      await c.query("SELECT * FROM money_bank_connections WHERE user_id=$1 AND id=$2 FOR UPDATE", [
        owner,
        id,
      ])
    ).rows[0];
    if (!connection) throw new HttpError(404, "Bank connection not found");
    version(input.version, connection.version);
    if (connection.status !== "pending_consent") bad("Connection is not awaiting consent");
    const sessionId = shortText(input.session_id, 500, "session");
    const validUntil = civilDate(input.consent_valid_until);
    const accounts = Array.isArray(input.accounts) ? input.accounts : [];
    if (!accounts.length || accounts.length > 50) bad("Expected 1-50 discovered accounts");
    const { ciphertext, nonce } = encryptSecret(sessionId);
    await c.query(
      "UPDATE money_bank_connections SET status='active',session_id_ciphertext=$3,session_id_nonce=$4,consent_valid_until=$5,last_error=NULL,version=version+1 WHERE user_id=$1 AND id=$2",
      [owner, id, ciphertext, nonce, validUntil]
    );
    for (const acc of accounts) {
      const externalId = shortText(acc?.enable_banking_account_id, 200, "account reference");
      const displayName = shortText(acc?.display_name, 120, "account name");
      const currency = shortText(acc?.currency, 3, "currency").toUpperCase();
      await c.query(
        "INSERT INTO money_bank_connection_accounts(user_id,connection_id,enable_banking_account_id,display_name,currency) VALUES($1,$2,$3,$4,$5) ON CONFLICT(connection_id,enable_banking_account_id) DO NOTHING",
        [owner, id, externalId, displayName, currency]
      );
    }
    return (
      await c.query(`SELECT ${CONNECTION_COLUMNS} FROM money_bank_connections WHERE user_id=$1 AND id=$2`, [
        owner,
        id,
      ])
    ).rows[0];
  }

  if (action === "map_account") {
    if (
      Object.keys(input).some(
        (k) => !["action", "id", "version", "connection_account_id", "money_account_id"].includes(k)
      )
    )
      bad("Unknown command field");
    const id = uuid(input.connection_account_id);
    const connectionAccount = (
      await c.query(
        "SELECT * FROM money_bank_connection_accounts WHERE user_id=$1 AND id=$2 FOR UPDATE",
        [owner, id]
      )
    ).rows[0];
    if (!connectionAccount) throw new HttpError(404, "Discovered account not found");
    version(input.version, connectionAccount.version);
    const moneyAccountId = uuid(input.money_account_id);
    const moneyAccount = (
      await c.query("SELECT id FROM money_accounts WHERE user_id=$1 AND id=$2", [
        owner,
        moneyAccountId,
      ])
    ).rows[0];
    if (!moneyAccount) bad("Choose an existing account to link");
    return (
      await c.query(
        "UPDATE money_bank_connection_accounts SET money_account_id=$3,version=version+1 WHERE user_id=$1 AND id=$2 RETURNING *",
        [owner, id, moneyAccountId]
      )
    ).rows[0];
  }

  if (action === "reauthorize" || action === "disconnect") {
    if (Object.keys(input).some((k) => !["action", "id", "version"].includes(k)))
      bad("Unknown command field");
    const id = uuid(input.id);
    const connection = (
      await c.query("SELECT * FROM money_bank_connections WHERE user_id=$1 AND id=$2 FOR UPDATE", [
        owner,
        id,
      ])
    ).rows[0];
    if (!connection) throw new HttpError(404, "Bank connection not found");
    version(input.version, connection.version);
    const status = action === "reauthorize" ? "pending_consent" : "revoked";
    // Both paths clear the stored session — reauthorize because a fresh consent
    // replaces it, disconnect because a revoked connection shouldn't keep a
    // live credential around. Neither path touches already-imported
    // transactions or the discovered-account rows: this is a kill switch, not
    // a history deletion.
    return (
      await c.query(
        `UPDATE money_bank_connections SET status=$3,session_id_ciphertext=NULL,session_id_nonce=NULL,last_error=NULL,version=version+1 WHERE user_id=$1 AND id=$2 RETURNING ${CONNECTION_COLUMNS}`,
        [owner, id, status]
      )
    ).rows[0];
  }

  bad("Unsupported bank connection command");
}

async function executeSyncCommand(
  c: PoolClient,
  owner: string,
  input: Record<string, any>
): Promise<any | undefined> {
  if (input.action !== "sync.apply") return undefined;
  if (
    Object.keys(input).some(
      (k) => !["action", "connection_account_id", "account_version", "transactions", "balance"].includes(k)
    )
  )
    bad("Unknown command field");
  const connectionAccountId = uuid(input.connection_account_id);
  const connectionAccount = (
    await c.query(
      "SELECT * FROM money_bank_connection_accounts WHERE user_id=$1 AND id=$2 FOR UPDATE",
      [owner, connectionAccountId]
    )
  ).rows[0];
  if (!connectionAccount) throw new HttpError(404, "Bank connection account not found");
  if (!connectionAccount.money_account_id)
    bad("Map this discovered account to an existing account before syncing");
  const account = (
    await c.query("SELECT * FROM money_accounts WHERE user_id=$1 AND id=$2 FOR UPDATE", [
      owner,
      connectionAccount.money_account_id,
    ])
  ).rows[0];
  if (!account) throw new HttpError(404, "Linked account not found");
  version(input.account_version, account.version);

  const transactions = Array.isArray(input.transactions) ? input.transactions : [];
  if (transactions.length > 1000) bad("Too many transactions in one sync batch");
  let inserted = 0;
  for (const tx of transactions) {
    const externalId = shortText(tx?.external_id, 200, "transaction reference");
    const date = civilDate(tx?.date);
    const value = amount(tx?.amount);
    const type = tx?.type === "income" || tx?.type === "expense" ? tx.type : bad("Invalid transaction type");
    const merchant =
      tx?.merchant === undefined || tx?.merchant === null ? null : shortText(tx.merchant, 200, "merchant");
    const dedup = await c.query(
      "INSERT INTO money_bank_sync_transactions(user_id,connection_account_id,external_transaction_id,booked_date) VALUES($1,$2,$3,$4) ON CONFLICT(connection_account_id,external_transaction_id) DO NOTHING RETURNING id",
      [owner, connectionAccountId, externalId, date]
    );
    if (!dedup.rowCount) continue; // already imported by an earlier sync run
    inserted++;
    const row = (
      await c.query(
        "INSERT INTO money_transactions(user_id,type,date,amount,account_id,merchant,idempotency_key) VALUES($1,$2,$3,$4,$5,$6,$7) RETURNING id",
        [owner, type, date, value, account.id, merchant, `bank-sync:${externalId}`]
      )
    ).rows[0];
    await c.query(
      "UPDATE money_bank_sync_transactions SET money_transaction_id=$3 WHERE connection_account_id=$1 AND external_transaction_id=$2",
      [connectionAccountId, externalId, row.id]
    );
  }
  if (inserted > 0)
    await c.query("UPDATE money_accounts SET version=version+1 WHERE user_id=$1 AND id=$2", [
      owner,
      account.id,
    ]);
  return (
    await c.query(
      "UPDATE money_bank_connection_accounts SET last_synced_at=now(),version=version+1 WHERE user_id=$1 AND id=$2 RETURNING *",
      [owner, connectionAccountId]
    )
  ).rows[0];
}

export async function executeBankSyncCommand(
  c: PoolClient,
  owner: string,
  input: Record<string, any>
): Promise<any | undefined> {
  if (typeof input.action !== "string") return undefined;
  if (input.action.startsWith("bank_connection.")) return executeBankConnectionCommand(c, owner, input);
  if (input.action === "sync.apply") return executeSyncCommand(c, owner, input);
  return undefined;
}
