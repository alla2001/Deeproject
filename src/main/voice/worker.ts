import { loadRecognizer, type Recognizer } from './parakeet'

/** Runs in a process of its own, so the model never stalls the terminals. */
type Request = { dir: string; threads: number } | { id: number; samples: Float32Array }

let recognizer: Promise<Recognizer> | null = null

process.parentPort.on('message', (event) => {
  const request = event.data as Request
  if ('dir' in request) {
    recognizer = loadRecognizer(request.dir, request.threads)
    recognizer.catch(() => {
      // Reported by the first transcription, which awaits the same promise.
    })
    return
  }
  void (async () => {
    try {
      const text = await (await recognizer!).transcribe(request.samples)
      process.parentPort.postMessage({ id: request.id, text })
    } catch (err) {
      process.parentPort.postMessage({ id: request.id, error: err instanceof Error ? err.message : String(err) })
    }
  })()
})
