// Plays 24 kHz 16-bit PCM chunks from the server, resampled to the context rate.
// "clear" drops everything queued (the candidate barged in).
//
// Jitter buffer: the server sends speech in real time, so on a real network some
// chunks arrive late. Playing each chunk the moment it lands leaves gaps (choppy
// voice). Instead, hold back a cushion before speaking starts, and if playback still
// runs dry mid-sentence, wait for a bigger cushion next time (up to a ceiling).
const SRC_RATE = 24000;
const START_MS = 240; // cushion before a reply starts playing
const MAX_MS = 700; // ceiling after repeated underruns
const STEP_MS = 120; // added to the cushion after each underrun
const FLUSH_MS = 150; // nothing new for this long: play what we have (end of a short reply)

class PlayerProcessor extends AudioWorkletProcessor {
  constructor() {
    super();
    this.queue = [];
    this.queued = 0; // source samples waiting in the queue (excluding current)
    this.current = null;
    this.idx = 0; // fractional read position in current (24 kHz samples)
    this.step = SRC_RATE / sampleRate;
    this.targetMs = START_MS;
    this.buffering = true;
    this.lastChunkAt = 0; // in output frames
    this.frame = 0;
    this.playing = false;
    this.quietFrames = 0;
    this.blocks = 0;
    this.port.onmessage = (e) => {
      const msg = e.data;
      if (msg === "clear") {
        this.queue = [];
        this.queued = 0;
        this.current = null;
        this.idx = 0;
        this.buffering = true;
        return;
      }
      const pcm = new Int16Array(msg);
      const f = new Float32Array(pcm.length);
      for (let i = 0; i < pcm.length; i++) f[i] = pcm[i] / 0x8000;
      this.queue.push(f);
      this.queued += f.length;
      this.lastChunkAt = this.frame;
    };
  }
  next() {
    this.current = this.queue.shift() || null;
    if (this.current) this.queued -= this.current.length;
    this.idx = 0;
    return this.current;
  }
  ready() {
    const haveMs = ((this.queued + (this.current ? this.current.length - this.idx : 0)) / SRC_RATE) * 1000;
    if (haveMs >= this.targetMs) return true;
    const idleMs = ((this.frame - this.lastChunkAt) / sampleRate) * 1000;
    return haveMs > 0 && idleMs >= FLUSH_MS;
  }
  process(_inputs, outputs) {
    const out = outputs[0][0];
    this.frame += out.length;
    if (this.buffering && this.ready()) this.buffering = false;

    let sumSq = 0;
    let wrote = false;
    let ranDry = false;
    for (let i = 0; i < out.length; i++) {
      if (this.buffering) {
        out[i] = 0;
        continue;
      }
      let buf = this.current;
      if (!buf || this.idx >= buf.length - 1) {
        const carry = buf ? this.idx - (buf.length - 1) : 0;
        buf = this.next();
        if (buf) this.idx = Math.max(0, carry);
      }
      if (!buf) {
        // Ran out. If more audio was still streaming in, that was an underrun:
        // grow the cushion. Either way, buffer again before playing more.
        const idleMs = ((this.frame - this.lastChunkAt) / sampleRate) * 1000;
        if (idleMs < FLUSH_MS) ranDry = true;
        this.buffering = true;
        out[i] = 0;
        continue;
      }
      const j = Math.floor(this.idx);
      const frac = this.idx - j;
      const a = buf[j];
      const b = j + 1 < buf.length ? buf[j + 1] : a;
      const s = a + (b - a) * frac;
      out[i] = s;
      sumSq += s * s;
      wrote = true;
      this.idx += this.step;
    }
    if (ranDry) this.targetMs = Math.min(MAX_MS, this.targetMs + STEP_MS);

    for (let c = 1; c < outputs[0].length; c++) outputs[0][c].set(out);
    // Count buffered-but-not-yet-playing audio as "speaking" so the UI does not flicker.
    const pending = this.queue.length > 0 || this.current !== null;
    if (wrote || pending) this.quietFrames = 0;
    else this.quietFrames++;
    const nowPlaying = wrote || pending || this.quietFrames < 20;
    if (nowPlaying !== this.playing) {
      this.playing = nowPlaying;
      this.port.postMessage({ playing: nowPlaying });
    }
    if (wrote && ++this.blocks % 8 === 0) this.port.postMessage({ level: Math.sqrt(sumSq / out.length) });
    return true;
  }
}
registerProcessor("player-processor", PlayerProcessor);
