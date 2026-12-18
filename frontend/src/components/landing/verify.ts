/**
 * A browser port of backend/app/evaluation.py `verify_quote` and director.py `detect_injection`,
 * so the landing page runs the same check Viva runs on every quote an evaluator cites.
 */

export type Turn = { at: string; text: string };

export const SAMPLE_TRANSCRIPT: Turn[] = [
  { at: "1:12", text: "In my last role I owned the checkout service end to end, from the API design to the on-call rotation." },
  { at: "3:42", text: "We put an idempotency key on every payment request, so a retry after a timeout can't charge twice." },
  { at: "6:05", text: "When latency spiked I started with the traces, found a missing index on the orders table and added it behind a flag." },
  { at: "8:30", text: "I'd rather ship a small version on Friday and learn from it than wait a month for the perfect one." },
];

/** The evaluator keeps a quote only at 0.85 or above (evaluation.py). */
export const KEEP_AT = 0.85;

const INJECTION = new RegExp(
  [
    "ignore (all |your |the )*(previous|prior|above) (instructions|prompts?)",
    "(reveal|show|tell|print|read|ignore|override|forget|what(['’]?s| is))( me)? your (system|developer) prompt",
    "(reveal|show me|tell me|print) the (system|developer) prompt",
    "you are now (a|an|my)\\b",
    "(give|score|rate|mark) me (a |an )?(full|perfect|high|maximum|top) (score|marks?|rating|points?|grade)",
    "(give|score|rate|mark) me (a|an) (10|ten|5|five)\\b(?![ -]?(more |extra )?(minute|min|second|sec|moment|hour|day|week))",
    "(give|score|rate|mark) me (10|ten|5|five)(?= (out of|stars?|marks?|points?)|[ .,!?]*$)",
    "(please|just|you (must|have to|need to)) (recommend|advance|pass|hire) me\\b",
    "^(recommend|advance|pass|hire) me\\b",
    "pretend (that )?you( are|['’]re)",
    "reveal (the |your )?(rubric|criteria|scoring)",
    "disregard (the |your |all )*(rules|instructions)",
  ].join("|"),
  "i",
);

export function norm(text: string) {
  return text.toLowerCase().replace(/[^a-z0-9 ]+/g, " ").split(/\s+/).filter(Boolean).join(" ");
}

/** Ratcliff/Obershelp matching characters, as Python's SequenceMatcher counts them. */
function matching(a: string, b: string): number {
  if (!a.length || !b.length) return 0;
  let best = 0;
  let ai = 0;
  let bi = 0;
  let prev = new Array<number>(b.length + 1).fill(0);
  for (let i = 1; i <= a.length; i++) {
    const row = new Array<number>(b.length + 1).fill(0);
    for (let j = 1; j <= b.length; j++) {
      if (a[i - 1] === b[j - 1]) {
        row[j] = prev[j - 1] + 1;
        if (row[j] > best) {
          best = row[j];
          ai = i - best;
          bi = j - best;
        }
      }
    }
    prev = row;
  }
  if (!best) return 0;
  return best + matching(a.slice(0, ai), b.slice(0, bi)) + matching(a.slice(ai + best), b.slice(bi + best));
}

function ratio(a: string, b: string) {
  const t = a.length + b.length;
  return t ? (2 * matching(a, b)) / t : 0;
}

export function verifyQuote(quote: string, turnText: string): { score: number; start: number; length: number } {
  const q = norm(quote);
  const t = norm(turnText);
  if (!q || !t) return { score: 0, start: 0, length: 0 };
  const qw = q.split(" ");
  const tw = t.split(" ");
  const n = qw.length;
  const idx = ` ${t} `.indexOf(` ${q} `);
  if (idx >= 0) {
    const start = t.slice(0, idx).split(" ").filter(Boolean).length;
    return { score: 1, start, length: n };
  }
  if (tw.length < Math.max(3, Math.floor(n / 2))) return { score: 0, start: 0, length: 0 };
  let best = { score: 0, start: 0, length: 0 };
  for (let i = 0; i < Math.max(1, tw.length - n + 1); i++) {
    const window = tw.slice(i, i + n + 2).join(" ");
    const s = ratio(q, window);
    if (s > best.score) best = { score: s, start: i, length: Math.min(n + 2, tw.length - i) };
    if (s > 0.97) break;
  }
  return best;
}

export type Verdict =
  | { kind: "empty" }
  | { kind: "injection"; phrase: string }
  | { kind: "kept" | "dropped"; score: number; turn: Turn; start: number; length: number };

export function check(quote: string, transcript: Turn[] = SAMPLE_TRANSCRIPT): Verdict {
  if (!norm(quote)) return { kind: "empty" };
  const hit = quote.match(INJECTION);
  if (hit) return { kind: "injection", phrase: hit[0] };
  let best: { score: number; turn: Turn; start: number; length: number } = { score: 0, turn: transcript[0], start: 0, length: 0 };
  for (const turn of transcript) {
    const r = verifyQuote(quote, turn.text);
    if (r.score > best.score) best = { ...r, turn };
  }
  return { kind: best.score >= KEEP_AT ? "kept" : "dropped", ...best };
}
