import { randomUUID, timingSafeEqual } from "node:crypto";
import { NextResponse } from "next/server";
import { HttpError, jsonError } from "@/lib/workspace/http";
import { executeMainCommand } from "@/lib/workspace/main-repository";
import { getAccountTransactions } from "@/lib/workspace/enable-banking";
import { findActiveSyncTargets } from "@/lib/workspace/main-bank-sync";

// Unattended endpoint for a host-level scheduler (cron/systemd timer) to
// call — no browser session exists at that point, so it authenticates with
// a bearer secret instead, same shape as the (unused, Vercel-only)
// /api/push/cron route this template shipped with. The scheduler passes
// its own owner_id explicitly; the app's DB role has no grant to enumerate
// workspace_users itself (by design — see migrations/workspace/001-auth.sql),
// and this is a single-operator app, so that's the simplest option that
// doesn't require loosening that boundary.
function checkCronAuth(request: Request) {
  const expected = process.env.WORKSPACE_CRON_SECRET;
  if (!expected) throw new HttpError(503, "Bank sync scheduler is not configured");
  const header = request.headers.get("authorization") ?? "";
  const provided = header.startsWith("Bearer ") ? header.slice(7) : "";
  const a = Buffer.from(provided);
  const b = Buffer.from(expected);
  if (a.length !== b.length || !timingSafeEqual(a, b)) throw new HttpError(401, "Unauthorized");
}

const MIN_HOURS_BETWEEN_SYNCS = 6; // Enable Banking background fetches are bank-limited anyway.
const LOOKBACK_DAYS = 35; // overlap window so late-booked/corrected transactions still get caught; dedup handles repeats.

export async function POST(request: Request) {
  try {
    checkCronAuth(request);
    const body = await request.json().catch(() => ({}));
    if (
      typeof body.owner_id !== "string" ||
      !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(body.owner_id)
    )
      throw new HttpError(400, "owner_id is required");
    const owner = body.owner_id;

    const targets = await findActiveSyncTargets(owner);
    const results: Array<{ connectionAccountId: string; status: string; detail?: string }> = [];

    for (const target of targets) {
      if (
        target.lastSyncedAt &&
        Date.now() - new Date(target.lastSyncedAt).getTime() < MIN_HOURS_BETWEEN_SYNCS * 60 * 60 * 1000
      ) {
        results.push({ connectionAccountId: target.connectionAccountId, status: "skipped-recent" });
        continue;
      }
      try {
        const dateFrom = new Date(Date.now() - LOOKBACK_DAYS * 24 * 60 * 60 * 1000)
          .toISOString()
          .slice(0, 10);
        const page = await getAccountTransactions(target.accountUid, { dateFrom });
        const transactions = page.transactions
          .filter((t) => t.bookingDate) // only booked transactions become ledger entries; pending ones wait.
          .map((t) => ({
            external_id: t.externalId,
            date: t.bookingDate as string,
            amount: t.amount,
            type: t.creditDebitIndicator === "CRDT" ? "income" : "expense",
            merchant: t.remittanceInformation,
          }));
        await executeMainCommand(owner, randomUUID(), {
          action: "sync.apply",
          connection_account_id: target.connectionAccountId,
          account_version: target.moneyAccountVersion,
          transactions,
        });
        results.push({ connectionAccountId: target.connectionAccountId, status: "synced" });
      } catch (error) {
        if (error instanceof HttpError && (error.status === 401 || error.status === 403)) {
          // Consent has lapsed — don't retry silently, force a human back
          // through the consent flow. The UI reads status to show a banner.
          await executeMainCommand(owner, randomUUID(), {
            action: "bank_connection.reauthorize",
            id: target.connectionId,
            version: target.connectionVersion,
          }).catch(() => undefined); // best-effort; a concurrent run may have already flipped it
          results.push({
            connectionAccountId: target.connectionAccountId,
            status: "needs-reauthorization",
          });
        } else {
          results.push({
            connectionAccountId: target.connectionAccountId,
            status: "error",
            detail: error instanceof Error ? error.message : "Unknown error",
          });
        }
      }
    }

    return NextResponse.json({ results }, { headers: { "Cache-Control": "private, no-store" } });
  } catch (error) {
    return jsonError(error);
  }
}
