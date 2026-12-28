import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import * as ort from 'onnxruntime-node'

/*
  Speech to text with NVIDIA's Parakeet TDT 0.6b v3, int8 — the model Handy
  uses, in the same file layout, so a machine that already has Handy needs no
  download.

  Three graphs run in turn: one turns samples into mel features, the encoder
  turns those into a frame per 80 ms, and the decoder walks the frames emitting
  tokens. "TDT" means each step also predicts how many frames to skip.
*/

export const SAMPLE_RATE = 16_000
/** A frame that keeps emitting without advancing is stuck; move on. */
const MAX_TOKENS_PER_STEP = 10

export interface Recognizer {
  transcribe(samples: Float32Array): Promise<string>
}

export async function loadRecognizer(dir: string, threads: number): Promise<Recognizer> {
  const options: ort.InferenceSession.SessionOptions = {
    executionProviders: ['cpu'],
    intraOpNumThreads: threads,
    graphOptimizationLevel: 'all',
    logSeverityLevel: 3
  }
  const [features, encoder, decoder] = await Promise.all([
    ort.InferenceSession.create(join(dir, 'nemo128.onnx'), options),
    ort.InferenceSession.create(join(dir, 'encoder-model.int8.onnx'), options),
    ort.InferenceSession.create(join(dir, 'decoder_joint-model.int8.onnx'), options)
  ])

  const vocab: string[] = []
  for (const line of readFileSync(join(dir, 'vocab.txt'), 'utf8').split('\n')) {
    const split = line.lastIndexOf(' ')
    if (split > 0) vocab[Number(line.slice(split + 1))] = line.slice(0, split)
  }
  const blank = vocab.indexOf('<blk>')
  if (blank < 0) throw new Error('The speech model vocabulary has no blank token.')
  const vocabSize = vocab.length

  const zeroState = (): ort.Tensor => new ort.Tensor('float32', new Float32Array(2 * 640), [2, 1, 640])

  async function transcribe(samples: Float32Array): Promise<string> {
    if (samples.length < SAMPLE_RATE / 10) return ''
    const mel = await features.run({
      waveforms: new ort.Tensor('float32', samples, [1, samples.length]),
      waveforms_lens: new ort.Tensor('int64', BigInt64Array.from([BigInt(samples.length)]), [1])
    })
    const encoded = await encoder.run({ audio_signal: mel.features, length: mel.features_lens })
    const [, dims, frames] = encoded.outputs.dims
    const data = encoded.outputs.data as Float32Array
    const total = Math.min(frames, Number((encoded.encoded_lengths.data as BigInt64Array)[0]))

    let state1 = zeroState()
    let state2 = zeroState()
    let previous = blank
    let emittedHere = 0
    const tokens: number[] = []

    for (let t = 0; t < total; ) {
      const frame = new Float32Array(dims)
      for (let d = 0; d < dims; d++) frame[d] = data[d * frames + t]
      const out = await decoder.run({
        encoder_outputs: new ort.Tensor('float32', frame, [1, dims, 1]),
        targets: new ort.Tensor('int32', Int32Array.from([previous]), [1, 1]),
        target_length: new ort.Tensor('int32', Int32Array.from([1]), [1]),
        input_states_1: state1,
        input_states_2: state2
      })
      const scores = out.outputs.data as Float32Array
      const token = argmax(scores, 0, vocabSize)
      const skip = argmax(scores, vocabSize, scores.length)
      if (token !== blank) {
        tokens.push(token)
        previous = token
        state1 = out.output_states_1 as ort.Tensor
        state2 = out.output_states_2 as ort.Tensor
        emittedHere++
      }
      if (skip > 0) {
        t += skip
        emittedHere = 0
      } else if (token === blank || emittedHere >= MAX_TOKENS_PER_STEP) {
        t += 1
        emittedHere = 0
      }
    }
    return tokens
      .map((id) => vocab[id])
      .filter((piece) => !/^<.*>$/.test(piece))
      .join('')
      .replace(/▁/g, ' ')
      .trim()
  }

  return { transcribe }
}

/** Index of the largest value in [from, to), relative to `from`. */
function argmax(values: Float32Array, from: number, to: number): number {
  let best = from
  for (let i = from + 1; i < to; i++) if (values[i] > values[best]) best = i
  return best - from
}
