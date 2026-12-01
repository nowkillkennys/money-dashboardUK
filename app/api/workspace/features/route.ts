import { NextResponse } from "next/server";
import { requireWorkspaceSession } from "@/lib/workspace/auth";
import { checkedWriteRequest, HttpError, jsonError } from "@/lib/workspace/http";
import { withUserDb } from "@/lib/workspace/db";
export async function GET(request: Request) {
  try {
    const user = await requireWorkspaceSession(request);
    const flags = await withUserDb(user.id, async (c) => {
      await c.query("INSERT INTO workspace_features(owner_id) VALUES($1) ON CONFLICT DO NOTHING", [
        user.id,
      ]);
      return (await c.query("SELECT manual,pdf,bank_sync,catalog_sync FROM workspace_features")).rows[0];
    });
    return NextResponse.json(flags, { headers: { "Cache-Control": "private, no-store" } });
  } catch (e) {
    return jsonError(e);
  }
}
export async function POST(request: Request) {
  try {
    const user = await requireWorkspaceSession(request);
    const data = await checkedWriteRequest(request);
    if (
      Object.keys(data).some((k) => !["manual", "pdf", "bank_sync", "catalog_sync"].includes(k)) ||
      typeof data.manual !== "boolean" ||
      typeof data.pdf !== "boolean" ||
      (data.bank_sync !== undefined && typeof data.bank_sync !== "boolean") ||
      (data.catalog_sync !== undefined && typeof data.catalog_sync !== "boolean")
    )
      throw new HttpError(400, "Manual and PDF switches required");
    await withUserDb(user.id, async (c) => {
      await c.query("INSERT INTO workspace_features(owner_id) VALUES($1) ON CONFLICT DO NOTHING", [
        user.id,
      ]);
      await c.query("UPDATE workspace_features SET manual=$2,pdf=$3 WHERE owner_id=$1", [
        user.id,
        data.manual,
        data.pdf,
      ]);
      if (data.bank_sync !== undefined)
        await c.query("UPDATE workspace_features SET bank_sync=$2 WHERE owner_id=$1", [
          user.id,
          data.bank_sync,
        ]);
      if (data.catalog_sync !== undefined)
        await c.query("UPDATE workspace_features SET catalog_sync=$2 WHERE owner_id=$1", [
          user.id,
          data.catalog_sync,
        ]);
    });
    return NextResponse.json({ ok: true });
  } catch (e) {
    return jsonError(e);
  }
}
