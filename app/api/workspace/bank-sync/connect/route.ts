import { randomUUID } from "node:crypto";
import { NextResponse } from "next/server";
import { requireWorkspaceSession } from "@/lib/workspace/auth";
import { checkedWriteRequest, HttpError, jsonError, workspaceOrigin } from "@/lib/workspace/http";
import { executeMainCommand } from "@/lib/workspace/main-repository";
import { startAuthorization, newAuthorizationState } from "@/lib/workspace/enable-banking";

// Starts an Enable Banking AIS consent flow for one bank. The actual
// network call to Enable Banking happens here, outside any database
// transaction — main-repository.ts's commands never do I/O, only the
// routes around them do (same separation pdf.ts uses between extraction
// and confirmation).
export async function POST(request: Request) {
  try {
    const user = await requireWorkspaceSession(request);
    const input = await checkedWriteRequest(request);
    if (
      typeof input.aspsp_name !== "string" ||
      !input.aspsp_name.trim() ||
      typeof input.aspsp_country !== "string" ||
      !/^[A-Za-z]{2}$/.test(input.aspsp_country)
    )
      throw new HttpError(400, "Choose a bank and country first");

    const state = newAuthorizationState();
    const validUntil = new Date(Date.now() + 90 * 24 * 60 * 60 * 1000).toISOString();
    const authorization = await startAuthorization({
      aspspName: input.aspsp_name.trim(),
      aspspCountry: input.aspsp_country.toUpperCase(),
      redirectUrl: `${workspaceOrigin().origin}/api/workspace/bank-sync/callback`,
      validUntil,
      state,
    });

    await executeMainCommand(user.id, randomUUID(), {
      action: "bank_connection.create",
      aspsp_name: input.aspsp_name.trim(),
      aspsp_country: input.aspsp_country.toUpperCase(),
      state,
    });

    return NextResponse.json(
      { url: authorization.url },
      { headers: { "Cache-Control": "private, no-store" } }
    );
  } catch (error) {
    return jsonError(error);
  }
}
