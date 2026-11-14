// A Gemini call: the harness holds the Gemini session and its key. This page opens a WebSocket to the harness, sends the
// microphone as PCM16 at 16 kHz and plays the 24 kHz PCM16 frames it gets back. Frames are in shared/live-call-wire.ts.
import type { LiveGeminiClientFrame, LiveGeminiServerFrame, LiveGeminiTransport } from "../../shared/wire";

const CAPTURE_WORKLET = `class Capture extends AudioWorkletProcessor {
  process(inputs) { const channel = inputs[0] && inputs[0][0]; if (channel) this.port.postMessage(channel.slice(0)); return true; }
}
registerProcessor("gemini-capture", Capture);`;
/** About 100 ms of microphone audio per frame. */
const SEND_SAMPLES = 1600;

export function floatToPcm16Base64(samples: Float32Array): string {
  const bytes = new Uint8Array(samples.length * 2);
  const view = new DataView(bytes.buffer);
  samples.forEach((sample, index) => view.setInt16(index * 2, Math.round(Math.max(-1, Math.min(1, sample)) * 32767), true));
  let binary = "";
  for (let at = 0; at < bytes.length; at += 0x8000) binary += String.fromCharCode(...bytes.subarray(at, at + 0x8000));
  return btoa(binary);
}

export function pcm16Base64ToFloat(data: string): Float32Array {
  const binary = atob(data);
  const view = new DataView(new ArrayBuffer(binary.length - (binary.length % 2)));
  for (let at = 0; at < view.byteLength; at += 1) view.setUint8(at, binary.charCodeAt(at));
  const out = new Float32Array(view.byteLength / 2);
  for (let at = 0; at < out.length; at += 1) out[at] = view.getInt16(at * 2, true) / 32768;
  return out;
}

export interface GeminiCallHooks {
  /** The harness's Gemini session is up. */
  connected(): void;
  /** The call is over: the harness closed it, or the socket dropped. */
  ended(reason: string): void;
  /** What was said, for captions. Pieces of one turn arrive in order. */
  transcript?(role: "user" | "model", text: string): void;
  /** The voice finished its turn: the caption is complete. */
  turnComplete?(): void;
  /** The bot is working on something Gemini handed it. `start` shows the chip; `done` and `cancelled` hide it. */
  tool?(state: "start" | "done" | "cancelled", label: string): void;
  /** The voice started (true) or stopped (false) playing; drives the speaking ring. */
  speaking?(speaking: boolean): void;
  /** Microphone loudness, 0 to 1, about ten times a second. */
  level?(level: number): void;
}

export class GeminiCall {
  private socket: WebSocket | null = null;
  private context: AudioContext | null = null;
  private stream: MediaStream | null = null;
  private pending: Float32Array[] = [];
  private pendingSamples = 0;
  private playAt = 0;
  private playing = new Set<AudioBufferSourceNode>();
  private muted = false;
  private closed = false;
  private speaking = false;
  private levelPeak = 0;
  private levelSamples = 0;

  constructor(private readonly transport: LiveGeminiTransport, private readonly hooks: GeminiCallHooks) {}

  /** Opens the microphone (rejects with the browser's error when refused) and the socket. */
  async start(stream: MediaStream): Promise<void> {
    this.stream = stream;
    const context = new AudioContext({ sampleRate: this.transport.inputRate });
    this.context = context;
    const url = URL.createObjectURL(new Blob([CAPTURE_WORKLET], { type: "text/javascript" }));
    try {
      await context.audioWorklet.addModule(url);
    } finally {
      URL.revokeObjectURL(url);
    }
    const capture = new AudioWorkletNode(context, "gemini-capture");
    capture.port.onmessage = (event: MessageEvent<Float32Array>) => this.onMic(event.data);
    context.createMediaStreamSource(stream).connect(capture);
    const scheme = location.protocol === "https:" ? "wss:" : "ws:";
    const socket = new WebSocket(`${scheme}//${location.host}${this.transport.path}`);
    this.socket = socket;
    socket.onopen = () => this.send({ type: "hello", token: this.transport.token });
    socket.onmessage = (event) => this.onFrame(event.data);
    socket.onclose = (event) => this.finish(event.reason || "closed");
    socket.onerror = () => this.finish("error");
  }

