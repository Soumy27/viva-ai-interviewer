"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { wsUrl } from "./api";

export type Phase = "idle" | "starting" | "connecting" | "live" | "reconnecting" | "ended" | "error";
export type Speaker = "listening" | "thinking" | "speaking";
export type Caption = { id: number; role: "interviewer" | "candidate"; text: string; interrupted?: boolean };
export type LiveState = {
  topic_index: number;
  topic_count: number;
  topic_name: string | null;
  time_left: number;
  duration: number;
  wrapping_up: boolean;
};

// 1011 (server error) is not here on purpose: a crash or a database blip during a reconnect
// should be retried like any other drop.
const REPLACED = 4409; // opened in another tab; reconnecting would throw that tab out again
const FATAL_CODES = new Set([4401, REPLACED, 4410]);
const MAX_RECONNECT_MS = 90_000;

export function useInterview(sessionId: string, token: string) {
  const [phase, setPhase] = useState<Phase>("idle");
  const [speaker, setSpeaker] = useState<Speaker>("listening");
  const [captions, setCaptions] = useState<Caption[]>([]);
  const [live, setLive] = useState<LiveState | null>(null);
  const [error, setError] = useState<string>("");
  const [muted, setMuted] = useState(false);
  const [lastLatency, setLastLatency] = useState<number | null>(null);
  const [reconnects, setReconnects] = useState(0);

  const ctxRef = useRef<AudioContext | null>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const micNodeRef = useRef<AudioWorkletNode | null>(null);
  const playerRef = useRef<AudioWorkletNode | null>(null);
  const wsRef = useRef<WebSocket | null>(null);
  const endedRef = useRef(false);
  const mutedRef = useRef(false);
  const retryRef = useRef<{ attempt: number; since: number; timer?: ReturnType<typeof setTimeout> }>({
    attempt: 0,
    since: 0,
  });
  const captionId = useRef(0);
  const botDraft = useRef<number | null>(null);
  const micLevelRef = useRef(0);
  const botLevelRef = useRef(0);
  const connectRef = useRef<() => void>(() => {});

  const pushCaption = useCallback((c: Omit<Caption, "id">) => {
    const id = ++captionId.current;
    setCaptions((prev) => [...prev.slice(-60), { ...c, id }]);
    return id;
  }, []);

  const handleMessage = useCallback(
    (raw: string) => {
      let msg: Record<string, unknown>;
      try {
        msg = JSON.parse(raw);
      } catch {
        return;
      }
      switch (msg.type) {
        case "clear":
          playerRef.current?.port.postMessage("clear");
          setSpeaker("listening");
          break;
        case "bot_text": {
          const word = String(msg.text || "");
          if (botDraft.current == null) {
            botDraft.current = pushCaption({ role: "interviewer", text: word });
          } else {
            const id = botDraft.current;
            setCaptions((prev) =>
              prev.map((c) => (c.id === id ? { ...c, text: joinWords(c.text, word) } : c)),
            );
          }
          break;
        }
        case "transcript": {
          const role = msg.role as Caption["role"];
          const text = String(msg.text || "");
          if (role === "interviewer") {
            const id = botDraft.current;
            botDraft.current = null;
            if (id != null) {
              setCaptions((prev) =>
                prev.map((c) => (c.id === id ? { ...c, text, interrupted: Boolean(msg.interrupted) } : c)),
              );
            } else {
              pushCaption({ role, text, interrupted: Boolean(msg.interrupted) });
            }
          } else {
            pushCaption({ role, text });
            setSpeaker("thinking");
          }
          break;
        }
        case "state":
          setLive(msg as unknown as LiveState);
          break;
        case "latency":
          setLastLatency(Number(msg.total));
          break;
        case "ended":
          endedRef.current = true;
          setPhase("ended");
          break;
        case "error":
          setError(String(msg.message || "Something went wrong."));
          setPhase("error");
          endedRef.current = true;
          break;
      }
    },
    [pushCaption],
  );

  /** Let go of the microphone (and the browser's recording light). Playback keeps going. */
  const stopMic = useCallback(() => {
    streamRef.current?.getTracks().forEach((t) => t.stop());
    streamRef.current = null;
    micNodeRef.current?.disconnect();
    micNodeRef.current = null;
    micLevelRef.current = 0;
  }, []);

  useEffect(() => {
    if (phase === "ended" || phase === "error") stopMic();
    if (phase === "error") {
      // Don't keep talking over the tab that took over. (After "ended" the goodbye finishes.)
      playerRef.current?.port.postMessage("clear");
      ctxRef.current?.suspend().catch(() => {});
      botLevelRef.current = 0;
    }
  }, [phase, stopMic]);

  const connect = useCallback(() => {
    if (endedRef.current) return;
    const ws = new WebSocket(wsUrl(`/ws/interview/${sessionId}?token=${encodeURIComponent(token)}`));
    ws.binaryType = "arraybuffer";
    wsRef.current = ws;
    let ping: ReturnType<typeof setInterval> | undefined;

    ws.onopen = () => {
      setPhase("live");
      setError("");
      ping = setInterval(() => ws.readyState === 1 && ws.send('{"type":"ping"}'), 10_000);
    };
    ws.onmessage = (e) => {
      // Only a server that talks counts as recovered: one that accepts and then fails must
      // still back off and, in the end, give up.
      retryRef.current.attempt = 0;
      retryRef.current.since = 0;
      if (typeof e.data === "string") handleMessage(e.data);
      else playerRef.current?.port.postMessage(e.data, [e.data]);
    };
    ws.onclose = (e) => {
      clearInterval(ping);
      if (wsRef.current !== ws) return;
      playerRef.current?.port.postMessage("clear");
      botDraft.current = null;
      if (endedRef.current) return;
      if (FATAL_CODES.has(e.code)) {
        endedRef.current = true;
        if (e.code === 4410) setPhase("ended");
        else {
          setError(
            e.code === REPLACED
              ? "This interview is open in another tab or window. Continue there, or reload this page to continue here."
              : "This interview session is not valid. Open the link the recruiter sent you again.",
          );
          setPhase("error");
        }
        return;
      }
      // Dropped network, refresh on the server side, or a redeploy: keep trying.
      const r = retryRef.current;
      if (!r.since) r.since = Date.now();
      if (Date.now() - r.since > MAX_RECONNECT_MS) {
        setError("We lost the connection to the interviewer. Your progress is saved; reload to continue.");
        setPhase("error");
        return;
      }
      setPhase("reconnecting");
      setReconnects((n) => n + 1);
      const delay = Math.min(8000, 500 * 2 ** r.attempt) + Math.random() * 300;
      r.attempt += 1;
      r.timer = setTimeout(() => connectRef.current(), delay);
    };
  }, [sessionId, token, handleMessage]);

  useEffect(() => {
    connectRef.current = connect;
  }, [connect]);

  const start = useCallback(async () => {
    setPhase("starting");
    setError("");
    // A second try after an error starts clean.
    endedRef.current = false;
    retryRef.current.attempt = 0;
    retryRef.current.since = 0;
    stopMic();
    ctxRef.current?.close().catch(() => {});
    ctxRef.current = null;
    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true, channelCount: 1 },
      });
      streamRef.current = stream;
      const ctx = new AudioContext({ latencyHint: "interactive" });
      ctxRef.current = ctx;
      await ctx.audioWorklet.addModule("/worklets/mic-processor.js");
      await ctx.audioWorklet.addModule("/worklets/player-processor.js");

      const src = ctx.createMediaStreamSource(stream);
      const mic = new AudioWorkletNode(ctx, "mic-processor");
      mic.port.onmessage = (e) => {
        micLevelRef.current = e.data.level;
        const ws = wsRef.current;
        if (ws && ws.readyState === 1 && !mutedRef.current) ws.send(e.data.pcm);
      };
      src.connect(mic);
      micNodeRef.current = mic;

      const player = new AudioWorkletNode(ctx, "player-processor", { outputChannelCount: [1] });
      player.port.onmessage = (e) => {
        if (typeof e.data.playing === "boolean") setSpeaker(e.data.playing ? "speaking" : "listening");
        if (typeof e.data.level === "number") botLevelRef.current = e.data.level;
      };
      player.connect(ctx.destination);
      playerRef.current = player;
      if (ctx.state === "suspended") await ctx.resume();

      setPhase("connecting");
      connect();
    } catch (err) {
      const name = (err as DOMException)?.name;
      setError(
        name === "NotAllowedError"
          ? "Microphone access was blocked. Allow it in your browser's address bar, then try again."
          : name === "NotFoundError"
            ? "No microphone was found. Connect one and try again."
            : "Could not start audio in this browser. Try the latest Chrome, Edge or Safari.",
      );
      setPhase("error");
    }
  }, [connect, stopMic]);

  const toggleMute = useCallback(() => {
    mutedRef.current = !mutedRef.current;
    setMuted(mutedRef.current);
  }, []);

  const leave = useCallback(() => {
    endedRef.current = true;
    const ws = wsRef.current;
    // Tell the server this was on purpose, so it closes the session instead of waiting for a reconnect.
    if (ws?.readyState === 1) ws.send('{"type":"leave"}');
    ws?.close(1000, "candidate left");
    clearTimeout(retryRef.current.timer);
    playerRef.current?.port.postMessage("clear");
    setPhase("ended");
  }, []);

  useEffect(() => {
    // React dev mode mounts, unmounts and remounts once: undo the unmount's "ended" flag,
    // or connect() would bail out and the room would sit on "Connecting…" forever.
    endedRef.current = false;
    const retry = retryRef.current;
    return () => {
      endedRef.current = true;
      clearTimeout(retry.timer);
      wsRef.current?.close(1000);
      streamRef.current?.getTracks().forEach((t) => t.stop());
      ctxRef.current?.close().catch(() => {});
    };
  }, []);

  return {
    phase,
    speaker,
    captions,
    live,
    error,
    muted,
    lastLatency,
    reconnects,
    micLevelRef,
    botLevelRef,
    start,
    toggleMute,
    leave,
  };
}

function joinWords(a: string, b: string) {
  if (!a) return b;
  if (/^[.,!?;:]/.test(b) || /\s$/.test(a) || /^\s/.test(b)) return a + b;
  return `${a} ${b}`;
}
