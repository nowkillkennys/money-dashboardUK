// Creates and extends local workspace credentials. Never prints secret values.
// Idempotent per key: running this again only adds keys that are still missing,
// it never rotates or overwrites a secret that's already there.
const fs = require("node:fs");
const path = require("node:path");
const { randomBytes } = require("node:crypto");
const dir = path.join(process.cwd(), ".uk-work");
fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
const file = path.join(dir, "workspace.env");

const existing = fs.existsSync(file) ? fs.readFileSync(file, "utf8") : "";
const has = (key) => new RegExp(`^${key}=`, "m").test(existing);
const lines = [];

if (!has("POSTGRES_PASSWORD")) {
  const [admin, auth, app] = [0, 1, 2].map(() => randomBytes(32).toString("hex"));
  lines.push(
    `POSTGRES_PASSWORD=${admin}`,
    `WORKSPACE_AUTH_PASSWORD=${auth}`,
    `WORKSPACE_APP_PASSWORD=${app}`,
    `WORKSPACE_ADMIN_DATABASE_URL=postgresql://postgres:${admin}@db:5432/workspace`,
    `WORKSPACE_AUTH_DATABASE_URL=postgresql://auth_service:${auth}@db:5432/workspace`,
    `WORKSPACE_DATABASE_URL=postgresql://workspace_app:${app}@db:5432/workspace`
  );
}

// AES-256-GCM key for lib/workspace/secrets.ts (encrypted-at-rest bank-sync
// sessions and catalog-account credentials). 32 random bytes, base64.
if (!has("WORKSPACE_SECRETS_KEY")) {
  lines.push(`WORKSPACE_SECRETS_KEY=${randomBytes(32).toString("base64")}`);
}

// Bearer secret for the unattended bank-sync/catalog-sync run routes, called
// by a host-level scheduler (no browser session). Same shape as the
// upstream template's (unused, Vercel-only) CRON_SECRET.
if (!has("WORKSPACE_CRON_SECRET")) {
  lines.push(`WORKSPACE_CRON_SECRET=${randomBytes(32).toString("base64")}`);
}

if (lines.length === 0) {
  console.log("Existing workspace configuration already has every key; nothing to add.");
  process.exit(0);
}

fs.writeFileSync(file, lines.join("\n") + "\n", { mode: 0o600, flag: "a" });
console.log(
  existing
    ? "Added missing workspace configuration keys to the existing file."
    : "New private local workspace configuration created."
);
