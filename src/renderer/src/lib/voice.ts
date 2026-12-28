import { create } from 'zustand'
import type { VoiceState } from '@shared/types'
import { useStore } from '../state'
import { getEntry } from './terminals'

/*
  Dictation into a terminal: press once to talk, again to have it typed. The
  text is left at the prompt to be read over, unless the setting says to send.
*/

const RATE = 16_000
/** The recogniser takes a few minutes at most in one go. */
const MAX_SECONDS = 240

type Phase = 'idle' | 'recording' | 'transcribing'

interface VoiceStore {
  phase: Phase
  /** The terminal being dictated into. */
  target: string | null
  /** 0 to 1, for the meter on the button. */
  level: number
  error: string | null
  engine: VoiceState
}

export const useVoice = create<VoiceStore>(() => ({
  phase: 'idle',
  target: null,
  level: 0,
  error: null,
  engine: { model: null, downloading: null, error: null }
}))

export function watchVoice(): () => void {
  const off = window.api.voice.onState((engine) => useVoice.setState({ engine }))
  void window.api.voice.state().then((engine) => useVoice.setState({ engine }))
  return off
}

const CAPTURE = `registerProcessor('capture', class extends AudioWorkletProcessor {
  process(inputs) {
    const channel = inputs[0][0]
    if (channel) this.port.postMessage(channel.slice())
    return true
  }
})`

interface Recording {
  chunks: Float32Array[]
  close: () => void
}

/** Text boxes that can be dictated into, by the target name they use. */
const boxes = new Map<string, (text: string) => void>()

export function registerDictationBox(target: string, insert: (text: string) => void): () => void {
  boxes.set(target, insert)
  return () => boxes.delete(target)
}

let recording: Recording | null = null
/** Bumped by every start and stop, so a slow start knows it was cancelled. */
let attempt = 0

async function openMicrophone(): Promise<Recording> {
  const deviceId = useStore.getState().settings.voiceMicId
  const stream = await navigator.mediaDevices.getUserMedia({
    // `ideal`, so an unplugged microphone falls back to the default one.
    audio: { channelCount: 1, noiseSuppression: true, ...(deviceId ? { deviceId: { ideal: deviceId } } : {}) }
  })
  const context = new AudioContext({ sampleRate: RATE })
  const close = (): void => {
    stream.getTracks().forEach((t) => t.stop())
    void context.close()
  }
  try {
    const url = URL.createObjectURL(new Blob([CAPTURE], { type: 'text/javascript' }))
    await context.audioWorklet.addModule(url)
    URL.revokeObjectURL(url)
  } catch (err) {
    close()
    throw err
  }
  const chunks: Float32Array[] = []
  const node = new AudioWorkletNode(context, 'capture', { numberOfOutputs: 0 })
  let samples = 0
  let peak = 0
  let sinceMeter = 0
  node.port.onmessage = (e: MessageEvent<Float32Array>) => {
    chunks.push(e.data)
    samples += e.data.length
    for (const s of e.data) peak = Math.max(peak, Math.abs(s))
    if ((sinceMeter += e.data.length) >= RATE / 12) {
      useVoice.setState({ level: Math.min(1, peak * 2.5) })
      peak = 0
      sinceMeter = 0
    }
    if (samples >= RATE * MAX_SECONDS) void stopDictation()
  }
  context.createMediaStreamSource(stream).connect(node)
  return { chunks, close }
}

export async function startDictation(terminalId: string): Promise<void> {
  if (useVoice.getState().phase !== 'idle') return
  if (!useVoice.getState().engine.model) {
    useStore.getState().setModal({ kind: 'settings', page: 'voice' })
    return
  }
  const mine = ++attempt
  useVoice.setState({ phase: 'recording', target: terminalId, level: 0, error: null })
  window.api.voice.warm()
  try {
    const opened = await openMicrophone()
    if (mine !== attempt) return opened.close()
    recording = opened
  } catch (err) {
    if (mine !== attempt) return
    const denied = err instanceof DOMException && err.name === 'NotAllowedError'
    useVoice.setState({
      phase: 'idle',
      target: null,
      error: denied
        ? 'Windows is not letting Deeproject use the microphone. Allow it under Privacy & security → Microphone.'
        : `No microphone could be opened. ${err instanceof Error ? err.message : ''}`.trim()
    })
  }
}

function finishRecording(): Float32Array {
  attempt++
  const done = recording
  recording = null
  done?.close()
  const chunks = done?.chunks ?? []
  const samples = new Float32Array(chunks.reduce((n, c) => n + c.length, 0))
  let at = 0
  for (const chunk of chunks) {
    samples.set(chunk, at)
    at += chunk.length
  }
  return samples
}

export function cancelDictation(): void {
  if (useVoice.getState().phase !== 'recording') return
  finishRecording()
  useVoice.setState({ phase: 'idle', target: null, level: 0 })
}

export async function stopDictation(): Promise<void> {
  const { phase, target } = useVoice.getState()
  if (phase !== 'recording' || !target) return
  const samples = finishRecording()
  // Under a third of a second is a slip of the finger, not speech.
  if (samples.length < RATE / 3) return useVoice.setState({ phase: 'idle', target: null, level: 0 })
  useVoice.setState({ phase: 'transcribing', level: 0 })
  const result = await window.api.voice.transcribe(samples)
  useVoice.setState({ phase: 'idle', target: null, error: result.ok ? null : (result.error ?? 'Could not transcribe that.') })
  const text = result.text.trim()
  if (!result.ok || !text) return
  const box = boxes.get(target)
  if (box) return box(text)
  // A text box that has gone away since is not a terminal to type into.
  if (!useStore.getState().terminals.some((t) => t.id === target)) return
  window.api.pty.write(target, useStore.getState().settings.voiceAutoSend ? `${text}\r` : `${text} `)
  getEntry(target)?.term.focus()
}

export function toggleDictation(terminalId: string): void {
  if (useVoice.getState().phase === 'recording') void stopDictation()
  else void startDictation(terminalId)
}
