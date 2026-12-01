import { randomUUID } from "node:crypto";
import { NextResponse } from "next/server";
import { requireWorkspaceSession } from "@/lib/workspace/auth";
import { HttpError, jsonError, workspaceOrigin } from "@/lib/workspace/http";
import { executeMainCommand } from "@/lib/workspace/main-repository";
import { exchangeCode, getAccountDetails } from "@/lib/workspace/enable-banking";
import { findBankConnectionByState } from "@/lib/workspace/main-bank-sync";

// Enable Banking redirects the user's own browser back here after they
// grant (or refuse) consent at their bank, so the normal session cookie is
// still present — this still requires a signed-in session, same as every
// other workspace route.
export async function GET(request: Request) {
  try {
    const user = await requireWorkspaceSession(request);
    const url = new URL(request.url);
    const code = url.searchParams.get("code");
    const state = url.searchParams.get("state");
    const error = url.searchParams.get("error");
    const settingsUrl = `${workspaceOrigin().origin}/settings`;
    if (error) return NextResponse.redirect(`${settingsUrl}?bank_sync=declined`);
    if (!code || !state) throw new HttpError(400, "Missing consent response");

    const pending = await findBankConnectionByState(user.id, state);
    if (!pending) throw new HttpError(404, "No matching pending bank connection");

    const session = await exchangeCode(code);
    const accounts = await Promise.all(
      session.accounts.map(async (a) => {
        const details = await getAccountDetails(a.uid);
        return {
          enable_banking_account_id: a.uid,
          display_name: details.name ?? details.accountId,
          currency: details.currency,
        };
      })
    );

    await executeMainCommand(user.id, randomUUID(), {
      action: "bank_connection.activate",
      id: pending.id,
      version: pending.version,
      session_id: session.sessionId,
      consent_valid_until: (session.validUntil ?? new Date(Date.now() + 90 * 24 * 60 * 60 * 1000).toISOString()).slice(0, 10),
      accounts,
    });

    return NextResponse.redirect(`${settingsUrl}?bank_sync=connected`);
  } catch (error) {
    return jsonError(error);
  }
}
