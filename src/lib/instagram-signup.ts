import "server-only";
import { randomInt } from "node:crypto";
import { anonymize } from "./assistant-log";
import { canEmailCustomers, sendWelcomeEmail } from "./email";
import { getServiceSupabase, isServiceConfigured } from "./supabase/service";
import { notifyAdmins, signupCard } from "./telegram";
import { site } from "./site";
import { fetchIgProfile } from "./ig-profile";
import { REGIONS } from "./regions";

/**
 * Cuenta + cupón desde un DM de Instagram:
 *  1. La persona escribe su correo → el bot le pide nombre, celular y forma de entrega
 *     (dirección, comuna y región, o retiro), le muestra un resumen y pide confirmación.
 *     También guarda su @usuario de Instagram si Meta lo entrega.
 *  2. Responde "sí" → queda por aprobar; al aprobar se crea la cuenta con contraseña temporal (o se usa la que ya tenía),
 *     un cupón personal del 10 % por 30 días (del producto que consultó, si hubo uno)
 *     y se le envía TODO por correo. La contraseña nunca va por el DM.
 * Una vez por cuenta de Instagram y una vez por correo.
 */

export const SIGNUP_PERCENT = 10;
const COUPON_DAYS = 30;
const PENDING_HOURS = 24;
/** Ventana para recordar qué producto consultó la persona. */
const INTEREST_DAYS = 7;

const EMAIL_RE = /[a-z0-9._%+-]+@[a-z0-9.-]+\.[a-z]{2,}/i;
const YES_RE = /^\s*(s[ií]+|si po|sip|dale|ya|ok(ey)?|acepto|bueno|claro|de una)\b/i;
const NO_RE = /^\s*(no|nop|mejor no)\b/i;
// Sin 0/O ni 1/I/L para que se lea bien.
const ALPHABET = "ABCDEFGHJKMNPQRSTUVWXYZ23456789";
const LOWER = "abcdefghjkmnpqrstuvwxyz";

const pick = (chars: string, n: number) => Array.from({ length: n }, () => chars[randomInt(chars.length)]).join("");

/** Contraseña temporal legible: Minerva-ab3K-9pQx */
const tempPassword = () => `Minerva-${pick(LOWER + "23456789", 4)}${pick(ALPHABET, 1)}-${pick(ALPHABET + LOWER, 4)}`;

function couponCode(slug: string | null) {
  const prefix = slug ? slug.split("-")[0].toUpperCase().replace(/[^A-Z0-9]/g, "").slice(0, 8) : "";
  return `${prefix || "IG"}-${pick(ALPHABET, 5)}`;
}

export const canRunSignup = () => isServiceConfigured && canEmailCustomers;

/** Producto que la persona consultó hace poco (según los enlaces que le dio el asistente). */
async function recentInterest(senderHash: string) {
  const sb = getServiceSupabase()!;
  const { data } = await sb
    .from("assistant_messages")
    .select("products")
    .eq("sender_hash", senderHash)
    .gte("created_at", new Date(Date.now() - INTEREST_DAYS * 86_400_000).toISOString())
    .order("created_at", { ascending: false })
    .limit(20);
  const slug = (data ?? []).flatMap((r) => (r.products as string[] | null) ?? [])[0];
  if (!slug) return null;
  const { data: p } = await sb.from("products").select("id, name, slug").eq("slug", slug).eq("active", true).maybeSingle();
  return (p as { id: string; name: string; slug: string } | null) ?? null;
}

async function productById(id: string | null) {
  if (!id) return null;
  const { data } = await getServiceSupabase()!.from("products").select("id, name, slug").eq("id", id).maybeSingle();
  return (data as { id: string; name: string; slug: string } | null) ?? null;
}

/* ------------------------- Conversación por pasos ------------------------- */

type Step = "nombre" | "telefono" | "entrega" | "direccion" | "comuna" | "region" | "confirmar";

const CANCEL_RE = /^\s*(cancelar|cancela|salir|no quiero)\b/i;
const PICKUP_RE = /\b(retiro|retirar|tienda|paso a buscar|buscar)\b/i;
const SHIP_RE = /\b(env[ií]o|enviar|domicilio|despacho|a mi casa|delivery)\b/i;

const fold = (s: string) => s.normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase().trim();

