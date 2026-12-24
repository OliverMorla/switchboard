import fs from 'node:fs'
import path from 'node:path'
import { createRequire } from 'node:module'

/**
 * The engine behind the wake word, behind one small interface so it can be swapped: feed it sound,
 * it says when it heard one of the words. Runs inside main/wake-engine.ts's process.
 *
 * The engine is sherpa-onnx's keyword spotter (Apache-2.0, WebAssembly, so nothing is built per system)
 * with k2-fsa's small English model trained on GigaSpeech (Apache-2.0, about 5 MB, in resources/wake).
 * It is a tiny speech recognizer held to the words on its list, so any word can be added by typing it:
 * the word is spelled in the model's own word pieces (`spell`), with no training.
 */

export const SAMPLE_RATE = 16_000

export type SpotterMessage =
  | { t: 'start'; words: string[]; strictness: number; models: string }
  | { t: 'audio'; samples: Float32Array }
  | { t: 'reset' }
  | { t: 'stop' }

export type SpotterReply = { t: 'ready'; engine: string } | { t: 'hit'; word: string } | { t: 'error'; message: string }

export interface Spotter {
  name: string
  /** 16 kHz mono samples, -1…1. Returns the word heard in them (or just before), if any. */
  accept(samples: Float32Array): string | null
  /** Forget what it has heard so far (after a word, and after a pause). */
  reset(): void
  free(): void
}

// ── Spelling a word in the model's pieces ─────────────────────────────────────

/** The pieces of a SentencePiece model file and their scores (its protobuf, read by hand: fields 1.1 and 1.2). */
export function readPieces(buf: Uint8Array): Map<string, number> {
  const out = new Map<string, number>()
  let i = 0
  const varint = (): number => {
    let n = 0
    let shift = 0
    for (;;) {
      const b = buf[i++]!
      n += (b & 0x7f) * 2 ** shift
      if (b < 0x80) return n
      shift += 7
    }
  }
  const view = new DataView(buf.buffer, buf.byteOffset, buf.byteLength)
  while (i < buf.length) {
    const key = varint()
    const field = key >>> 3
    const wire = key & 7
    if (wire === 2) {
      const len = varint()
      const end = i + len
      if (field === 1) {
        // One SentencePiece: 1 = piece, 2 = score.
        let piece = ''
        let score = 0
        while (i < end) {
          const k = varint()
          const f = k >>> 3
          const w = k & 7
          if (w === 2) {
            const l = varint()
            if (f === 1) piece = new TextDecoder().decode(buf.subarray(i, i + l))
            i += l
          } else if (w === 5) {
            if (f === 2) score = view.getFloat32(i, true)
            i += 4
          } else if (w === 0) varint()
          else if (w === 1) i += 8
          else break
        }
        if (piece) out.set(piece, score)
      }
      i = end
    } else if (wire === 0) varint()
    else if (wire === 5) i += 4
    else if (wire === 1) i += 8
    else break
  }
  return out
}

/**
 * A phrase in the model's word pieces, the way SentencePiece's unigram model splits it: of every way to cut
 * "▁WORD▁WORD" into pieces it knows, the one whose pieces' scores (log likelihoods) add up highest.
 * Null when a letter isn't one the model knows.
 */
export function spell(phrase: string, pieces: Map<string, number>): string[] | null {
  const text = phrase
    .toUpperCase()
    .split(/\s+/)
    .filter(Boolean)
    .map((w) => `▁${w}`)
    .join('')
  if (!text) return null
  const chars = [...text]
  const n = chars.length
  const best = new Array<number>(n + 1).fill(-Infinity)
  const from = new Array<number>(n + 1).fill(-1)
  best[0] = 0
  for (let end = 1; end <= n; end++) {
    for (let start = Math.max(0, end - 16); start < end; start++) {
      if (best[start] === -Infinity) continue
      const s = pieces.get(chars.slice(start, end).join(''))
      if (s === undefined || s === 0) continue
      if (best[start]! + s > best[end]!) {
        best[end] = best[start]! + s
        from[end] = start
      }
    }
  }
  if (best[n] === -Infinity) return null
  const out: string[] = []
  for (let end = n; end > 0; end = from[end]!) out.unshift(chars.slice(from[end]!, end).join(''))
  return out
}

