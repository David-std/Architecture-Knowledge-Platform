import { NextResponse } from "next/server";
import { akpOptional } from "../../../lib/api";

type OperatorMe = { actor: { email: string; roles: string[] } | null };

/** Who is signed in, for the account block of the navigation. */
export async function GET() {
  const me = await akpOptional<OperatorMe>("/v1/operator/me");
  return NextResponse.json(
    { email: me?.actor?.email ?? null, roles: me?.actor?.roles ?? [] },
    { headers: { "cache-control": "no-store" } },
  );
}