function matchRegion(text: string): string | null {
  const t = fold(text);
  if (!t) return null;
  const n = Number(t);
  if (Number.isInteger(n) && n >= 1 && n <= REGIONS.length) return REGIONS[n - 1];
  if (/\b(rm|santiago|metropolitana)\b/.test(t)) return "Metropolitana de Santiago";
  if (/higgins|libertador/.test(t)) return "Libertador General Bernardo O'Higgins";
  if (/aysen|aisen/.test(t)) return "Aysén del General Carlos Ibáñez del Campo";
  if (/magallanes/.test(t)) return "Magallanes y de la Antártica Chilena";
  if (/arica/.test(t)) return "Arica y Parinacota";
  return REGIONS.find((r) => fold(r) === t || fold(r).startsWith(t) || t.startsWith(fold(r))) ?? null;
}

function cleanPhone(text: string): string | null {
  const digits = text.replace(/\D/g, "");
  const local = digits.startsWith("56") ? digits.slice(2) : digits;
  if (local.length === 9 && local.startsWith("9")) return `+56 ${local[0]} ${local.slice(1, 5)} ${local.slice(5)}`;
  if (local.length === 8) return `+56 9 ${local.slice(0, 4)} ${local.slice(4)}`;
  return null;
}

const titleCase = (s: string) => s.toLowerCase().replace(/(^|[\s-])\p{L}/gu, (m) => m.toUpperCase());

