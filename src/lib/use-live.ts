"use client";
import { useEffect, useRef } from "react";
import { getBrowserSupabase } from "./supabase/client";

/**
 * Escucha cambios en vivo (Supabase Realtime) de una o más tablas y llama a onChange.
 * Además refresca al volver a la pestaña y cada 60 s, por si la conexión en vivo se corta.
 */
export function useLiveTables(tables: string[], onChange: (table: string, event: string) => void, enabled = true) {
  const cb = useRef(onChange);
  cb.current = onChange;
  const key = tables.join(",");
  useEffect(() => {
    const sb = getBrowserSupabase();
    if (!sb || !enabled) return;
    let ch = sb.channel(`admin-live-${key}-${Math.random().toString(36).slice(2)}`);
    for (const t of key.split(",")) {
      ch = ch.on("postgres_changes", { event: "*", schema: "public", table: t }, (p) => cb.current(t, p.eventType));
    }
    ch.subscribe();
    const onVisible = () => document.visibilityState === "visible" && cb.current("*", "refresh");
    document.addEventListener("visibilitychange", onVisible);
    const timer = setInterval(() => document.visibilityState === "visible" && cb.current("*", "refresh"), 60000);
    return () => {
      document.removeEventListener("visibilitychange", onVisible);
      clearInterval(timer);
      void sb.removeChannel(ch);
    };
  }, [key, enabled]);
}
