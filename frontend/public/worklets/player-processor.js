// Plays 24 kHz 16-bit PCM chunks from the server, resampled to the context rate.
// "clear" drops everything queued (the candidate barged in).
class PlayerProcessor extends AudioWorkletProcessor {
  constructor() {
    super();
    this.queue = [];
    this.current = null;
    this.idx = 0; // fractional read position in current (24 kHz samples)
    this.step = 24000 / sampleRate;
    this.playing = false;
    this.quietFrames = 0;
    this.blocks = 0;
    this.port.onmessage = (e) => {
      const msg = e.data;
      if (msg === "clear") {
        this.queue = [];
        this.current = null;
        this.idx = 0;
        return;
      }
      const pcm = new Int16Array(msg);
      const f = new Float32Array(pcm.length);
      for (let i = 0; i < pcm.length; i++) f[i] = pcm[i] / 0x8000;
      this.queue.push(f);
    };
  }
  next() {
    this.current = this.queue.shift() || null;
    this.idx = 0;
    return this.current;
  }
  process(_inputs, outputs) {
    const out = outputs[0][0];
    let sumSq = 0;
    let wrote = false;
    for (let i = 0; i < out.length; i++) {
      let buf = this.current;
      if (!buf || this.idx >= buf.length - 1) {
        const carry = buf ? this.idx - (buf.length - 1) : 0;
        buf = this.next();
        if (buf) this.idx = Math.max(0, carry);
      }
      if (!buf) {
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
    for (let c = 1; c < outputs[0].length; c++) outputs[0][c].set(out);
    if (wrote) this.quietFrames = 0;
    else this.quietFrames++;
    const nowPlaying = wrote || this.quietFrames < 20;
    if (nowPlaying !== this.playing) {
      this.playing = nowPlaying;
      this.port.postMessage({ playing: nowPlaying });
    }
    if (wrote && ++this.blocks % 8 === 0) this.port.postMessage({ level: Math.sqrt(sumSq / out.length) });
    return true;
  }
}
registerProcessor("player-processor", PlayerProcessor);