function splitName(text: string) {
  const parts = titleCase(text.replace(/[^\p{L}\s'-]/gu, " ").replace(/\s+/g, " ").trim()).split(" ").filter(Boolean);
  if (parts.length < 2 || parts.length > 6) return null;
  const cut = parts.length >= 4 ? 2 : 1;
  return { first: parts.slice(0, cut).join(" ").slice(0, 80), last: parts.slice(cut).join(" ").slice(0, 80) };
}

const REGION_LIST = REGIONS.map(
  (r, i) =>
    `${i + 1}. ${r.replace(" del General Carlos Ibáñez del Campo", "").replace(" y de la Antártica Chilena", "").replace("Libertador General Bernardo ", "").replace(" de Santiago", "")}`,
).join("\n");

function askName(igName: string | null) {
  return igName && splitName(igName)
    ? `Para dejar tu cuenta lista necesito unos datos 📝 ¿Tu nombre es ${igName}? Responde SÍ o escríbeme tu nombre y apellido. (Puedes escribir CANCELAR cuando quieras.)`
    : "Para dejar tu cuenta lista necesito unos datos 📝 ¿Cuál es tu nombre y apellido? (Puedes escribir CANCELAR cuando quieras.)";
}

type Row = {
  id: string;
  email: string;
  product_id: string | null;
  step: Step | null;
  ig_username: string | null;
  ig_name: string | null;
  first_name: string | null;
  last_name: string | null;
  phone: string | null;
  delivery: "envio" | "retiro" | null;
  address: string | null;
  comuna: string | null;
  region: string | null;
};

const deliveryText = (r: Row) => (r.delivery === "retiro" ? "Retiro en tienda" : r.address ? `${r.address}, ${r.comuna}, ${r.region}` : null);

function summary(r: Row) {
  return `Revisa tus datos ✅\n👤 ${r.first_name} ${r.last_name}\n📧 ${r.email}\n📱 ${r.phone ?? "—"}\n📦 ${deliveryText(r) ?? "—"}${
    r.ig_username ? `\n📷 @${r.ig_username}` : ""
  }\n\nSi está todo bien responde SÍ para enviar tu solicitud. Si algo está mal escribe CORREGIR.`;
}

async function save(id: string, patch: Partial<Row>) {
  // created_at se renueva en cada paso: la conversación expira tras 24 h sin respuesta.
  const { error } = await getServiceSupabase()!.from("instagram_signups").update({ ...patch, created_at: new Date().toISOString() }).eq("id", id);
  if (error) console.error("[ig-signup] no se pudo guardar el paso (¿falta la migración 0024?):", error.message);
  return !error;
}

/** Avanza la conversación de registro con la respuesta de la persona. */
async function nextStep(row: Row, text: string): Promise<string | null> {
  const step: Step = row.step ?? "confirmar";
  const t = text.trim().slice(0, 300);
  const oops = "Uy, no pude guardar eso 🙈 Inténtalo de nuevo en un rato.";

  switch (step) {
    case "nombre": {
      const name = YES_RE.test(t) && row.ig_name ? splitName(row.ig_name) : splitName(t);
      if (!name) return "Escríbeme tu nombre y apellido, por ejemplo: Ana Pérez 🙂";
      return (await save(row.id, { first_name: name.first, last_name: name.last, step: "telefono" }))
        ? `Gracias, ${name.first} 💛 ¿Cuál es tu número de celular? (ej: 9 1234 5678)`
        : oops;
    }
    case "telefono": {
      const phone = cleanPhone(t);
      if (!phone) return "No reconocí el número 🤔 Escríbelo así: 9 1234 5678";
      return (await save(row.id, { phone, step: "entrega" }))
        ? "¿Cómo prefieres recibir tus pedidos? Responde ENVÍO (a domicilio) o RETIRO (en nuestra tienda, sin costo)."
        : oops;
    }
    case "entrega": {
      if (PICKUP_RE.test(t) && !SHIP_RE.test(t)) {
        const patch: Partial<Row> = { delivery: "retiro", address: null, comuna: null, region: null, step: "confirmar" };
        return (await save(row.id, patch)) ? summary({ ...row, ...patch }) : oops;
      }
      if (SHIP_RE.test(t)) return (await save(row.id, { delivery: "envio", step: "direccion" })) ? "¿Cuál es tu dirección? Calle, número y depto si tienes 🏠" : oops;
      return "Responde ENVÍO o RETIRO 🙂";
    }
    case "direccion": {
      if (t.length < 5 || !/\d/.test(t)) return "Escríbeme la calle con su número, por ejemplo: Los Aromos 1234, depto 5";
      return (await save(row.id, { address: titleCase(t).slice(0, 200), step: "comuna" })) ? "¿En qué comuna? 📍" : oops;
    }
    case "comuna": {
      if (t.length < 3 || t.length > 60 || /\d/.test(t)) return "Escríbeme solo el nombre de tu comuna, por ejemplo: Padre Hurtado";
      return (await save(row.id, { comuna: titleCase(t), step: "region" })) ? `¿En qué región? Responde con el número:\n${REGION_LIST}` : oops;
    }
    case "region": {
      const region = matchRegion(t);
      if (!region) return `No encontré esa región 🤔 Responde con el número:\n${REGION_LIST}`;
      return (await save(row.id, { region, step: "confirmar" })) ? summary({ ...row, region }) : oops;
    }
    case "confirmar": {
      if (/^\s*corregir\b/i.test(t)) return (await save(row.id, { step: "nombre" })) ? askName(row.ig_name) : oops;
      if (!YES_RE.test(t) || t.length > 40) return row.first_name ? "Responde SÍ para enviar tu solicitud, CORREGIR para cambiar tus datos o CANCELAR." : null;
      const { error } = await getServiceSupabase()!
        .from("instagram_signups")
        .update({ status: "por_aprobar", step: null, requested_at: new Date().toISOString() })
        .eq("id", row.id);
      if (error) {
        console.error("[ig-signup] no se pudo dejar por aprobar:", error.message);
        return "Uy, no pudimos registrar tu solicitud ahora 🙈 Inténtalo de nuevo en un rato o escríbenos por WhatsApp.";
      }
      console.info("[ig-signup] solicitud por aprobar");
      // Aviso al equipo por Telegram, con botones para aceptar o rechazar sin abrir el panel.
      const wanted = await productById(row.product_id);
      const card = signupCard({
        id: row.id,
        email: row.email,
        product: wanted?.name ?? null,
        name: row.first_name ? `${row.first_name} ${row.last_name}` : null,
        username: row.ig_username,
        phone: row.phone,
        delivery: deliveryText(row),
      });
      await notifyAdmins(card.html, card.buttons);
      return "¡Gracias! 🎉 Recibimos tu solicitud. Nuestro equipo la revisa y, cuando la aprobemos, te llega un correo con tu acceso y tu cupón de bienvenida.";
    }
  }
}

/**
 * Devuelve la respuesta para el DM si el mensaje es parte del registro, o null para que
 * responda el asistente normal.
 */
export async function handleSignupMessage(sender: string, text: string): Promise<string | null> {
  if (!canRunSignup()) {
    if (EMAIL_RE.test(text)) console.warn("[ig-signup] desactivado: falta SUPABASE_SERVICE_ROLE_KEY o RESEND_FROM con dominio verificado");
    return null;
  }
  const sb = getServiceSupabase()!;
  const senderHash = anonymize(sender);
  const email = text.match(EMAIL_RE)?.[0]?.toLowerCase().slice(0, 160);

  const { data: row } = await sb.from("instagram_signups").select("*").eq("sender_hash", senderHash).maybeSingle();

  if (row?.status === "por_aprobar") {
    return "Tu solicitud ya está en revisión 💛 Apenas la aprobemos te llega un correo con tu acceso y tu cupón.";
  }
  if (row?.status === "rechazada") return null;

  if (row?.status === "creada") {
    // Ya tiene su cupón: solo respondemos si vuelve a mandar un correo.
    return email ? `Ya te enviamos tu cupón al correo ${row.email} 💛 Si no lo encuentras, revisa spam o promociones.` : null;
  }

  const active = row?.status === "pendiente" && Date.now() - new Date(row.created_at).getTime() <= PENDING_HOURS * 3_600_000;

  // Un correo inicia (o reinicia) el registro.
  if (email) {
    const { data: used } = await sb.from("instagram_signups").select("id").eq("email", email).eq("status", "creada").maybeSingle();
    if (used) return "Ese correo ya recibió su cupón de bienvenida 💛 Si no lo encuentras, revisa spam o promociones.";
    const [product, profile] = await Promise.all([recentInterest(senderHash), fetchIgProfile(sender)]);
    const { error } = await sb.from("instagram_signups").upsert(
      {
        sender_hash: senderHash,
        email,
        product_id: product?.id ?? null,
        status: "pendiente",
        step: "nombre",
        ig_username: profile?.username ?? null,
        ig_name: profile?.name ?? null,
        first_name: null,
        last_name: null,
        phone: null,
        delivery: null,
        address: null,
        comuna: null,
        region: null,
        created_at: new Date().toISOString(),
      },
      { onConflict: "sender_hash" },
    );
    if (error) {
      console.error("[ig-signup] no se pudo guardar el correo (¿falta la migración 0024?):", error.message);
      return null;
    }
    const gift = product ? `un ${SIGNUP_PERCENT}% de descuento en ${product.name}` : `un ${SIGNUP_PERCENT}% de descuento en tu primera compra`;
    return `¡Gracias! Te ayudo a crear tu cuenta en ${site.name} con ${email}. Si la aprobamos, te llegará al correo tu acceso y ${gift} (válido ${COUPON_DAYS} días).\n\n${askName(profile?.name ?? null)}`;
  }

  if (!active || !row) return null;
  if (CANCEL_RE.test(text) || (NO_RE.test(text) && (row.step ?? "confirmar") === "confirmar")) {
    await sb.from("instagram_signups").delete().eq("id", row.id);
    return "¡Listo, no creamos nada! Si cambias de opinión, mándanos tu correo cuando quieras.";
  }
  return nextStep(row as Row, text);
}

export type ApproveResult = { ok: true; couponCode: string; newAccount: boolean } | { ok: false; error: string };

/** Acepta una solicitud: crea (o reutiliza) la cuenta, el cupón personal y envía el correo. */
export async function approveSignup(signupId: string): Promise<ApproveResult> {
  if (!canRunSignup()) return { ok: false, error: "Falta SUPABASE_SERVICE_ROLE_KEY o un remitente de Resend con dominio verificado." };
  const sb = getServiceSupabase()!;
  const { data: row } = await sb.from("instagram_signups").select("id,email,product_id,status,ig_username,first_name,last_name,phone,delivery,address,comuna,region").eq("id", signupId).maybeSingle();
  if (!row) return { ok: false, error: "No encontramos esa solicitud." };
  if (row.status === "creada") return { ok: false, error: "Esta solicitud ya fue aprobada." };
  if (row.status !== "por_aprobar") return { ok: false, error: "Esta solicitud no está esperando aprobación." };
  const { data: dup } = await sb.from("instagram_signups").select("id").eq("email", row.email).eq("status", "creada").maybeSingle();
  if (dup) return { ok: false, error: "Ese correo ya recibió su cuenta y cupón antes." };

  const product = await productById(row.product_id);
  const email = row.email as string;
  const expiresAt = new Date(Date.now() + COUPON_DAYS * 86_400_000);

  // 1) Cupón personal (código único: reintenta si choca).
  let code = "";
  for (let i = 0; i < 4 && !code; i++) {
    const candidate = couponCode(product?.slug ?? null);
    const { error } = await sb.from("coupons").insert({
      code: candidate,
      kind: "percent",
      value: SIGNUP_PERCENT,
      max_uses: 1,
      expires_at: expiresAt.toISOString(),
      email,
      product_id: product?.id ?? null,
      source: "instagram",
    });
    if (!error) code = candidate;
    else if (!/duplicate|unique/i.test(error.message)) {
      console.error("[ig-signup] cupón:", error.message);
      return { ok: false, error: "No se pudo crear el cupón." };
    }
  }
  if (!code) return { ok: false, error: "No se pudo generar un código de cupón. Inténtalo de nuevo." };

  // 2) Cuenta. Si el correo ya existe no tocamos su contraseña.
  const password = tempPassword();
  let newUserId: string | null = null;
  const fullName = row.first_name ? `${row.first_name} ${row.last_name ?? ""}`.trim() : null;
  const { data: created, error: userErr } = await sb.auth.admin.createUser({
    email,
    password,
    email_confirm: true,
    user_metadata: { must_change_password: true, source: "instagram", full_name: fullName, instagram: row.ig_username ?? null },
  });
  if (userErr && !/already|exists|registered/i.test(userErr.message)) {
    console.error("[ig-signup] cuenta:", userErr.message);
    await sb.from("coupons").delete().eq("code", code);
    return { ok: false, error: "No se pudo crear la cuenta." };
  }
  if (created?.user) newUserId = created.user.id;

  // 3) Correo con el acceso y el cupón. Si falla se deshace todo y la solicitud sigue por aprobar.
  const { error: mailErr } = await sendWelcomeEmail(email, {
    password: newUserId ? password : null,
    couponCode: code,
    percent: SIGNUP_PERCENT,
    productName: product?.name ?? null,
    productSlug: product?.slug ?? null,
    expiresAt,
  });
  if (mailErr) {
    console.error("[ig-signup] correo:", mailErr);
    await sb.from("coupons").delete().eq("code", code);
    if (newUserId) await sb.auth.admin.deleteUser(newUserId);
    return { ok: false, error: "No se pudo enviar el correo (revisa que esté bien escrito y que Resend esté configurado)." };
  }

  // 4) Datos que dio por DM → "Mi cuenta" y el checkout quedan rellenados (solo en cuentas nuevas).
  if (newUserId && row.first_name) {
    const { error: profErr } = await sb.from("profiles").upsert({
      user_id: newUserId,
      first_name: row.first_name,
      last_name: row.last_name,
      phone: row.phone,
      address: row.delivery === "envio" ? row.address : null,
      comuna: row.delivery === "envio" ? row.comuna : null,
      region: row.delivery === "envio" ? row.region : null,
      delivery: row.delivery,
      updated_at: new Date().toISOString(),
    });
    if (profErr) console.error("[ig-signup] no se pudo guardar el perfil:", profErr.message);
  }

  await sb
    .from("instagram_signups")
    .update({ status: "creada", coupon_code: code, new_account: Boolean(newUserId), confirmed_at: new Date().toISOString(), decided_at: new Date().toISOString() })
    .eq("id", signupId);
  console.info(`[ig-signup] aprobada: cuenta ${newUserId ? "nueva" : "existente"} + cupón ${code}`);
  return { ok: true, couponCode: code, newAccount: Boolean(newUserId) };
}

/** Rechaza una solicitud: no se crea nada ni se envía correo. */
export async function rejectSignup(signupId: string): Promise<{ ok: boolean; error?: string }> {
  if (!isServiceConfigured) return { ok: false, error: "Falta SUPABASE_SERVICE_ROLE_KEY." };
  const { data, error } = await getServiceSupabase()!
    .from("instagram_signups")
    .update({ status: "rechazada", decided_at: new Date().toISOString() })
    .eq("id", signupId)
    .eq("status", "por_aprobar")
    .select("id");
  if (error) return { ok: false, error: "No se pudo rechazar." };
  return data?.length ? { ok: true } : { ok: false, error: "Esta solicitud ya no está esperando aprobación." };
}
