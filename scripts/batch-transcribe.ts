import 'dotenv/config'
import axios from 'axios'
import FormData from 'form-data'
import fs from 'fs'
import path from 'path'

const API_URL = process.env.API_URL || 'http://localhost:3000/api/v1'
const API_TOKEN = process.env.API_TOKEN || ''
const AUDIO_DIR = process.env.AUDIO_DIR || path.resolve(__dirname, '..', 'test_audio')
const MODEL = process.env.MODEL || 'v4_rnnt'
const PUNCTUATION_MODE = process.env.PUNCTUATION_MODE || 'basic'
const SPEAKER_MODE = process.env.SPEAKER_MODE || 'fixed_2'
const POLL_INTERVAL_MS = 3000
const SUBMIT_CONCURRENCY = Number(process.env.SUBMIT_CONCURRENCY) || 5

const AUDIO_EXTENSIONS = new Set([
  '.wav', '.mp3', '.flac', '.ogg', '.opus', '.m4a', '.aac', '.wma', '.webm',
])

interface TaskResult {
  taskId: string
  fileName: string
  durationSeconds: number | null
  processingTime: number | null
  status: string
  errorMessage?: string
}

type Mode = 'seq' | 'par'

function getErrorMessage(err: unknown): string {
  if (axios.isAxiosError(err)) {
    const data = err.response?.data as { message?: string; code?: string } | undefined
    if (data?.message) {
      return data.code ? `${data.code}: ${data.message}` : data.message
    }
    return err.message
  }
  if (err instanceof Error) return err.message
  return String(err)
}

async function submitTask(filePath: string, diarization: boolean): Promise<string> {
  const form = new FormData()
  form.append('file', fs.createReadStream(filePath))
  form.append('model', MODEL)
  form.append('punctuationMode', PUNCTUATION_MODE)
  if (diarization) {
    form.append('diarizationEnabled', 'true')
    form.append('speakerMode', SPEAKER_MODE)
  }

  const res = await axios.post(`${API_URL}/transcription/submit`, form, {
    headers: { ...form.getHeaders(), Authorization: `Bearer ${API_TOKEN}` },
    maxContentLength: Infinity,
    maxBodyLength: Infinity,
  })

  return res.data.taskId
}

async function waitForTask(taskId: string): Promise<TaskResult> {
  while (true) {
    const res = await axios.get(`${API_URL}/transcription/task/${taskId}`, {
      headers: { Authorization: `Bearer ${API_TOKEN}` },
    })
    const { status, durationSeconds, processingTime, errorMessage } = res.data

    if (status === 'COMPLETED') {
      return { taskId, fileName: '', durationSeconds, processingTime, status }
    }
    if (status === 'FAILED') {
      return { taskId, fileName: '', durationSeconds: null, processingTime: null, status, errorMessage }
    }

    await new Promise((r) => setTimeout(r, POLL_INTERVAL_MS))
  }
}

function formatSeconds(sec: number): string {
  const h = Math.floor(sec / 3600)
  const m = Math.floor((sec % 3600) / 60)
  const s = (sec % 60).toFixed(1)
  if (h > 0) return `${h}ч ${m}м ${s}с`
  if (m > 0) return `${m}м ${s}с`
  return `${s}с`
}

async function runSequential(files: string[], diarization: boolean): Promise<TaskResult[]> {
  const results: TaskResult[] = []

  for (let i = 0; i < files.length; i++) {
    const file = files[i]
    const filePath = path.join(AUDIO_DIR, file)
    const fileSize = (fs.statSync(filePath).size / 1024 / 1024).toFixed(2)

    console.log(`[${i + 1}/${files.length}] Отправка: ${file} (${fileSize} МБ)`)

    try {
      const taskId = await submitTask(filePath, diarization)
      console.log(`  → Задача ${taskId}, ожидание завершения...`)

      const result = await waitForTask(taskId)
      result.fileName = file
      results.push(result)

      if (result.status === 'COMPLETED') {
        console.log(`  ✓ Готово | Длительность: ${formatSeconds(result.durationSeconds ?? 0)} | Обработка: ${formatSeconds(result.processingTime ?? 0)}`)
      } else {
        console.log(`  ✗ Ошибка: ${result.errorMessage}`)
      }
    } catch (err: unknown) {
      const message = getErrorMessage(err)
      console.error(`  ✗ Ошибка запроса: ${message}`)
      results.push({ taskId: '', fileName: file, durationSeconds: null, processingTime: null, status: 'FAILED', errorMessage: message })
    }
  }

  return results
}

