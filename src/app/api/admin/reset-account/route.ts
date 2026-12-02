import { NextResponse, type NextRequest } from "next/server";
import { getServerSupabase } from "@/lib/supabase/server";
import { resetAccount } from "@/lib/reset-account";

/** Borra todos los datos de un correo (cuenta de prueba). Solo administradores. */
export async function POST(req: NextRequest) {
  const token = req.headers.get("authorization")?.replace(/^Bearer\s+/i, "");
  if (!token) return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  const { email } = (await req.json().catch(() => ({}))) as { email?: string };
  if (typeof email !== "string" || !email.trim()) return NextResponse.json({ error: "bad request" }, { status: 400 });

  const sb = getServerSupabase(token);
  if (!sb) return NextResponse.json({ error: "not configured" }, { status: 503 });
  const { data: isAdmin, error } = await sb.rpc("is_admin");
  if (error || !isAdmin) return NextResponse.json({ error: "forbidden" }, { status: 403 });

  const result = await resetAccount(email);
  return NextResponse.json(result, { status: result.ok ? 200 : 409 });
}
