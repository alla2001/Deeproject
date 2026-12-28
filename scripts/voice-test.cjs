/**
 * Runs the speech engine on a 16 kHz mono 16-bit WAV and prints what it heard.
 *
 *   node scripts/voice-test.cjs <file.wav> [modelDir]
 */
const { readFileSync, mkdtempSync } = require('node:fs')
const { join, resolve } = require('node:path')
const esbuild = require('esbuild')

async function main() {
  const wav = readFileSync(process.argv[2])
  const model =
    process.argv[3] ??
    join(process.env.APPDATA, 'com.pais.handy', 'models', 'parakeet-tdt-0.6b-v3-int8')
  const out = join(resolve(__dirname, '..'), 'node_modules', '.cache', 'voice-test.cjs')
  await esbuild.build({
    entryPoints: [join(__dirname, '..', 'src', 'main', 'voice', 'parakeet.ts')],
    bundle: true, platform: 'node', format: 'cjs', external: ['onnxruntime-node'], outfile: out
  })
  const { loadRecognizer } = require(out)
  const at = wav.indexOf('data', 12, 'latin1')
  const pcm = new Int16Array(wav.buffer.slice(wav.byteOffset + at + 8))
  const samples = Float32Array.from(pcm, (v) => v / 32768)
  let t = Date.now()
  const engine = await loadRecognizer(model, 4)
  console.log(`loaded in ${Date.now() - t} ms`)
  t = Date.now()
  const text = await engine.transcribe(samples)
  console.log(`${(samples.length / 16000).toFixed(1)} s of audio in ${Date.now() - t} ms\n${text}`)
}
// The model's thread pool outlives the work, so the process has to be ended.
main().then(() => process.exit(0), (e) => { console.error(e); process.exit(1) })
