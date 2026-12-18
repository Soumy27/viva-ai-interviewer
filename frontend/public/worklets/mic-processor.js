// Captures microphone audio, downsamples to 16 kHz mono and posts 32 ms
// chunks of 16-bit PCM (512 samples) plus a level for the meter.
class MicProcessor extends AudioWorkletProcessor {
  constructor() {
    super();
    this.ratio = sampleRate / 16000;
    this.pos = 0;
    this.out = new Int16Array(512);
    this.n = 0;
    this.sumSq = 0;
    this.count = 0;
  }
  process(inputs) {
    const input = inputs[0] && inputs[0][0];
    if (!input) return true;
    for (let i = 0; i < input.length; i++) {
      const v = input[i];
      this.sumSq += v * v;
      this.count++;
    }
    // Linear-interpolation downsample to 16 kHz.
    while (this.pos < input.length) {
      const i = Math.floor(this.pos);
      const frac = this.pos - i;
      const a = input[i];
      const b = i + 1 < input.length ? input[i + 1] : a;
      const s = Math.max(-1, Math.min(1, a + (b - a) * frac));
      this.out[this.n++] = s < 0 ? s * 0x8000 : s * 0x7fff;
      if (this.n === this.out.length) {
        const level = Math.sqrt(this.sumSq / Math.max(1, this.count));
        this.port.postMessage({ pcm: this.out.buffer, level }, [this.out.buffer]);
        this.out = new Int16Array(512);
        this.n = 0;
        this.sumSq = 0;
        this.count = 0;
      }
      this.pos += this.ratio;
    }
    this.pos -= input.length;
    return true;
  }
}
registerProcessor("mic-processor", MicProcessor);
