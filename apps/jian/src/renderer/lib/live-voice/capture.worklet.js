class JianPcmCapture extends AudioWorkletProcessor {
  constructor() {
    super();
    this.frame = new Int16Array(2400);
    this.offset = 0;
    this.energy = 0;
  }

  process(inputs) {
    const samples = inputs[0]?.[0];
    if (!samples) return true;
    for (const value of samples) {
      this.energy += value * value;
      this.frame[this.offset++] = Math.max(-32768, Math.min(32767, value * 32768));
      if (this.offset === this.frame.length) {
        const pcm = this.frame.buffer;
        const level = Math.sqrt(this.energy / this.frame.length);
        this.port.postMessage({ pcm, level }, [pcm]);
        this.energy = 0;
        this.frame = new Int16Array(2400);
        this.offset = 0;
      }
    }
    return true;
  }
}

registerProcessor('jian-pcm-capture', JianPcmCapture);
