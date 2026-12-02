import "server-only";
import { getServiceSupabase } from "./supabase/service";

export type ResetResult =
  | { ok: true; orders: number; coupons: number; signups: number; account: boolean }
  | { ok: false; error: string };

const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

/** Busca la cuenta (login) por correo recorriendo las páginas de usuarios. */
async function findUserId(sb: NonNullable<ReturnType<typeof getServiceSupabase>>, email: string) {
  for (let page = 1; page <= 20; page++) {
    const { data, error } = await sb.auth.admin.listUsers({ page, perPage: 200 });
    if (error) throw new Error(error.message);
    const hit = data.users.find((u) => u.email?.toLowerCase() === email);
    if (hit) return hit.id;
    if (data.users.length < 200) return null;
  }
  return null;
}

/**
 * Borra todo lo de un correo para poder repetir pruebas desde cero: pedidos (antes se
 * cancelan para devolver stock y usos de cupón), datos de cliente, cupones personales,
 * solicitud de Instagram, mensajes de ese chat con el bot y la cuenta de login.
 * Nunca borra una cuenta de administrador. No toca Mercado Pago, Telegram ni correos ya enviados.
 */
export async function resetAccount(rawEmail: string): Promise<ResetResult> {
  const email = rawEmail.trim().toLowerCase();
  if (!EMAIL.test(email) || email.length > 160) return { ok: false, error: "Correo no válido." };
  const sb = getServiceSupabase();
  if (!sb) return { ok: false, error: "Falta configurar la clave de servicio en el servidor." };

  try {
    const userId = await findUserId(sb, email);
    if (userId) {
      const { data: adm } = await sb.from("admins").select("user_id").eq("user_id", userId).maybeSingle();
      if (adm) return { ok: false, error: "Ese correo es de una cuenta administradora: no se puede borrar." };
    }

    // Clientes con ese correo o ligados a la cuenta.
    const like = email.replace(/[%_\\]/g, "\\$&"); // ilike sin comodines: solo ese correo exacto
    const { data: customers, error: cErr } = await sb
      .from("customers")
      .select("id")
      .or(userId ? `email.ilike.${like},user_id.eq.${userId}` : `email.ilike.${like}`);
    if (cErr) throw new Error(cErr.message);
    const customerIds = (customers ?? []).map((c) => c.id as string);

    let orders = 0;
    if (customerIds.length) {
      // Cancelar primero: el trigger repone stock y el uso del cupón.
      const { error: e1 } = await sb.from("orders").update({ status: "cancelado" }).in("customer_id", customerIds).neq("status", "cancelado");
      if (e1) throw new Error(e1.message);
      const { data: del, error: e2 } = await sb.from("orders").delete().in("customer_id", customerIds).select("id");
      if (e2) throw new Error(e2.message);
      orders = del?.length ?? 0;
      const { error: e3 } = await sb.from("customers").delete().in("id", customerIds);
      if (e3) throw new Error(e3.message);
    }

    const { data: cup, error: e4 } = await sb.from("coupons").delete().eq("email", email).select("code");
    if (e4) throw new Error(e4.message);

    const { data: sig, error: e5 } = await sb.from("instagram_signups").delete().eq("email", email).select("sender_hash");
    if (e5) throw new Error(e5.message);
    const hashes = (sig ?? []).map((s) => s.sender_hash as string).filter(Boolean);
    if (hashes.length) await sb.from("assistant_messages").delete().in("sender_hash", hashes);

    let account = false;
    if (userId) {
      const { error: e6 } = await sb.auth.admin.deleteUser(userId);
      if (e6) throw new Error(e6.message);
      account = true;
    }

    return { ok: true, orders, coupons: cup?.length ?? 0, signups: sig?.length ?? 0, account };
  } catch (e) {
    console.error("[reset-account]", e instanceof Error ? e.message : e);
    return { ok: false, error: "No se pudo borrar todo. Revisa los registros del servidor." };
  }
}