async function runParallel(files: string[], diarization: boolean): Promise<TaskResult[]> {
  const results: TaskResult[] = []

  // Фаза 1: отправка всех файлов (с ограничением параллельности)
  const submitMap = new Map<string, string>()

  console.log(`Отправка ${files.length} файлов (параллелизм: ${SUBMIT_CONCURRENCY})...\n`)

  for (let i = 0; i < files.length; i += SUBMIT_CONCURRENCY) {
    const batch = files.slice(i, i + SUBMIT_CONCURRENCY)
    const batchPromises = batch.map(async (file) => {
      const filePath = path.join(AUDIO_DIR, file)
      const fileSize = (fs.statSync(filePath).size / 1024 / 1024).toFixed(2)
      try {
        const taskId = await submitTask(filePath, diarization)
        console.log(`  ✓ Отправлен: ${file} (${fileSize} МБ) → ${taskId}`)
        return { file, taskId }
      } catch (err: unknown) {
        const message = getErrorMessage(err)
        console.error(`  ✗ Ошибка отправки: ${file} — ${message}`)
        results.push({ taskId: '', fileName: file, durationSeconds: null, processingTime: null, status: 'FAILED', errorMessage: message })
        return null
      }
    })

    const batchResults = await Promise.all(batchPromises)
    for (const r of batchResults) {
      if (r) submitMap.set(r.file, r.taskId)
    }
  }

  if (submitMap.size === 0) return results

  console.log(`\nВсе файлы отправлены (${submitMap.size}/${files.length}). Ожидание результатов...\n`)

  // Фаза 2: поллинг всех задач параллельно
  const pollPromises = Array.from(submitMap.entries()).map(
    async ([file, taskId]) => {
      try {
        const result = await waitForTask(taskId)
        result.fileName = file
        if (result.status === 'COMPLETED') {
          console.log(`  ✓ ${file} | Длительность: ${formatSeconds(result.durationSeconds ?? 0)} | Обработка: ${formatSeconds(result.processingTime ?? 0)}`)
        } else {
          console.log(`  ✗ ${file}: ${result.errorMessage}`)
        }
        return result
      } catch (err: unknown) {
        const message = getErrorMessage(err)
        console.error(`  ✗ ${file}: ошибка поллинга — ${message}`)
        return { taskId, fileName: file, durationSeconds: null, processingTime: null, status: 'FAILED', errorMessage: message } as TaskResult
      }
    },
  )

  const pollResults = await Promise.all(pollPromises)
  results.push(...pollResults)

  return results
}

function printSummary(results: TaskResult[], scriptTimeSec: number) {
  const completed = results.filter((r) => r.status === 'COMPLETED')
  const failed = results.filter((r) => r.status === 'FAILED')
  const totalDuration = completed.reduce((sum, r) => sum + (r.durationSeconds ?? 0), 0)
  const totalProcessing = completed.reduce((sum, r) => sum + (r.processingTime ?? 0), 0)

  console.log('\n════════════════════════════════════════')
  console.log('           ИТОГИ ТЕСТИРОВАНИЯ           ')
  console.log('════════════════════════════════════════')
  console.log(`  Файлов отправлено       : ${results.length}`)
  console.log(`  Успешно                 : ${completed.length}`)
  console.log(`  С ошибками              : ${failed.length}`)
  console.log('────────────────────────────────────────')
  console.log(`  Общая длительность аудио      : ${formatSeconds(totalDuration)}`)
  console.log(`  Суммарное время обработки (seq): ${formatSeconds(totalProcessing)}`)
  console.log(`  Реальное время (wall-clock)    : ${formatSeconds(scriptTimeSec)}`)
  console.log('════════════════════════════════════════\n')

  if (totalDuration > 0) {
    const rtfSeq = totalProcessing / totalDuration
    const rtfParallel = scriptTimeSec / totalDuration
    console.log(`  RTF (одной задачи)             : ${rtfSeq.toFixed(3)}`)
    console.log(`  RTF (параллельный)             : ${rtfParallel.toFixed(3)}`)
    console.log(`  Пропускная способность          : ${(totalDuration / scriptTimeSec).toFixed(1)}x реального времени\n`)
  }

  if (failed.length > 0) {
    console.log('  Ошибки:')
    for (const f of failed) {
      console.log(`    - ${f.fileName}: ${f.errorMessage}`)
    }
    console.log()
  }
}

async function main() {
  const modeArg = process.argv[2] as Mode
  const diaArg = process.argv[3]

  if (!modeArg || !['seq', 'par'].includes(modeArg) || !diaArg || !['with', 'without'].includes(diaArg)) {
    console.error('Использование: npm run batch-transcribe -- <seq|par> <with|without>')
    console.error('  seq     — последовательная отправка (один за другим)')
    console.error('  par     — параллельная отправка (все разом, нагрузочный тест)')
    console.error('  with    — транскрибация с диаризацией (требует DIARIZATION_FEATURE_ENABLED=true и capable воркер)')
    console.error('  without — транскрибация без диаризации (режим CPU-only по умолчанию)')
    process.exit(1)
  }

  if (!API_TOKEN) {
    console.error('Укажите API_TOKEN в .env файле')
    process.exit(1)
  }

  const diarization = diaArg === 'with'

  console.log(`\nРежим: ${modeArg === 'seq' ? 'Последовательный' : 'Параллельный (нагрузочный тест)'}`)
  console.log(`Диаризация: ${diarization ? `Включена (${SPEAKER_MODE})` : 'Выключена'}`)
  console.log(`Модель: ${MODEL} (пунктуация: ${PUNCTUATION_MODE})`)
  console.log(`API: ${API_URL}`)
  console.log(`Папка с аудио: ${AUDIO_DIR}`)
  if (modeArg === 'par') {
    console.log(`Параллелизм отправки: ${SUBMIT_CONCURRENCY}`)
  }
  console.log()

  if (!fs.existsSync(AUDIO_DIR)) {
    console.error(`Папка "${AUDIO_DIR}" не найдена`)
    process.exit(1)
  }

  const files = fs
    .readdirSync(AUDIO_DIR)
    .filter((f) => AUDIO_EXTENSIONS.has(path.extname(f).toLowerCase()))
    .sort()

  if (files.length === 0) {
    console.error('Аудиофайлы не найдены в указанной папке')
    process.exit(1)
  }

  console.log(`Найдено файлов: ${files.length}\n`)

  const scriptStart = Date.now()
  const results = modeArg === 'seq'
    ? await runSequential(files, diarization)
    : await runParallel(files, diarization)
  const scriptTimeSec = (Date.now() - scriptStart) / 1000

  printSummary(results, scriptTimeSec)
}

main().catch((err: unknown) => {
  console.error('Фатальная ошибка:', getErrorMessage(err))
  process.exit(1)
})
