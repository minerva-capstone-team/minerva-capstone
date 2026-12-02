import "server-only";

const accessToken = process.env.INSTAGRAM_ACCESS_TOKEN ?? "";
const graph = process.env.INSTAGRAM_GRAPH_URL || "https://graph.instagram.com/v23.0";

/**
 * @usuario y nombre públicos de quien nos escribe por DM (API de perfil de usuario de Instagram).
 * Solo funciona porque la persona inició la conversación. Si Meta no lo entrega, devuelve null
 * y el registro sigue igual, solo con los datos que la persona escribe.
 */
export async function fetchIgProfile(igsid: string): Promise<{ username: string | null; name: string | null } | null> {
  if (!accessToken || !/^\d{5,30}$/.test(igsid)) return null;
  try {
    const res = await fetch(`${graph}/${igsid}?fields=username,name`, {
      headers: { Authorization: `Bearer ${accessToken}` },
      signal: AbortSignal.timeout(6_000),
    });
    if (!res.ok) {
      console.warn(`[ig-profile] Meta no entregó el perfil (${res.status})`);
      return null;
    }
    const body = (await res.json()) as { username?: string; name?: string };
    const username = typeof body.username === "string" ? body.username.replace(/[^a-zA-Z0-9._]/g, "").slice(0, 60) || null : null;
    const name = typeof body.name === "string" ? body.name.trim().slice(0, 120) || null : null;
    return { username, name };
  } catch (err) {
    console.warn("[ig-profile] error de red:", (err as Error).message);
    return null;
  }
}
