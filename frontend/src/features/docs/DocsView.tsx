import { useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import { Check, Copy, ExternalLink, FileJson, Info, RefreshCw, Terminal } from 'lucide-react'
import { config } from '@/config'
import { apiService } from '@/services/api'
import { Badge, Button, Card, CardHeader, Skeleton, Tabs, useToast } from '@/components/ui'
import type { ServerInfoResponse } from '@/types/api'

type CodeLang = 'curl' | 'javascript' | 'python' | 'go'

const FALLBACK_SERVER_INFO: Pick<ServerInfoResponse, 'limits' | 'queue'> = {
  limits: {
    rateLimitMaxRequests: 120,
    rateLimitWindowSeconds: 60,
    maxFileSizeMb: 200,
    maxAudioDurationSeconds: 7200,
    taskLeaseTimeoutSeconds: 1800,
    maxTaskAttempts: 3,
    uploadRetentionHours: 24,
    supportedAudioFormats: [
      'aac',
      'amr',
      'flac',
      'm4a',
      'mp3',
      'mp4',
      'oga',
      'ogg',
      'opus',
      'wav',
      'webm',
      'wma',
    ],
  },
  queue: {
    mode: 'fifo',
    storage: 'postgresql',
    autoRetryOnWorkerFailure: true,
    maxAttempts: 3,
    diarizationUnavailableBehavior:
      'fail-fast (400 DIARIZATION_DISABLED / 503 DIARIZATION_UNAVAILABLE)',
  },
}

function resolveEndpointUrl(baseUrl: string, path: string): string {
  if (/^https?:\/\//i.test(path)) return path
  const normalizedPath = path.startsWith('/') ? path : `/${path}`
  return `${baseUrl}${normalizedPath}`
}

function formatDurationSeconds(seconds: number): string {
  if (seconds >= 60 && seconds % 60 === 0) {
    return `${seconds / 60} мин`
  }
  if (seconds >= 60) {
    return `${Math.round(seconds / 60)} мин`
  }
  return `${seconds} с`
}

function CodeBlock({ code, langLabel }: { code: string; langLabel: string }) {
  const toast = useToast()
  const [copied, setCopied] = useState(false)

  const handleCopy = async () => {
    try {
      await navigator.clipboard.writeText(code)
      setCopied(true)
      toast.success('Пример скопирован')
      setTimeout(() => setCopied(false), 1800)
    } catch {
      toast.error('Не удалось скопировать код')
    }
  }

  return (
    <div className="rounded-[var(--radius-sm)] border border-border bg-surface-subtle overflow-hidden">
      <div className="flex items-center justify-between px-3.5 py-2 border-b border-border bg-surface">
        <span className="text-xs font-mono text-muted-foreground inline-flex items-center gap-1.5">
          <Terminal className="w-3.5 h-3.5" aria-hidden="true" />
          {langLabel}
        </span>
        <Button
          variant="ghost"
          size="sm"
          onClick={() => void handleCopy()}
          leftIcon={
            copied ? <Check className="w-3.5 h-3.5 text-success" /> : <Copy className="w-3.5 h-3.5" />
          }
        >
          {copied ? 'Скопировано' : 'Копировать'}
        </Button>
      </div>
      <pre className="p-4 text-xs font-mono text-foreground overflow-x-auto leading-relaxed">
        <code>{code}</code>
      </pre>
    </div>
  )
}

export function DocsView() {
  const toast = useToast()
  const [lang, setLang] = useState<CodeLang>('curl')
  const [openApiCopied, setOpenApiCopied] = useState(false)
  const baseUrl = config.apiUrl.replace(/\/+$/, '')

  const serverInfoQuery = useQuery({
    queryKey: ['server', 'info'],
    queryFn: () => apiService.getServerInfo(),
    staleTime: 60_000,
    retry: 1,
  })

  const serverInfo = serverInfoQuery.data
  const limits = serverInfo?.limits ?? FALLBACK_SERVER_INFO.limits
  const queue = serverInfo?.queue ?? FALLBACK_SERVER_INFO.queue

  const swaggerUrl = resolveEndpointUrl(baseUrl, serverInfo?.endpoints.swaggerUi ?? '/api/docs')
  const openApiJsonUrl = resolveEndpointUrl(
    baseUrl,
    serverInfo?.endpoints.openapiJson ?? '/api/docs-json',
  )
  const serverInfoUrl = resolveEndpointUrl(baseUrl, serverInfo?.endpoints.info ?? '/api/v1/info')

  const handleCopyOpenApiUrl = async () => {
    try {
      await navigator.clipboard.writeText(openApiJsonUrl)
      setOpenApiCopied(true)
      toast.success('Ссылка на OpenAPI JSON скопирована')
      setTimeout(() => setOpenApiCopied(false), 1800)
    } catch {
      toast.error('Не удалось скопировать ссылку')
    }
  }

  const snippets: Record<CodeLang, { label: string; submit: string; sse: string }> = {
    curl: {
      label: 'cURL',
      submit: `# 1. Проверка возможностей кластера (модели и доступность диаризации)
curl -sS "${baseUrl}/api/v1/workers/capabilities" \\
  -H "Authorization: Bearer <API_TOKEN>"

# 2. Отправка аудиофайла (GigaAM v4 RNN-T, с пунктуацией, без диаризации)
curl -sS -X POST "${baseUrl}/api/v1/transcription/submit" \\
  -H "Authorization: Bearer <API_TOKEN>" \\
  -F "file=@call-recording.mp3" \\
  -F "model=v4_rnnt" \\
  -F "punctuationMode=basic" \\
  -F "diarizationEnabled=false"

# 3. Отправка по URL с опциональной диаризацией (JSON использует snake_case)
curl -sS -X POST "${baseUrl}/api/v1/transcription/transcribe/url" \\
  -H "Authorization: Bearer <API_TOKEN>" \\
  -H "Content-Type: application/json" \\
  -d '{
    "audio_url": "https://example.com/audio/sample.wav",
    "model": "v4_rnnt",
    "punctuation_mode": "basic",
    "diarization_enabled": true,
    "speaker_mode": "fixed_2"
  }'`,
      sse: `# Подписка на живой прогресс задачи через SSE (Bearer в заголовке, НЕ в query!)
curl -N "${baseUrl}/api/v1/transcription/task/<TASK_ID>/events" \\
  -H "Authorization: Bearer <API_TOKEN>" \\
  -H "Accept: text/event-stream"`,
    },
    javascript: {
      label: 'JavaScript (fetch)',
      submit: `const API_URL = '${baseUrl}'
const TOKEN = process.env.GIGAVOX_TOKEN

const form = new FormData()
form.append('file', audioBlob, 'call.mp3')
form.append('model', 'v4_rnnt')
form.append('punctuationMode', 'basic') // 'basic' | 'none'
form.append('diarizationEnabled', 'false')

const res = await fetch(\`\${API_URL}/api/v1/transcription/submit\`, {
  method: 'POST',
  headers: { Authorization: \`Bearer \${TOKEN}\` },
  body: form,
})
const task = await res.json()
console.log('Task created:', task.taskId)`,
      sse: `const res = await fetch(\`\${API_URL}/api/v1/transcription/task/\${task.taskId}/events\`, {
  headers: {
    Authorization: \`Bearer \${TOKEN}\`,
    Accept: 'text/event-stream',
  },
})

const reader = res.body.getReader()
const decoder = new TextDecoder()
while (true) {
  const { done, value } = await reader.read()
  if (done) break
  console.log(decoder.decode(value, { stream: true }))
}`,
    },
    python: {
      label: 'Python (requests)',
      submit: `import requests

API_URL = "${baseUrl}"
HEADERS = {"Authorization": "Bearer <API_TOKEN>"}

with open("call-recording.mp3", "rb") as audio:
    resp = requests.post(
        f"{API_URL}/api/v1/transcription/submit",
        headers=HEADERS,
        files={"file": ("call-recording.mp3", audio, "audio/mpeg")},
        data={
            "model": "v4_rnnt",
            "punctuationMode": "basic",
            "diarizationEnabled": "false",
        },
        timeout=120,
    )
resp.raise_for_status()
task_id = resp.json()["taskId"]
print("Created:", task_id)`,
      sse: `with requests.get(
    f"{API_URL}/api/v1/transcription/task/{task_id}/events",
    headers={**HEADERS, "Accept": "text/event-stream"},
    stream=True,
    timeout=300,
) as stream:
    for line in stream.iter_lines(decode_unicode=True):
        if line and line.startswith("data:"):
            print("Event:", line[5:].strip())`,
    },
    go: {
      label: 'Go (net/http)',
      submit: `package main

import (
\t"bytes"
\t"encoding/json"
\t"fmt"
\t"net/http"
)

func main() {
\tbody, _ := json.Marshal(map[string]any{
\t\t"audio_url":           "https://example.com/audio/sample.wav",
\t\t"model":               "v4_rnnt",
\t\t"punctuation_mode":    "basic",
\t\t"diarization_enabled": false,
\t})
\treq, _ := http.NewRequest(http.MethodPost, "${baseUrl}/api/v1/transcription/transcribe/url", bytes.NewReader(body))
\treq.Header.Set("Authorization", "Bearer <API_TOKEN>")
\treq.Header.Set("Content-Type", "application/json")

\tresp, err := http.DefaultClient.Do(req)
\tif err != nil {
\t\tpanic(err)
\t}
\tdefer resp.Body.Close()
\tfmt.Println("Status:", resp.Status)
}`,
      sse: `req, _ := http.NewRequest(http.MethodGet, "${baseUrl}/api/v1/transcription/task/<TASK_ID>/events", nil)
req.Header.Set("Authorization", "Bearer <API_TOKEN>")
req.Header.Set("Accept", "text/event-stream")

resp, err := http.DefaultClient.Do(req)
if err != nil {
\tpanic(err)
}
defer resp.Body.Close()
// Читайте построчно через bufio.Scanner(resp.Body)`,
    },
  }

  const current = snippets[lang]

  const endpoints = [
    { method: 'GET', path: '/api/health', desc: 'Состояние API, БД PostgreSQL, онлайн-воркеров и диаризации' },
    { method: 'GET', path: '/api/v1/info', desc: 'Публичные лимиты, форматы, возможности кластера и подсказки интеграции' },
    { method: 'GET', path: '/api/docs-json', desc: 'Машиночитаемая OpenAPI 3 схема для генерации клиентов и AI-агентов' },
    { method: 'GET', path: '/api/v1/workers/capabilities', desc: 'Доступные модели (v4_rnnt/v4_ctc), слоты и статус диаризации' },
    { method: 'POST', path: '/api/v1/transcription/submit', desc: 'Отправка аудиофайла (multipart/form-data) в очередь' },
    { method: 'POST', path: '/api/v1/transcription/transcribe/url', desc: 'Отправка публичного URL аудиофайла (JSON)' },
    { method: 'GET', path: '/api/v1/transcription/task/:taskId', desc: 'Статус, текст, сегменты с таймкодами и TaskEvent' },
    { method: 'GET', path: '/api/v1/transcription/task/:taskId/events', desc: 'SSE-поток прогресса конкретной задачи (Bearer Auth)' },
    { method: 'POST', path: '/api/v1/transcription/task/:taskId/retry', desc: 'Повторный запуск FAILED-задачи при наличии аудио' },
  ]

  const limitMetrics = [
    {
      label: 'Rate-limit',
      value: `${limits.rateLimitMaxRequests} запр. / ${limits.rateLimitWindowSeconds} с`,
    },
    {
      label: 'Макс. файл',
      value: `${limits.maxFileSizeMb} МБ`,
    },
    {
      label: 'Макс. длительность',
      value: formatDurationSeconds(limits.maxAudioDurationSeconds),
    },
    {
      label: 'Таймаут задачи',
      value: formatDurationSeconds(limits.taskLeaseTimeoutSeconds),
    },
    {
      label: 'Повторы',
      value: String(limits.maxTaskAttempts),
    },
    {
      label: 'Очередь',
      value: `${queue.mode.toUpperCase()} / ${
        queue.storage.toLowerCase() === 'postgresql' ? 'PostgreSQL' : queue.storage.toUpperCase()
      }`,
    },
  ]

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div className="min-w-0">
          <h1 className="text-2xl font-semibold tracking-[-0.02em] text-foreground">
            Документация API
          </h1>
          <p className="text-sm text-muted-foreground mt-1">
            Интеграция с GigaAM v4, настройка пунктуации, опциональной диаризации и SSE-стриминга
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <div className="inline-flex items-center">
            <a
              href={openApiJsonUrl}
              target="_blank"
              rel="noopener noreferrer"
              className="inline-flex items-center gap-1.5 px-3 h-9 rounded-l-[var(--radius-sm)] border border-border bg-surface text-xs font-medium text-foreground hover:border-border-strong hover:bg-surface-raised transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-background focus-visible:z-10 whitespace-nowrap"
            >
              <FileJson className="w-3.5 h-3.5 text-muted-foreground shrink-0" aria-hidden="true" />
              OpenAPI JSON
              <ExternalLink className="w-3 h-3 text-muted-foreground shrink-0" aria-hidden="true" />
            </a>
            <button
              type="button"
              onClick={() => void handleCopyOpenApiUrl()}
              aria-label="Скопировать ссылку на OpenAPI JSON"
              title="Скопировать ссылку на OpenAPI JSON"
              className="inline-flex items-center justify-center w-9 h-9 -ml-px rounded-r-[var(--radius-sm)] border border-border bg-surface text-muted-foreground hover:text-foreground hover:border-border-strong hover:bg-surface-raised transition-colors cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-background focus-visible:z-10"
            >
              {openApiCopied ? (
                <Check className="w-3.5 h-3.5 text-success" aria-hidden="true" />
              ) : (
                <Copy className="w-3.5 h-3.5" aria-hidden="true" />
              )}
            </button>
          </div>

          <a
            href={serverInfoUrl}
            target="_blank"
            rel="noopener noreferrer"
            className="inline-flex items-center gap-1.5 px-3 h-9 rounded-[var(--radius-sm)] border border-border bg-surface text-xs font-mono font-medium text-foreground hover:border-border-strong hover:bg-surface-raised transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-background whitespace-nowrap"
          >
            GET /api/v1/info
            <ExternalLink className="w-3 h-3 text-muted-foreground shrink-0" aria-hidden="true" />
          </a>

          <a
            href={swaggerUrl}
            target="_blank"
            rel="noopener noreferrer"
            className="inline-flex items-center gap-1.5 px-3.5 h-9 rounded-[var(--radius-sm)] border border-border bg-surface text-xs font-medium text-foreground hover:border-border-strong hover:bg-surface-raised transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-background whitespace-nowrap"
          >
            Открыть Swagger UI
            <ExternalLink className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
          </a>
        </div>
      </div>

      {/* Server limits and capabilities */}
      <Card>
        <CardHeader
          title="Лимиты и возможности сервера"
          description={
            serverInfo
              ? `${serverInfo.service.name} v${serverInfo.service.version} · ${serverInfo.service.engine}`
              : 'Актуальные ограничения API, очередь и поддерживаемые форматы'
          }
          action={
            serverInfo ? (
              <Badge
                variant={serverInfo.cluster.onlineWorkers > 0 ? 'success' : 'warning'}
                dot
                className="tabular-nums"
              >
                {serverInfo.cluster.onlineWorkers} ворк. · {serverInfo.cluster.availableSlots}/
                {serverInfo.cluster.totalSlots} слотов
              </Badge>
            ) : serverInfoQuery.isError ? (
              <Badge variant="warning">По умолчанию</Badge>
            ) : null
          }
        />

        {serverInfoQuery.isPending ? (
          <div className="space-y-3" aria-label="Загрузка лимитов сервера">
            <div className="grid grid-cols-2 sm:grid-cols-3 xl:grid-cols-6 gap-2.5">
              {Array.from({ length: 6 }).map((_, idx) => (
                <div
                  key={idx}
                  className="rounded-[var(--radius-sm)] bg-surface-subtle px-3 py-2.5 space-y-2"
                >
                  <Skeleton className="h-3.5 w-20" />
                  <Skeleton className="h-4 w-24" />
                </div>
              ))}
            </div>
            <Skeleton className="h-7 w-full" />
            <Skeleton className="h-12 w-full" />
          </div>
        ) : (
          <div className="space-y-3">
            {serverInfoQuery.isError && (
              <div
                role="status"
                aria-live="polite"
                className="rounded-[var(--radius-sm)] bg-warning-soft px-3 py-2 flex flex-wrap items-center justify-between gap-2 text-xs text-warning"
              >
                <span>
                  Не удалось загрузить данные с{' '}
                  <code className="font-mono">/api/v1/info</code> — показаны стандартные лимиты.
                </span>
                <Button
                  variant="ghost"
                  size="sm"
                  onClick={() => void serverInfoQuery.refetch()}
                  loading={serverInfoQuery.isFetching}
                  leftIcon={<RefreshCw className="w-3.5 h-3.5" aria-hidden="true" />}
                  className="h-7 px-2.5 text-warning hover:text-warning"
                >
                  Повторить
                </Button>
              </div>
            )}

            <div className="grid grid-cols-2 sm:grid-cols-3 xl:grid-cols-6 gap-2.5">
              {limitMetrics.map((metric) => (
                <div
                  key={metric.label}
                  className="rounded-[var(--radius-sm)] bg-surface-subtle px-3 py-2.5 min-w-0"
                >
                  <div className="text-xs text-muted-foreground truncate">{metric.label}</div>
                  <div
                    title={metric.value}
                    className="text-sm font-semibold text-foreground tabular-nums mt-0.5 truncate"
                  >
                    {metric.value}
                  </div>
                </div>
              ))}
            </div>

            <div className="pt-3 border-t border-border flex flex-wrap items-center gap-1.5 min-w-0">
              <span className="text-xs text-muted-foreground mr-1">Поддерживаемые форматы:</span>
              {limits.supportedAudioFormats.map((fmt) => (
                <span
                  key={fmt}
                  className="px-2 py-0.5 rounded-[var(--radius-sm)] bg-surface-subtle text-xs font-mono text-foreground"
                >
                  {fmt}
                </span>
              ))}
            </div>

            <div className="rounded-[var(--radius-sm)] bg-surface-subtle px-3.5 py-2.5 flex items-start gap-2.5 text-xs text-muted-foreground leading-relaxed">
              <Info className="w-4 h-4 text-primary shrink-0 mt-0.5" aria-hidden="true" />
              <p className="min-w-0 break-words">
                Для автоматической интеграции и AI-агентов используйте публичный{' '}
                <code className="font-mono text-foreground">GET /api/v1/info</code> (лимиты,
                доступные модели и слоты без авторизации) и OpenAPI 3 схему{' '}
                <code className="font-mono text-foreground">/api/docs-json</code>. Авторизация
                запросов — только через заголовок{' '}
                <code className="font-mono text-foreground">Authorization: Bearer &lt;API_TOKEN&gt;</code>.
              </p>
            </div>
          </div>
        )}
      </Card>

      {/* Key parameters */}
      <Card>
        <CardHeader
          title="Параметры транскрибации GigaAM v4"
          description="Актуальный контракт для CPU-воркера Sherpa-ONNX"
        />

        {/* Mobile parameter cards */}
        <div className="sm:hidden divide-y divide-border">
          {[
            {
              name: 'model',
              def: 'v4_rnnt',
              primary: true,
              desc: (
                <>
                  <code className="font-mono text-foreground">v4_rnnt</code> (рекомендуется) или{' '}
                  <code className="font-mono text-foreground">v4_ctc</code>. Устаревшие алиасы{' '}
                  <code className="font-mono">v3_*</code>/<code className="font-mono">v2_*</code>{' '}
                  автоматически мапятся на <code className="font-mono">v4_rnnt</code>.
                </>
              ),
            },
            {
              name: 'punctuationMode',
              def: 'basic',
              primary: true,
              desc: (
                <>
                  <code className="font-mono text-foreground">basic</code> /{' '}
                  <code className="font-mono text-foreground">e2e</code> — текст с пунктуацией;{' '}
                  <code className="font-mono text-foreground">none</code> — сырой текст без знаков
                  препинания (<code className="font-mono">raw_text</code>).
                </>
              ),
            },
            {
              name: 'diarizationEnabled',
              def: 'false',
              primary: false,
              desc: (
                <>
                  Опционально. Возвращает{' '}
                  <code className="font-mono">400 DIARIZATION_DISABLED</code> при отключении на
                  сервере или <code className="font-mono">503 DIARIZATION_UNAVAILABLE</code> если
                  нет подходящего онлайн-воркера.
                </>
              ),
            },
            {
              name: 'speakerMode',
              def: 'fixed_2',
              primary: false,
              desc: (
                <>
                  <code className="font-mono text-foreground">fixed_2</code> (диалог из 2 спикеров)
                  или <code className="font-mono text-foreground">auto</code> (с опциональным{' '}
                  <code className="font-mono">maxSpeakers</code>).
                </>
              ),
            },
          ].map((param) => (
            <div key={param.name} className="py-3 first:pt-0 last:pb-0 space-y-1.5 min-w-0">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <code className="text-xs font-mono font-semibold text-foreground">{param.name}</code>
                <Badge variant={param.primary ? 'primary' : 'neutral'}>{param.def}</Badge>
              </div>
              <p className="text-xs text-muted-foreground leading-relaxed break-words">
                {param.desc}
              </p>
            </div>
          ))}
        </div>

        {/* Desktop parameter table */}
        <div className="hidden sm:block overflow-x-auto">
          <table className="w-full text-left border-collapse text-sm">
            <thead>
              <tr className="border-b border-border text-xs text-muted-foreground">
                <th className="py-2 pr-4 whitespace-nowrap">Параметр</th>
                <th className="py-2 pr-4 whitespace-nowrap">По умолчанию</th>
                <th className="py-2">Описание</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-border text-xs">
              <tr>
                <td className="py-2.5 pr-4 font-mono text-foreground whitespace-nowrap">model</td>
                <td className="py-2.5 pr-4 font-mono text-primary whitespace-nowrap">v4_rnnt</td>
                <td className="py-2.5 text-muted-foreground">
                  <code className="font-mono text-foreground">v4_rnnt</code> (рекомендуется) или{' '}
                  <code className="font-mono text-foreground">v4_ctc</code>. Устаревшие алиасы{' '}
                  <code className="font-mono">v3_*</code>/<code className="font-mono">v2_*</code>{' '}
                  автоматически мапятся на <code className="font-mono">v4_rnnt</code>.
                </td>
              </tr>
              <tr>
                <td className="py-2.5 pr-4 font-mono text-foreground whitespace-nowrap">
                  punctuationMode
                </td>
                <td className="py-2.5 pr-4 font-mono text-primary whitespace-nowrap">basic</td>
                <td className="py-2.5 text-muted-foreground">
                  <code className="font-mono text-foreground">basic</code> /{' '}
                  <code className="font-mono text-foreground">e2e</code> — текст с пунктуацией;{' '}
                  <code className="font-mono text-foreground">none</code> — сырой текст без знаков
                  препинания (<code className="font-mono">raw_text</code>).
                </td>
              </tr>
              <tr>
                <td className="py-2.5 pr-4 font-mono text-foreground whitespace-nowrap">
                  diarizationEnabled
                </td>
                <td className="py-2.5 pr-4 font-mono text-muted-foreground whitespace-nowrap">
                  false
                </td>
                <td className="py-2.5 text-muted-foreground">
                  Опционально. Возвращает{' '}
                  <code className="font-mono">400 DIARIZATION_DISABLED</code> при отключении на
                  сервере или <code className="font-mono">503 DIARIZATION_UNAVAILABLE</code> если
                  нет подходящего онлайн-воркера.
                </td>
              </tr>
              <tr>
                <td className="py-2.5 pr-4 font-mono text-foreground whitespace-nowrap">
                  speakerMode
                </td>
                <td className="py-2.5 pr-4 font-mono text-muted-foreground whitespace-nowrap">
                  fixed_2
                </td>
                <td className="py-2.5 text-muted-foreground">
                  <code className="font-mono text-foreground">fixed_2</code> (диалог из 2 спикеров)
                  или <code className="font-mono text-foreground">auto</code> (с опциональным{' '}
                  <code className="font-mono">maxSpeakers</code>).
                </td>
              </tr>
            </tbody>
          </table>
        </div>
      </Card>

      {/* Code examples */}
      <Card className="space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h2 className="text-base font-semibold tracking-[-0.015em] text-foreground">
              Примеры интеграции
            </h2>
            <p className="text-xs text-muted-foreground mt-0.5">
              Базовый URL: <code className="font-mono text-foreground">{baseUrl}</code>
            </p>
          </div>

          <Tabs
            ariaLabel="Язык примеров кода"
            value={lang}
            onChange={setLang}
            items={[
              { id: 'curl', label: 'cURL' },
              { id: 'javascript', label: 'JavaScript' },
              { id: 'python', label: 'Python' },
              { id: 'go', label: 'Go' },
            ]}
          />
        </div>

        <div className="space-y-4">
          <CodeBlock code={current.submit} langLabel={`${current.label} — Отправка задачи`} />
          <CodeBlock code={current.sse} langLabel={`${current.label} — SSE прогресс (Bearer Auth)`} />
        </div>
      </Card>

      {/* Endpoints reference */}
      <Card>
        <CardHeader title="Основные эндпоинты REST & SSE" />
        <div className="divide-y divide-border">
          {endpoints.map((ep) => (
            <div
              key={ep.path}
              className="py-2.5 flex flex-col sm:flex-row sm:items-center justify-between gap-2 text-xs"
            >
              <div className="flex items-center gap-2.5 min-w-0">
                <Badge variant={ep.method === 'POST' ? 'primary' : 'info'}>{ep.method}</Badge>
                <code className="font-mono text-foreground truncate">{ep.path}</code>
              </div>
              <span className="text-muted-foreground">{ep.desc}</span>
            </div>
          ))}
        </div>
      </Card>
    </div>
  )
}
