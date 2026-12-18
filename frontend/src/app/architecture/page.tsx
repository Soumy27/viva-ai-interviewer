import type { Metadata } from "next";
import { AppShell } from "@/components/AppShell";
import { Arrow, Diagram, Node, Zone } from "@/components/arch/Diagram";

export const metadata: Metadata = {
  title: "Architecture",
  description: "How Viva runs real-time AI voice interviews and produces evaluations hiring managers can trust.",
};

const SECTIONS = [
  ["overview", "The system"],
  ["turn", "One turn of conversation"],
  ["director", "Staying on plan and on time"],
  ["resilience", "Refreshes, drops and redeploys"],
  ["evaluation", "Evaluations you can check"],
  ["ops", "Watching quality and speed"],
  ["scale", "Getting to 10,000 at once"],
  ["choices", "Choices and trade-offs"],
] as const;

export default function ArchitecturePage() {
  return (
    <AppShell requireKey={false}>
      <article className="max-w-[1000px]">
        <header>
          <h1 className="text-[32px] font-semibold leading-[1.1] tracking-[-0.02em] sm:text-[40px]">How Viva works</h1>
          <p className="mt-4 max-w-[68ch] text-[16px] leading-[1.6] text-muted">
            Viva runs structured first-round interviews by voice. A candidate opens a link, consents, and talks to an AI
            interviewer that follows a fixed question plan, decides when to dig deeper, and keeps to time. When the
            interview ends, every score it gives has to point at words the candidate actually said, or it isn&apos;t a score.
          </p>
          <nav aria-label="On this page" className="mt-8 flex flex-wrap gap-x-5 gap-y-2 text-[14px]">
            {SECTIONS.map(([id, label]) => (
              <a key={id} href={`#${id}`} className="link">
                {label}
              </a>
            ))}
          </nav>
        </header>

        <Section id="overview" title="The system">
          <p>
            Three pieces. A <b>Next.js</b> app on Vercel serves the candidate page, the recruiter console and this page. A{" "}
            <b>FastAPI</b> service on Render holds one WebSocket per live interview and runs a <b>Pipecat</b> voice
            pipeline inside it: Gnani&apos;s streaming speech-to-text and text-to-speech, with an open model on Groq choosing
            the interviewer&apos;s words and Gemini ready behind it. <b>Postgres</b> on Neon keeps every turn and the interview&apos;s state, which is what makes resuming and
            auditing possible.
          </p>
          <Diagram w={1000} h={450} label="System overview: browser, Next.js on Vercel, FastAPI with Pipecat on Render, Gnani STT and TTS, Groq with Gemini behind it, Postgres on Neon">
            <Zone x={10} y={14} w={270} h={420} label="Browsers" />
            <Node x={30} y={50} w={230} h={72} title="Candidate page" sub={"mic → 16 kHz PCM\nspeaker ← 24 kHz PCM"} tone="accent" />
            <Node x={30} y={262} w={230} h={72} title="Recruiter console" sub={"reviews · decisions\noperations"} />
            <Node x={310} y={150} w={180} h={60} title="Next.js on Vercel" sub="pages and assets" />
            <Arrow d="M310,172 C285,160 275,130 262,118" dashed />
            <Arrow d="M310,192 C285,210 275,250 262,262" dashed />
            <Zone x={520} y={14} w={240} h={420} label="FastAPI on Render" />
            <Node x={540} y={46} w={200} title="WebSocket" sub="/ws/interview/{id}" tone="accent" />
            <Node x={540} y={122} w={200} title="Pipecat pipeline" sub="VAD · turns · barge-in" tone="ink" />
            <Node x={540} y={198} w={200} title="Interview director" sub="plan · clock · follow-ups" />
            <Node x={540} y={274} w={200} title="REST API" sub="recruiter + candidate" />
            <Node x={540} y={350} w={200} title="Evaluator" sub="scores, then checks quotes" />
            <Arrow d="M262,84 L538,74" both accent label="audio + events" lx={400} ly={68} />
            <Arrow d="M262,298 L538,302" both label="HTTPS + team key" lx={400} ly={292} />
            <Arrow d="M640,102 L640,120" both />
            <Arrow d="M640,178 L640,196" both />
            <Node x={800} y={46} w={180} title="Gnani Prisma" sub="streaming STT" />
            <Node x={800} y={122} w={180} title="Groq → Gemini" sub="live turns + tools" />
            <Node x={800} y={198} w={180} title="Gnani Timbre" sub="streaming TTS" />
            <Node x={800} y={274} w={180} title="Postgres (Neon)" sub="turns · state · metrics" />
            <Node x={800} y={350} w={180} title="Gemini" sub="evaluation, 2 samples" />
            <Arrow d="M742,140 L798,80" both />
            <Arrow d="M742,150 L798,150" both />
            <Arrow d="M742,160 L798,222" />
            <Arrow d="M742,232 L798,292" label="every turn" lx={742} ly={276} />
            <Arrow d="M742,302 L798,302" both />
            <Arrow d="M742,378 L798,378" both />
          </Diagram>
          <Table
            rows={[
              ["Frontend", "Next.js 16, React 19, TypeScript, Tailwind 4; AudioWorklets for capture and playback"],
              ["Backend", "Python 3.13, FastAPI, SQLAlchemy (async)"],
              ["Agent framework", "Pipecat 1.19: pipeline, Silero VAD, interruptions, function calling, model failover, latency observers; our own turn-ending rule"],
              ["Speech", "Gnani Prisma v2.5 (streaming STT, en-IN) and Timbre v2.5 (streaming TTS) via the pipecat-gnani integration"],
              ["LLM", "Live turns: Groq (gpt-oss-120b, ~0.5 s) first, then Gemini 2.5 Flash and two Flash-Lite models. Groq fails fast (429 at once) where a busy Gemini can hang ~10 s. Evaluation: Gemini 3.8 Flash with backups, Groq last"],
              ["Database", "PostgreSQL on Neon (SQLite locally)"],
            ]}
          />
        </Section>

        <Section id="turn" title="One turn of conversation">
          <p>
            Audio streams both ways the whole time. The browser sends 32 ms chunks of 16 kHz PCM. The candidate&apos;s turn
            ends 0.8 s after their last word, which is when Gnani&apos;s final transcript arrives, or after 2.2 s if the words
            stop mid-sentence (“…in Postgres and”). The director then rewrites the system prompt and the model replies.
            Its words stream into Gnani TTS sentence by sentence, so speech starts before the reply is finished. When the
            topic changes, the server speaks the planned question itself: one model call fewer, and every candidate hears
            the same wording.
          </p>
          <Diagram w={1000} h={300} label="One conversational turn and the barge-in path">
            <Node x={10} y={40} w={130} title="Microphone" sub="AudioWorklet" />
            <Node x={180} y={40} w={170} title="Gnani STT" sub="streaming, en-IN" />
            <Node x={390} y={40} w={170} title="Turn ending" sub="pause + last words" />
            <Node x={600} y={40} w={170} title="Director" sub="state → system prompt" />
            <Node x={810} y={40} w={180} title="Groq → Gemini" sub="reply or tool call" tone="ink" />
            <Arrow d="M142,68 L178,68" />
            <Arrow d="M352,68 L388,68" />
            <Arrow d="M562,68 L598,68" />
            <Arrow d="M772,68 L808,68" />
            <Node x={810} y={200} w={180} title="Gnani TTS" sub="streams per sentence" />
            <Node x={600} y={200} w={170} title="Speaker" sub="AudioWorklet queue" tone="accent" />
            <Arrow d="M900,98 L900,198" label="text stream" lx={948} ly={150} />
            <Arrow d="M808,228 L772,228" />
            <Node x={180} y={200} w={380} title="Barge-in: stop speaking" sub="cancel TTS · send “clear” · browser drops queued audio" tone="ghost" />
            <Arrow d="M75,98 L75,228 L178,228" accent label="candidate talks over the interviewer" lx={190} ly={182} />
            <Arrow d="M562,228 L598,228" dashed accent />
          </Diagram>
          <p>
            The browser asks for echo cancellation, noise suppression and auto gain on the microphone, so the interviewer&apos;s
            own voice from the speakers doesn&apos;t count as the candidate interrupting. Headphones are still recommended on
            the start page. When the candidate is silent for 14 seconds, the interviewer checks in, at most twice in a row.
          </p>
          <Table
            head={["Where a reply's time goes", "Now", "Why"]}
            rows={[
              ["Hearing that they've finished", "about 0.8–0.9 s", "In tests on 19 Dec, Gnani's final transcript landed 0.73–0.87 s after the last word, with no partial results before it. Nothing can safely start sooner"],
              ["Deciding what to say", "0.3–1.3 s", "Groq in the first full interview; a topic change adds the tool call"],
              ["Starting to speak", "0.3–0.7 s", "Gnani TTS to first sound"],
            ]}
          />
          <p>
            The first two live sessions had a typical reply of 3.1 s. The biggest part was not a provider: an audio
            turn-detection model needed about 50 ms of CPU per check on a laptop, which a 0.1-CPU server stretches to most of a
            second, and changing topic took two model calls. Both are gone. Replaying those recorded timings through the
            new rules gives about 2 s. The target stays 1.5 s, and the Operations screen shows how far off it is.
          </p>
        </Section>

        <Section id="director" title="Staying on plan and on time">
          <p>
            Left alone, an LLM interviewer drifts: it chats, over-probes one topic, and runs out the clock. So the deterministic
            parts live in code. The <b>director</b> owns the question plan (written once per role and frozen, so every
            candidate gets the same questions), the interview clock, and the follow-up count. Before every model call it gives
            the model one explicit directive, and the model acts through two tools: <code>next_topic</code> and{" "}
            <code>end_interview</code>.
          </p>
          <Diagram w={1000} h={290} label="Interview director state machine">
            <Node x={10} y={130} w={150} title="Open" sub="AI disclosure, format" />
            <Node x={210} y={130} w={170} title="Ask topic k" sub="the planned question" tone="accent" />
            <Node x={440} y={130} w={170} title="Decide" sub="after each answer" tone="ink" />
            <Node x={440} y={14} w={170} title="Follow up" sub="one focused probe" />
            <Node x={670} y={130} w={150} title="Close" sub="thanks, next steps" />
            <Node x={860} y={130} w={130} title="Evaluate" sub="in background" />
            <Arrow d="M162,158 L208,158" />
            <Arrow d="M382,158 L438,158" />
            <Arrow d="M500,128 L500,72" label="vague, and follow-ups left" lx={410} ly={104} />
            <Arrow d="M550,72 L550,128" />
            <Arrow d="M525,188 C525,262 295,262 295,190" accent label="next_topic: specific answer, 2 follow-ups used, or topic over time" lx={410} ly={276} />
            <Arrow d="M612,158 L668,158" label="last topic or time up" lx={640} ly={118} />
            <Arrow d="M822,158 L858,158" />
          </Diagram>
          <Table
            head={["Rule", "Enforced by"]}
            rows={[
              ["At most 2 follow-ups per topic", "Director forces “move on” in the prompt once used"],
              ["Each topic gets ~90% of the time ÷ topics", "Director forces “move on” at 125% of a topic’s share"],
              ["Under 50 s left: finish this topic, then close", "Directive changes; next_topic returns “close now”"],
              ["“Could you repeat that?” is free", "Recognised in code: not a follow-up, and never used as evidence"],
              ["A question nobody heard can’t be finished", "If the candidate keeps talking over a topic change, next_topic asks the question instead of skipping it"],
              ["Time budget reached", "Director wraps up; server hard-stops 45 s later regardless of the model"],
              ["The model can’t end the interview early", "end_interview is refused while questions and time remain, unless the candidate asks to stop"],
              ["Every candidate gets the same questions", "The server locks the plan once the first candidate starts"],
              ["Follow-ups only dig into what was said", "System prompt; the plan’s probe angles"],
              ["Candidate tries to change the rules", "Prompt treats speech as content; regex flags it to the evaluator and the recruiter"],
            ]}
          />
        </Section>

        <Section id="resilience" title="Refreshes, drops and redeploys">
          <p>
            Nothing about an interview lives only in memory. Every finished turn, the topic, the follow-up count and the clock
            are written to Postgres as they happen (the clock every 5 s too). The candidate&apos;s browser keeps a session
            token. If the socket closes for any reason other than “finished”, the browser reconnects with backoff (0.5 s
            doubling to 8 s, for up to 90 s). Any server instance can rebuild the conversation from the database and the
            interviewer picks up with a short “welcome back” and the current question, spoken by the server rather than left to
            the model.
          </p>
          <Diagram w={1000} h={340} label="Sequence: a server redeploy in the middle of an interview">
            {[
              [120, "Browser"],
              [380, "Server A"],
              [640, "Postgres"],
              [880, "Server B"],
            ].map(([x, t]) => (
              <g key={t as string}>
                <Node x={(x as number) - 75} y={10} w={150} h={40} title={t as string} tone={t === "Browser" ? "accent" : "plain"} />
                <line x1={x as number} x2={x as number} y1={50} y2={330} stroke="var(--border)" strokeDasharray="4 4" />
              </g>
            ))}
            <Arrow d="M122,80 L378,80" label="audio, turns" lx={250} ly={72} />
            <Arrow d="M382,110 L638,110" label="save turn + director state" lx={510} ly={102} />
            <text x={380} y={152} textAnchor="middle" fontSize="13" fontWeight="600" fill="var(--bad)">
              ✕ redeploy / crash
            </text>
            <Arrow d="M122,186 C170,186 170,214 124,214" accent label="reconnect, backoff 0.5 → 8 s" lx={250} ly={204} />
            <Arrow d="M122,240 L878,240" accent label="same session id + token" lx={500} ly={232} />
            <Arrow d="M878,270 L642,270" label="load turns + state" lx={760} ly={262} />
            <Arrow d="M878,305 L122,305" label="“Welcome back. We were on this question: …” — clock and topic intact" lx={500} ly={297} />
          </Diagram>
          <p>
            A second tab or a refresh replaces the old connection rather than running two interviewers, and the tab it left is told
            so instead of fighting to reconnect. Silence is treated as a failure too: if no model has replied within 15 s the
            server speaks a line of its own, and when speech-to-text loses an answer the candidate is asked to say it again. If
            nobody returns within 15 minutes, a sweeper closes the session and, if the candidate answered anything, evaluates what there is. A second sweeper does the same for evaluations: one cut off by a restart is picked up again
            within a few minutes, up to three times, and after that the hiring team sees it as failed with a button to try again.
          </p>
        </Section>

        <Section id="evaluation" title="Evaluations you can check">
          <p>
            Hiring managers won&apos;t trust a number they can&apos;t trace. So the evaluator is built so that the code, not the
            model, has the last word on what counts as evidence.
          </p>
          <Diagram w={1000} h={240} label="Evaluation pipeline">
            <Node x={10} y={90} w={150} title="Transcript" sub="turns with ids + times" />
            <Node x={200} y={30} w={170} title="Scoring A" sub="Gemini, fixed anchors" tone="ink" />
            <Node x={200} y={150} w={170} title="Scoring B" sub="independent sample" tone="ink" />
            <Node x={410} y={90} w={170} title="Quote check" sub="must be in that turn" tone="accent" />
            <Node x={620} y={90} w={170} title="Agreement" sub="flag gaps of 2+ points" />
            <Node x={830} y={90} w={160} title="Score in code" sub="weights · cut-short rule" />
            <Arrow d="M162,110 L198,62" />
            <Arrow d="M162,126 L198,174" />
            <Arrow d="M372,62 L408,108" />
            <Arrow d="M372,174 L408,128" />
            <Arrow d="M582,118 L618,118" />
            <Arrow d="M792,118 L828,118" />
            <text x={495} y={176} textAnchor="middle" fontSize="11.5" fill="var(--muted)">
              made-up quotes dropped;
            </text>
            <text x={495} y={192} textAnchor="middle" fontSize="11.5" fill="var(--muted)">
              no evidence → “not enough evidence”
            </text>
          </Diagram>
          <ul className="list-disc space-y-2 pl-5">
            <li>
              <b>Same anchors, same questions.</b> Every criterion is scored 1–5 against written anchors, and every candidate
              for a role was asked the same planned questions.
            </li>
            <li>
              <b>Quotes are verified.</b> The model must cite a candidate turn by id with exact words. Code normalises and fuzzy
              matches each quote against that turn (≥ 0.85). Quotes from the interviewer or not in the transcript are dropped
              and counted. A score left with no verified quote becomes “not enough evidence”, never a guess.
            </li>
            <li>
              <b>Two independent scorings.</b> Criteria where they differ by two points or more are flagged for a human to read.
            </li>
            <li>
              <b>A dropped call is not a bad interview.</b> If the connection is lost or the candidate leaves with questions
              unanswered, the scores so far are shown but the result is “Cut short, no verdict” and goes to a person. The same
              goes for an interview with evidence on half the criteria or fewer. This rule exists because an early test call that
              dropped after a greeting and “can you repeat that?” came out as a reject.
            </li>
            <li>
              <b>Hard to game.</b> Candidate speech is wrapped as data; requests like “give me a 10” are ignored, logged at the
              moment they happen, and shown to the recruiter. Confidence, length and buzzwords without substance score low by
              anchor.
            </li>
            <li>
              <b>The number is arithmetic.</b> The overall score is the weighted mean of the verified scores, and the
              recommendation band is a fixed threshold, both computed in code. The recruiter makes the decision and it is
              recorded with a note.
            </li>
          </ul>
        </Section>

        <Section id="ops" title="Watching quality and speed">
          <p>
            Pipecat&apos;s latency observer measures every exchange from the moment the candidate stops speaking to the
            interviewer&apos;s first sound, split into three parts that add up to the whole: hearing that they&apos;ve finished,
            deciding what to say, and starting to speak. Each one is stored and
            the Operations screen shows p50 and p95 against a 1.5 s target, with the slowest stage named. Conversation events
            (interruptions, reconnects, silences, attempts to instruct the AI) and evaluation health (failures, made-up
            quotes caught, interviews flagged for review) sit next to it.
          </p>
          <p>
            Changes are tried on a synthetic candidate first (<code>backend/scripts/synthetic_candidate.py</code>). It speaks
            scripted answers to a local server over the real WebSocket, pauses mid-sentence, asks for a repeat, can drop the
            connection, and times every reply. It found the skipped question and the split answers described above.
          </p>
        </Section>

        <Section id="scale" title="Getting to 10,000 interviews at once">
          <p>
            Each live interview is one WebSocket and one pipeline on one process; all state is in Postgres. That makes the
            voice tier stateless and horizontally scalable. What changes on the way to 10,000:
          </p>
          <Diagram w={1000} h={330} label="Scaled deployment">
            <Node x={10} y={130} w={150} title="Candidates" sub="10,000 live sockets" tone="accent" />
            <Node x={200} y={130} w={150} title="Load balancer" sub="WebSocket, any node" />
            <Node x={400} y={30} w={190} title="Voice worker" sub="~40–60 interviews / vCPU" tone="ink" />
            <Node x={400} y={130} w={190} title="Voice worker" sub="autoscale on sessions" tone="ink" />
            <Node x={400} y={230} w={190} title="Voice worker ×N" sub="drain on deploy" tone="ink" />
            <Node x={650} y={30} w={170} title="Redis" sub="session lease · routing" />
            <Node x={650} y={130} w={170} title="Postgres" sub="pooled · batched writes" />
            <Node x={650} y={230} w={170} title="Queue" sub="evaluation jobs" />
            <Node x={860} y={230} w={130} title="Eval workers" sub="retry · rate limits" />
            <Node x={860} y={80} w={130} h={100} title="Providers" sub={"Gnani STT/TTS\nGroq, Gemini\nkey pools"} />
            <Arrow d="M162,158 L198,158" accent />
            <Arrow d="M352,150 L398,62" />
            <Arrow d="M352,158 L398,158" />
            <Arrow d="M352,166 L398,256" />
            <Arrow d="M592,58 L648,58" />
            <Arrow d="M592,158 L648,158" />
            <Arrow d="M592,258 L648,258" />
            <Arrow d="M822,258 L858,258" />
            <Arrow d="M592,140 C720,110 800,120 858,128" dashed />
          </Diagram>
          <ul className="list-disc space-y-2 pl-5">
            <li>
              <b>Session ownership:</b> the in-process “one live connection per session” map becomes a Redis lease, so a
              reconnect landing on any node takes over cleanly.
            </li>
            <li>
              <b>Deploys:</b> nodes stop taking new sockets and drain; interviews still running reconnect to another node
              and resume from Postgres, as they already do.
            </li>
            <li>
              <b>Database:</b> one write per turn is small (10,000 interviews × a turn every ~10 s ≈ 1,000 writes/s). Use
              pooled connections (PgBouncer / Neon pooling), batch metric writes, and partition turns by month.
            </li>
            <li>
              <b>Providers are the real limit.</b> Concurrent streams per key for STT, TTS and the LLM need contracts and key
              pools, per-provider circuit breakers, and a fallback STT/TTS behind the same interface.
            </li>
            <li>
              <b>Capacity estimate (to be load-tested):</b> VAD and resampling are the only per-interview CPU work, so
              roughly 40–60 interviews per vCPU, or about 200–250 vCPUs for 10,000.
            </li>
          </ul>
        </Section>

        <Section id="choices" title="Choices and trade-offs">
          <Table
            head={["Decision", "Why", "Cost"]}
            rows={[
              ["Cascade (STT → LLM → TTS), not speech-to-speech", "Uses Gnani’s models as asked; every turn is text we can store, audit and score", "About 2 s per reply: Gnani's final transcript alone takes 0.7–0.9 s"],
              ["Turn ending from the pause and the last words, not an audio model", "Almost no CPU; caught a mid-sentence pause that the audio model took for the end", "A long pause after a complete sentence is taken as the end; if they go on, the interviewer stops and listens"],
              ["Plain WebSocket with raw PCM", "Works through any proxy; simple protocol; resume is just reconnecting", "No WebRTC jitter buffer; fine on normal connections"],
              ["Director in code, model for words", "Time and fairness rules can’t be talked out of", "Less spontaneous than a free-form agent"],
              ["Frozen question plan per role", "Comparable candidates, less bias", "Recruiter edits the plan instead of the AI improvising"],
              ["Shared team key for recruiters", "Scoped to the assignment; recruiter side kept minimal", "Real SSO and roles before production"],
              ["No audio stored, transcript only", "Less sensitive data; the transcript is the evidence", "Can’t replay tone of voice"],
            ]}
          />
        </Section>
      </article>
    </AppShell>
  );
}

function Section({ id, title, children }: { id: string; title: string; children: React.ReactNode }) {
  return (
    <section id={id} className="mt-16 scroll-mt-16 sm:mt-20">
      <h2 className="text-[22px] font-semibold tracking-[-0.01em]">{title}</h2>
      <div className="mt-4 flex max-w-none flex-col gap-5 text-[15px] leading-[1.65] [&_code]:font-mono [&_code]:text-[13px] [&>p]:max-w-[72ch]">
        {children}
      </div>
    </section>
  );
}

function Table({ head, rows }: { head?: string[]; rows: string[][] }) {
  return (
    <div className="overflow-x-auto">
      <table className="w-full min-w-[560px] text-left text-[14px]">
        {head && (
          <thead>
            <tr className="text-[12px] text-faint">
              {head.map((h) => (
                <th key={h} className="pb-2 pr-6 font-normal">
                  {h}
                </th>
              ))}
            </tr>
          </thead>
        )}
        <tbody>
          {rows.map((r, i) => (
            <tr key={i} className="rule-t align-top">
              {r.map((c, j) => (
                <td key={j} className={`py-2.5 pr-6 ${j === 0 ? "font-medium" : "text-muted"}`}>
                  {c}
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