  setMuted(muted: boolean): void {
    this.muted = muted;
  }

  close(): void {
    if (this.closed) return;
    this.send({ type: "end" });
    this.finish("");
  }

  private send(frame: LiveGeminiClientFrame): void {
    if (this.socket?.readyState === WebSocket.OPEN) this.socket.send(JSON.stringify(frame));
  }

  private onMic(samples: Float32Array): void {
    if (this.closed) return;
    this.reportLevel(samples);
    if (this.muted) return;
    this.pending.push(samples);
    this.pendingSamples += samples.length;
    if (this.pendingSamples < SEND_SAMPLES) return;
    const joined = new Float32Array(this.pendingSamples);
    let at = 0;
    for (const part of this.pending) {
      joined.set(part, at);
      at += part.length;
    }
    this.pending = [];
    this.pendingSamples = 0;
    this.send({ type: "audio", data: floatToPcm16Base64(joined) });
  }

  private onFrame(raw: unknown): void {
    let frame: LiveGeminiServerFrame;
    try {
      frame = JSON.parse(String(raw)) as LiveGeminiServerFrame;
    } catch {
      return;
    }
    if (frame.type === "ready") this.hooks.connected();
    else if (frame.type === "audio") this.play(pcm16Base64ToFloat(frame.data));
    else if (frame.type === "interrupted") this.stopPlaying();
    else if (frame.type === "transcript") this.hooks.transcript?.(frame.role, frame.text);
    else if (frame.type === "turn_complete") this.hooks.turnComplete?.();
    else if (frame.type === "tool") this.hooks.tool?.(frame.state, frame.label);
    else if (frame.type === "closed") this.finish(frame.reason);
  }

  private play(samples: Float32Array): void {
    const context = this.context;
    if (!context || !samples.length) return;
    const buffer = context.createBuffer(1, samples.length, this.transport.outputRate);
    buffer.copyToChannel(new Float32Array(samples), 0);
    const source = context.createBufferSource();
    source.buffer = buffer;
    source.connect(context.destination);
    this.playAt = Math.max(this.playAt, context.currentTime + 0.02);
    source.start(this.playAt);
    this.playAt += buffer.duration;
    this.playing.add(source);
    this.setSpeaking(true);
    source.onended = () => {
      this.playing.delete(source);
      if (!this.playing.size) this.setSpeaking(false);
    };
  }

  private setSpeaking(speaking: boolean): void {
    if (this.speaking === speaking) return;
    this.speaking = speaking;
    this.hooks.speaking?.(speaking);
  }

  private reportLevel(samples: Float32Array): void {
    if (!this.hooks.level) return;
    let peak = 0;
    for (const sample of samples) peak = Math.max(peak, Math.abs(sample));
    this.levelPeak = Math.max(this.levelPeak, peak);
    this.levelSamples += samples.length;
    if (this.levelSamples < this.transport.inputRate / 10) return;
    this.hooks.level(this.muted ? 0 : Math.min(1, this.levelPeak * 3));
    this.levelPeak = 0;
    this.levelSamples = 0;
  }

  private stopPlaying(): void {
    for (const source of this.playing) {
      try { source.stop(); } catch {}
    }
    this.playing.clear();
    this.playAt = 0;
    this.setSpeaking(false);
  }

  private finish(reason: string): void {
    if (this.closed) return;
    this.closed = true;
    this.stopPlaying();
    this.stream?.getTracks().forEach((track) => track.stop());
    try { this.socket?.close(1000); } catch {}
    void this.context?.close().catch(() => undefined);
    this.hooks.ended(reason);
  }
}
