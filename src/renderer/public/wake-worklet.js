// The wake word's ear (src/renderer/src/lib/wake.ts): gathers the microphone's samples, already at
// 16 kHz (the AudioContext's rate), into tenths of a second for the spotter. Nothing else is done here.
class WakeTap extends AudioWorkletProcessor {
  constructor() {
    super()
    this.size = Math.round(sampleRate / 10)
    this.buf = new Float32Array(this.size)
    this.at = 0
  }
  process(inputs) {
    const ch = inputs[0] && inputs[0][0]
    if (!ch) return true
    for (let i = 0; i < ch.length; i++) {
      this.buf[this.at++] = ch[i]
      if (this.at === this.size) {
        this.port.postMessage(this.buf, [this.buf.buffer])
        this.buf = new Float32Array(this.size)
        this.at = 0
      }
    }
    return true
  }
}
registerProcessor('sb-wake-tap', WakeTap)
