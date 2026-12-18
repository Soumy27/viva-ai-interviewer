"use client";

import { useCallback, useEffect, useState } from "react";
import { api } from "@/lib/api";

export function useLoad<T>(path: string, pollMs?: number) {
  const [data, setData] = useState<T | null>(null);
  const [error, setError] = useState("");
  const reload = useCallback(async () => {
    try {
      setData(await api<T>(path, { recruiter: true }));
      setError("");
    } catch (e) {
      setError((e as Error).message);
    }
  }, [path]);
  useEffect(() => {
    let cancelled = false;
    const run = async () => {
      try {
        const d = await api<T>(path, { recruiter: true });
        if (!cancelled) {
          setData(d);
          setError("");
        }
      } catch (e) {
        if (!cancelled) setError((e as Error).message);
      }
    };
    run();
    const t = pollMs ? setInterval(run, pollMs) : undefined;
    return () => {
      cancelled = true;
      clearInterval(t);
    };
  }, [path, pollMs]);
  return { data, error, reload, setData };
}
