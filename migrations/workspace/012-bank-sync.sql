BEGIN;
CREATE TABLE money_bank_connections(id uuid PRIMARY KEY DEFAULT gen_random_uuid(),user_id uuid NOT NULL REFERENCES workspace_users(id),aspsp_name text NOT NULL,aspsp_country text NOT NULL,status text NOT NULL DEFAULT 'pending_consent' CHECK(status IN ('pending_consent','active','expired','revoked','error')),state text,session_id_ciphertext bytea,session_id_nonce bytea,consent_valid_until date,last_synced_at timestamptz,last_error text,version integer NOT NULL DEFAULT 1 CHECK(version>0),created_at timestamptz NOT NULL DEFAULT now(),UNIQUE(user_id,id));
ALTER TABLE money_bank_connections ENABLE ROW LEVEL SECURITY;
ALTER TABLE money_bank_connections FORCE ROW LEVEL SECURITY;
CREATE POLICY owner_only ON money_bank_connections USING(user_id=nullif(current_setting('app.user_id',true),'')::uuid) WITH CHECK(user_id=nullif(current_setting('app.user_id',true),'')::uuid);
GRANT SELECT,INSERT,UPDATE ON money_bank_connections TO workspace_app;

CREATE TABLE money_bank_connection_accounts(id uuid PRIMARY KEY DEFAULT gen_random_uuid(),user_id uuid NOT NULL REFERENCES workspace_users(id),connection_id uuid NOT NULL,enable_banking_account_id text NOT NULL,display_name text NOT NULL,currency text NOT NULL,money_account_id uuid,last_synced_at timestamptz,version integer NOT NULL DEFAULT 1 CHECK(version>0),created_at timestamptz NOT NULL DEFAULT now(),FOREIGN KEY(user_id,connection_id) REFERENCES money_bank_connections(user_id,id),FOREIGN KEY(user_id,money_account_id) REFERENCES money_accounts(user_id,id),UNIQUE(connection_id,enable_banking_account_id),UNIQUE(user_id,id));
ALTER TABLE money_bank_connection_accounts ENABLE ROW LEVEL SECURITY;
ALTER TABLE money_bank_connection_accounts FORCE ROW LEVEL SECURITY;
CREATE POLICY owner_only ON money_bank_connection_accounts USING(user_id=nullif(current_setting('app.user_id',true),'')::uuid) WITH CHECK(user_id=nullif(current_setting('app.user_id',true),'')::uuid);
GRANT SELECT,INSERT,UPDATE ON money_bank_connection_accounts TO workspace_app;

-- Dedup ledger for synced transactions, same spirit as workspace_pdf_previews'
-- file_hash uniqueness: re-running a sync must never duplicate a transaction.
CREATE TABLE money_bank_sync_transactions(id uuid PRIMARY KEY DEFAULT gen_random_uuid(),user_id uuid NOT NULL REFERENCES workspace_users(id),connection_account_id uuid NOT NULL,external_transaction_id text NOT NULL,money_transaction_id uuid,booked_date date NOT NULL,imported_at timestamptz NOT NULL DEFAULT now(),FOREIGN KEY(user_id,connection_account_id) REFERENCES money_bank_connection_accounts(user_id,id),FOREIGN KEY(user_id,money_transaction_id) REFERENCES money_transactions(user_id,id),UNIQUE(connection_account_id,external_transaction_id));
ALTER TABLE money_bank_sync_transactions ENABLE ROW LEVEL SECURITY;
ALTER TABLE money_bank_sync_transactions FORCE ROW LEVEL SECURITY;
CREATE POLICY owner_only ON money_bank_sync_transactions USING(user_id=nullif(current_setting('app.user_id',true),'')::uuid) WITH CHECK(user_id=nullif(current_setting('app.user_id',true),'')::uuid);
GRANT SELECT,INSERT,UPDATE ON money_bank_sync_transactions TO workspace_app;

-- Automated sync gets its own on/off switches, independent of "manual"
-- hand-entry — see lib/workspace/main-repository.ts's workspace_features gate.
-- catalog_sync is added here (not in the later catalog-scraper migration)
-- so the shared gate query never references a column that doesn't exist yet.
ALTER TABLE workspace_features ADD COLUMN bank_sync boolean NOT NULL DEFAULT false;
ALTER TABLE workspace_features ADD COLUMN catalog_sync boolean NOT NULL DEFAULT false;
COMMIT;
