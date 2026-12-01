import { it, expect, afterAll, beforeAll } from "vitest";
import { randomUUID } from "node:crypto";
import { Pool } from "pg";
import { executeMainCommand, readMainTable } from "../../lib/workspace/main-repository";

const db = new Pool({ connectionString: process.env.WORKSPACE_ADMIN_DATABASE_URL });
const owners = [randomUUID(), randomUUID()];
const [owner, other] = owners;

beforeAll(async () => {
  for (const id of owners)
    await db.query(
      "INSERT INTO workspace_users(id,username,password_hash) VALUES($1,$2,'disabled')",
      [id, `test-${id}`]
    );
});

afterAll(async () => {
  for (const table of [
    "money_bank_sync_transactions",
    "money_bank_connection_accounts",
    "money_bank_connections",
    "money_transactions",
    "money_accounts",
    "money_command_receipts",
  ])
    await db.query(`DELETE FROM ${table} WHERE user_id=ANY($1::uuid[])`, [owners]);
  await db.query("DELETE FROM workspace_features WHERE owner_id=ANY($1::uuid[])", [owners]);
  await db.query("DELETE FROM workspace_users WHERE id=ANY($1::uuid[])", [owners]);
  await db.end();
});

const run = (who: string, input: Record<string, unknown>, key = randomUUID()) =>
  executeMainCommand(who, key, input);

it("creates a pending connection, keyed by the caller's own owner", async () => {
  const connection = await run(owner, {
    action: "bank_connection.create",
    aspsp_name: "Monzo",
    aspsp_country: "GB",
    state: "state-1",
  });
  expect(connection.row.status).toBe("pending_consent");
  expect(connection.row.user_id).toBe(owner);
  // A different owner's lookup must never see it (RLS + owner-scoped reads).
  expect(await readMainTable(other, "money_bank_connections")).toHaveLength(0);
});

it("activates a connection, encrypts the session id, discovers accounts, maps one, and syncs without duplicating on replay", async () => {
  const connection = await run(owner, {
    action: "bank_connection.create",
    aspsp_name: "Barclays",
    aspsp_country: "GB",
    state: "state-2",
  });

  const activated = await run(owner, {
    action: "bank_connection.activate",
    id: connection.id,
    version: connection.version,
    session_id: "super-secret-session-value",
    consent_valid_until: "2027-06-01",
    accounts: [{ enable_banking_account_id: "ext-acc-1", display_name: "Current account", currency: "GBP" }],
  });
  expect(activated.row.status).toBe("active");
  // The command response must never carry the ciphertext/nonce columns.
  expect(activated.row.session_id_ciphertext).toBeUndefined();

  const storedRow = (
    await db.query("SELECT session_id_ciphertext FROM money_bank_connections WHERE id=$1", [
      connection.id,
    ])
  ).rows[0];
  expect(Buffer.isBuffer(storedRow.session_id_ciphertext)).toBe(true);
  expect(storedRow.session_id_ciphertext.toString("utf8")).not.toContain("super-secret-session-value");

  const discovered = (await readMainTable(owner, "money_bank_connection_accounts"))[0];
  expect(discovered.enable_banking_account_id).toBe("ext-acc-1");

  const moneyAccount = await run(owner, {
    action: "bank.create",
    name: "Barclays current",
    type: "checking",
    starting_balance: 0,
  });

  const mapped = await run(owner, {
    action: "bank_connection.map_account",
    connection_account_id: discovered.id,
    version: discovered.version,
    money_account_id: moneyAccount.id,
  });
  expect(mapped.row.money_account_id).toBe(moneyAccount.id);

  // sync.apply is gated by bank_sync, independent of "manual".
  await expect(
    run(owner, {
      action: "sync.apply",
      connection_account_id: discovered.id,
      account_version: moneyAccount.version,
      transactions: [{ external_id: "tx-1", date: "2026-11-20", amount: "9.99", type: "expense" }],
    })
  ).rejects.toThrow("Bank sync is disabled");

  await db.query(
    "INSERT INTO workspace_features(owner_id,bank_sync) VALUES($1,true) ON CONFLICT(owner_id) DO UPDATE SET bank_sync=true",
    [owner]
  );

  const batch = {
    action: "sync.apply",
    connection_account_id: discovered.id,
    account_version: moneyAccount.version,
    transactions: [
      { external_id: "tx-1", date: "2026-11-20", amount: "9.99", type: "expense", merchant: "Coffee" },
      { external_id: "tx-2", date: "2026-11-21", amount: "1200.00", type: "income" },
    ],
  };
  await run(owner, batch);
  expect(await readMainTable(owner, "money_transactions")).toHaveLength(2);

  // Re-running the exact same batch (as a scheduler re-fetching an overlap
  // window would) must not duplicate either transaction.
  const refreshedAccount = (await readMainTable(owner, "money_accounts"))[0];
  await run(owner, { ...batch, account_version: refreshedAccount.version }, randomUUID());
  expect(await readMainTable(owner, "money_transactions")).toHaveLength(2);
});

it("disconnect clears the stored session but keeps imported history", async () => {
  const connection = await run(owner, {
    action: "bank_connection.create",
    aspsp_name: "Revolut",
    aspsp_country: "GB",
    state: "state-3",
  });
  const activated = await run(owner, {
    action: "bank_connection.activate",
    id: connection.id,
    version: connection.version,
    session_id: "another-secret",
    consent_valid_until: "2027-06-01",
    accounts: [{ enable_banking_account_id: "ext-acc-2", display_name: "Revolut", currency: "GBP" }],
  });
  const disconnected = await run(owner, {
    action: "bank_connection.disconnect",
    id: activated.id,
    version: activated.version,
  });
  expect(disconnected.row.status).toBe("revoked");
  const row = (
    await db.query("SELECT session_id_ciphertext FROM money_bank_connections WHERE id=$1", [
      activated.id,
    ])
  ).rows[0];
  expect(row.session_id_ciphertext).toBeNull();
  // Discovered accounts from before the disconnect are still there.
  const accounts = await readMainTable(owner, "money_bank_connection_accounts");
  expect(accounts.some((a: any) => a.enable_banking_account_id === "ext-acc-2")).toBe(true);
});

it("rejects a stale version on activate", async () => {
  const connection = await run(owner, {
    action: "bank_connection.create",
    aspsp_name: "Aqua",
    aspsp_country: "GB",
    state: "state-4",
  });
  await expect(
    run(owner, {
      action: "bank_connection.activate",
      id: connection.id,
      version: connection.version + 1,
      session_id: "x",
      consent_valid_until: "2027-06-01",
      accounts: [{ enable_banking_account_id: "ext-acc-3", display_name: "Aqua", currency: "GBP" }],
    })
  ).rejects.toThrow();
});
