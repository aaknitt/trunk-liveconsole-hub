/** Shared AudioContext + per-card gain/pan, started after a user gesture. */
export class AudioOut {
  private ctx: AudioContext | null = null;
  private master: GainNode | null = null;
  private next = 0;
  muted = false;

  ensure(): AudioContext {
    if (!this.ctx) {
      this.ctx = new AudioContext({ sampleRate: 8000 });
      this.master = this.ctx.createGain();
      this.master.connect(this.ctx.destination);
      this.next = this.ctx.currentTime + 0.05;
    }
    if (this.ctx.state === "suspended") void this.ctx.resume();
    return this.ctx;
  }

  setMuted(m: boolean): void {
    this.muted = m;
    if (this.master) this.master.gain.value = m ? 0 : 1;
  }

  play(pcm: Float32Array, volume: number, pan: number): void {
    const ctx = this.ensure();
    if (!this.master || pcm.length === 0) return;
    const buf = ctx.createBuffer(1, pcm.length, 8000);
    buf.copyToChannel(pcm, 0);
    const src = ctx.createBufferSource();
    src.buffer = buf;
    const g = ctx.createGain();
    g.gain.value = Math.max(0, Math.min(1, volume));
    const p = ctx.createStereoPanner();
    p.pan.value = Math.max(-1, Math.min(1, pan));
    src.connect(g);
    g.connect(p);
    p.connect(this.master);
    const start = Math.max(ctx.currentTime + 0.02, this.next);
    src.start(start);
    this.next = start + buf.duration;
  }
}