/** The spotter's keyword list: pieces, then how hard to listen (:boost) and how sure it must be (#threshold). */
export function keywordList(words: string[], pieces: Map<string, number>, strictness: number, tune: Tune = {}): { text: string; skipped: string[] } {
  const lines: string[] = []
  const skipped: string[] = []
  // Strictness 0.1…0.9 → trigger threshold 0.085…0.365; the middle, 0.225, is near sherpa's own 0.25. Tuned
  // on recordings (docs/design.md, Wake word): above about 0.3 it starts missing words said quickly.
  const threshold = (0.05 + strictness * 0.35).toFixed(3)
  const boost = (tune.boost ?? 1.5).toFixed(1)
  for (const w of words) {
    const p = spell(w, pieces)
    if (!p) skipped.push(w)
    else lines.push(`${p.join(' ')} :${boost} #${threshold} @${w.replace(/\s+/g, '_')}`)
  }
  return { text: lines.join('\n'), skipped }
}

// ── The engine ────────────────────────────────────────────────────────────────

interface KwsStream {
  acceptWaveform(rate: number, s: Float32Array): void
  free(): void
}
interface Kws {
  createStream(): KwsStream
  isReady(s: KwsStream): boolean
  decode(s: KwsStream): void
  reset(s: KwsStream): void
  getResult(s: KwsStream): { keyword: string }
  free(): void
}

/** Knobs for tuning against recordings (test/wake-spotter.test.ts and the measurements in docs/design.md). */
export interface Tune {
  boost?: number
  /** Quiet frames needed after the word. 3 drops "Claude" inside longer words without missing it alone. */
  trailingBlanks?: number
}

export const MODEL_FILES = { encoder: 'encoder.int8.onnx', decoder: 'decoder.int8.onnx', joiner: 'joiner.int8.onnx', tokens: 'tokens.txt', bpe: 'bpe.model' }

export function loadSpotter(o: { words: string[]; strictness: number; models: string; tune?: Tune }): Spotter {
  const file = (k: keyof typeof MODEL_FILES): string => path.join(o.models, MODEL_FILES[k])
  for (const k of Object.keys(MODEL_FILES) as (keyof typeof MODEL_FILES)[]) if (!fs.existsSync(file(k))) throw new Error('The wake-word model is missing. Reinstall Switchboard.')
  const pieces = readPieces(fs.readFileSync(file('bpe')))
  const list = keywordList(o.words, pieces, o.strictness, o.tune)
  if (!list.text) throw new Error(`None of the wake words can be spelled for the model: ${list.skipped.join(', ')}.`)
  // Loaded here, not at the top: the tests read the spelling without the 16 MB engine.
  const sherpa = createRequire(import.meta.url)('sherpa-onnx') as { createKws(c: unknown): Kws }
  const kws = sherpa.createKws({
    featConfig: { sampleRate: SAMPLE_RATE, featureDim: 80 },
    modelConfig: {
      transducer: { encoder: file('encoder'), decoder: file('decoder'), joiner: file('joiner') },
      tokens: file('tokens'),
      provider: 'cpu',
      numThreads: 1,
      debug: 0,
      modelType: '',
      modelingUnit: 'bpe',
      bpeVocab: ''
    },
    maxActivePaths: 4,
    numTrailingBlanks: o.tune?.trailingBlanks ?? 3,
    keywordsScore: 1.0,
    keywordsThreshold: 0.25,
    keywordsBuf: list.text,
    keywordsBufSize: Buffer.byteLength(list.text)
  })
  let stream = kws.createStream()
  const names = new Map(o.words.map((w) => [w.replace(/\s+/g, '_'), w]))
  return {
    name: `sherpa-onnx kws (${o.words.length - list.skipped.length} words)`,
    accept(samples) {
      stream.acceptWaveform(SAMPLE_RATE, samples)
      let hit: string | null = null
      while (kws.isReady(stream)) {
        kws.decode(stream)
        const k = kws.getResult(stream).keyword
        if (k) {
          hit = names.get(k) ?? k
          kws.reset(stream)
        }
      }
      return hit
    },
    reset() {
      // A new stream: the old one's sound is gone with it.
      stream.free()
      stream = kws.createStream()
    },
    free() {
      stream.free()
      kws.free()
    }
  }
}
