import { useState } from 'react'
import { config } from '@/config'

const BASE = config.apiUrl

interface CodeBlockProps {
  title: string
  lang: string
  children: string
}

const CodeBlock = ({ title, lang, children }: CodeBlockProps) => {
  const [copied, setCopied] = useState(false)
  const copy = () => {
    navigator.clipboard.writeText(children)
    setCopied(true)
    setTimeout(() => setCopied(false), 1500)
  }
  return (
    <div className="rounded-lg border border-gray-800 overflow-hidden">
      <div className="flex items-center justify-between bg-gray-800/60 px-4 py-2">
        <span className="text-xs font-medium text-gray-400">{title}</span>
        <div className="flex items-center gap-2">
          <span className="text-[10px] uppercase tracking-wider text-gray-500">{lang}</span>
          <button
            type="button"
            onClick={copy}
            className={`text-xs rounded px-2 py-0.5 transition-colors ${copied ? 'text-emerald-400' : 'text-gray-500 hover:text-gray-300'}`}
          >
            {copied ? 'Скопировано' : 'Копировать'}
          </button>
        </div>
      </div>
      <pre className="overflow-x-auto p-4 text-[13px] leading-relaxed text-gray-300 bg-gray-900/50">
        <code>{children}</code>
      </pre>
    </div>
  )
}

const Badge = ({ method, color }: { method: string; color: string }) => (
  <span className={`inline-block rounded px-2 py-0.5 text-[11px] font-bold tracking-wide uppercase ${color}`}>
    {method}
  </span>
)

const POST_COLOR = 'bg-emerald-500/20 text-emerald-400'
const GET_COLOR = 'bg-sky-500/20 text-sky-400'

const StatusBadge = ({ status, desc }: { status: string; desc: string }) => {
  const colors: Record<string, string> = {
    PENDING: 'bg-yellow-500/20 text-yellow-400 border-yellow-500/30',
    PROCESSING: 'bg-blue-500/20 text-blue-400 border-blue-500/30',
    COMPLETED: 'bg-emerald-500/20 text-emerald-400 border-emerald-500/30',
    FAILED: 'bg-red-500/20 text-red-400 border-red-500/30',
  }
  return (
    <div className={`rounded-lg border p-3 ${colors[status] ?? 'border-gray-700'}`}>
      <span className="font-mono text-sm font-semibold">{status}</span>
      <p className="mt-1 text-xs text-gray-400">{desc}</p>
    </div>
  )
}

const SectionTitle = ({ id, children }: { id: string; children: React.ReactNode }) => (
  <h2 id={id} className="text-xl font-semibold text-gray-100 mt-12 mb-4 scroll-mt-24 flex items-center gap-2">
    <a href={`#${id}`} className="text-gray-600 hover:text-indigo-400 transition-colors">#</a>
    {children}
  </h2>
)

const ParamRow = ({ name, type, required, children }: { name: string; type: string; required?: boolean; children: React.ReactNode }) => (
  <tr className="border-b border-gray-800/60">
    <td className="py-2 pr-3 align-top">
      <code className="text-indigo-400 text-sm">{name}</code>
      {required && <span className="ml-1 text-[10px] text-red-400">*</span>}
    </td>
    <td className="py-2 pr-3 align-top text-xs text-gray-500 whitespace-nowrap">{type}</td>
    <td className="py-2 text-sm text-gray-400">{children}</td>
  </tr>
)

export const DocsPage = () => {
  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-2xl font-bold text-gray-100">Документация API</h1>
        <p className="mt-2 text-sm text-gray-400">
          Описание эндпоинтов, флоу очереди и примеры запросов для интеграции с сервисом транскрибации.
        </p>
        <p className="mt-1 text-xs text-gray-600">
          Base URL: <code className="text-gray-400">{BASE}</code>
        </p>
      </div>

      {/* Quick nav */}
      <nav className="rounded-lg border border-gray-800 bg-gray-900/50 p-4">
        <p className="text-xs font-medium uppercase tracking-wider text-gray-500 mb-2">Содержание</p>
        <ul className="grid gap-1 sm:grid-cols-2 text-sm">
          {[
            ['flow', 'Флоу очереди'],
            ['statuses', 'Статусы задач'],
            ['auth-login', 'Авторизация'],
            ['submit', 'Создание задачи'],
            ['task-status', 'Получение статуса'],
            ['history', 'История задач'],
            ['stats', 'Статистика'],
            ['legacy', 'Совместимость (snake_case)'],
            ['models', 'Справочник моделей'],
          ].map(([id, label]) => (
            <li key={id}>
              <a href={`#${id}`} className="text-gray-400 hover:text-indigo-400 transition-colors">
                {label}
              </a>
            </li>
          ))}
        </ul>
      </nav>

      {/* ── Flow ── */}
      <SectionTitle id="flow">Флоу очереди</SectionTitle>

      <div className="rounded-lg border border-gray-800 bg-gray-900/50 p-5 space-y-4 text-sm text-gray-300">
        <p>
          Сервис работает по асинхронной модели с очередью задач. Клиент отправляет
          аудио (файл или ссылку) и получает <code className="text-indigo-400">taskId</code>.
          Далее задача проходит несколько стадий:
        </p>

        <ol className="space-y-3">
          {[
            {
              step: '1. Создание',
              desc: 'Клиент вызывает POST /api/v1/transcription/submit. Задача сохраняется со статусом PENDING и попадает в очередь.',
            },
            {
              step: '2. Назначение воркеру',
              desc: 'Планировщик на бэкенде (каждые ~30 сек) ищет задачи PENDING и свободный воркер. Найдя пару — отправляет задачу воркеру через WebSocket (task_offer). Статус переходит в PROCESSING.',
            },
            {
              step: '3. Транскрибация',
              desc: 'Воркер выполняет распознавание речи моделью GigaAM v4. В процессе передаёт прогресс (task_progress). Аренда задачи — до 10 минут; если воркер не отвечает — задача возвращается в очередь.',
            },
            {
              step: '4. Результат',
              desc: 'Воркер отправляет результат (task_result) или ошибку (task_failed). Статус переходит в COMPLETED или FAILED. Задача может быть повторена до 3 раз.',
            },
            {
              step: '5. Получение клиентом',
              desc: 'Клиент опрашивает GET /api/v1/transcription/task/:taskId (polling) до получения финального статуса. В ответе — текст, время обработки, результат диаризации и т.д.',
            },
          ].map(({ step, desc }) => (
            <li key={step} className="flex gap-3">
              <span className="shrink-0 font-semibold text-indigo-400 w-32">{step}</span>
              <span className="text-gray-400">{desc}</span>
            </li>
          ))}
        </ol>

        <div className="rounded-lg border border-gray-700/50 bg-gray-800/30 p-4 mt-2">
          <p className="text-xs font-medium text-gray-500 mb-2">Схема</p>
          <pre className="text-xs text-gray-400 overflow-x-auto leading-relaxed">{`Клиент ──POST /submit──▶ API (PENDING)
                              │
                    Планировщик (30 сек)
                              │
                   ┌──────────▼──────────┐
                   │   Свободный воркер   │
                   │  WebSocket task_offer │
                   └──────────┬──────────┘
                              │
                     PROCESSING (прогресс)
                              │
                   ┌──────────▼──────────┐
                   │  COMPLETED / FAILED  │
                   └─────────────────────┘
                              │
Клиент ◀──GET /task/:taskId──┘`}</pre>
        </div>
      </div>

      {/* ── Statuses ── */}
      <SectionTitle id="statuses">Статусы задач</SectionTitle>
      <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
        <StatusBadge status="PENDING" desc="Задача создана, ожидает свободного воркера" />
        <StatusBadge status="PROCESSING" desc="Воркер выполняет транскрибацию" />
        <StatusBadge status="COMPLETED" desc="Задача выполнена, результат доступен" />
        <StatusBadge status="FAILED" desc="Ошибка выполнения (можно посмотреть errorMessage)" />
      </div>

      {/* ── Auth ── */}
      <SectionTitle id="auth-login">Авторизация</SectionTitle>

      <div className="space-y-4">
        <p className="text-sm text-gray-400">
          Все эндпоинты (кроме логина) требуют JWT-токен в заголовке{' '}
          <code className="text-indigo-400">Authorization: Bearer &lt;token&gt;</code>.
          Токен получается через логин:
        </p>

        <div className="flex items-center gap-2 text-sm">
          <Badge method="POST" color={POST_COLOR} />
          <code className="text-gray-200">/api/v1/auth/login</code>
        </div>

        <table className="w-full text-left">
          <thead>
            <tr className="border-b border-gray-700 text-xs uppercase tracking-wider text-gray-500">
              <th className="pb-2 pr-3">Параметр</th>
              <th className="pb-2 pr-3">Тип</th>
              <th className="pb-2">Описание</th>
            </tr>
          </thead>
          <tbody>
            <ParamRow name="username" type="string" required>Логин администратора</ParamRow>
            <ParamRow name="password" type="string" required>Пароль</ParamRow>
          </tbody>
        </table>

        <CodeBlock title="Запрос" lang="curl">{`curl -X POST ${BASE}/api/v1/auth/login \\
  -H "Content-Type: application/json" \\
  -d '{
    "username": "admin",
    "password": "your_password"
  }'`}</CodeBlock>

        <CodeBlock title="Ответ · 200" lang="json">{`{
  "access_token": "eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9..."
}`}</CodeBlock>
      </div>

      {/* ── Submit ── */}
      <SectionTitle id="submit">Создание задачи на транскрибацию</SectionTitle>

      <div className="space-y-4">
        <div className="flex items-center gap-2 text-sm">
          <Badge method="POST" color={POST_COLOR} />
          <code className="text-gray-200">/api/v1/transcription/submit</code>
        </div>

        <p className="text-sm text-gray-400">
          Основной эндпоинт. Принимает <code className="text-indigo-400">multipart/form-data</code>.
          Можно передать файл (<code className="text-indigo-400">file</code>) или ссылку
          (<code className="text-indigo-400">audioUrl</code>).
        </p>

        <table className="w-full text-left">
          <thead>
            <tr className="border-b border-gray-700 text-xs uppercase tracking-wider text-gray-500">
              <th className="pb-2 pr-3">Параметр</th>
              <th className="pb-2 pr-3">Тип</th>
              <th className="pb-2">Описание</th>
            </tr>
          </thead>
          <tbody>
            <ParamRow name="file" type="binary">Аудиофайл (если не указан audioUrl)</ParamRow>
            <ParamRow name="audioUrl" type="string">Прямая HTTP(S) ссылка на аудио (если не загружается file)</ParamRow>
            <ParamRow name="model" type="string">
              Модель GigaAM v4: <code className="text-xs text-gray-500">v4_rnnt</code> (по умолчанию),{' '}
              <code className="text-xs text-gray-500">v4_ctc</code>,{' '}
              <code className="text-xs text-gray-500">multilingual_v2_rnnt</code>.
              Для обратной совместимости API также принимает legacy-имена{' '}
              <code className="text-xs text-gray-500">v3_*</code> /{' '}
              <code className="text-xs text-gray-500">v2_*</code>
            </ParamRow>
            <ParamRow name="punctuationMode" type="string">
              Режим пунктуации: <code className="text-xs text-gray-500">none</code>,{' '}
              <code className="text-xs text-gray-500">basic</code> (по умолчанию),{' '}
              <code className="text-xs text-gray-500">pro</code>.
              В GigaAM v4 пунктуация, регистр и числа встроены в e2e-голову; передайте{' '}
              <code className="text-xs text-gray-500">none</code> для получения сырого текста (<code className="text-xs text-gray-500">raw</code>)
            </ParamRow>
            <ParamRow name="diarizationEnabled" type="boolean">Включить диаризацию (разделение по спикерам). По умолчанию <code className="text-xs text-gray-500">false</code></ParamRow>
            <ParamRow name="speakerMode" type="string">
              Режим определения спикеров: <code className="text-xs text-gray-500">fixed_2</code> (по умолчанию) или{' '}
              <code className="text-xs text-gray-500">auto</code>
            </ParamRow>
            <ParamRow name="numSpeakers" type="number">Точное количество спикеров (если известно)</ParamRow>
            <ParamRow name="maxSpeakers" type="number">Максимальное количество спикеров</ParamRow>
          </tbody>
        </table>

        <div className="space-y-3">
          <p className="text-xs font-medium text-gray-500 uppercase tracking-wider">Пример: загрузка файла</p>
          <CodeBlock title="Запрос" lang="curl">{`curl -X POST ${BASE}/api/v1/transcription/submit \\
  -H "Authorization: Bearer <token>" \\
  -F "file=@/path/to/audio.mp3" \\
  -F "model=v4_rnnt" \\
  -F "diarizationEnabled=true" \\
  -F "speakerMode=auto" \\
  -F "maxSpeakers=5"`}</CodeBlock>

          <p className="text-xs font-medium text-gray-500 uppercase tracking-wider">Пример: ссылка на аудио</p>
          <CodeBlock title="Запрос" lang="curl">{`curl -X POST ${BASE}/api/v1/transcription/submit \\
  -H "Authorization: Bearer <token>" \\
  -F "audioUrl=https://example.com/audio.mp3" \\
  -F "model=v4_rnnt"`}</CodeBlock>
        </div>

        <CodeBlock title="Ответ · 201" lang="json">{`{
  "taskId": "550e8400-e29b-41d4-a716-446655440000",
  "status": "PENDING",
  "createdAt": "2025-03-01T12:00:00.000Z",
  "progressPct": null,
  "transcriptText": null,
  "errorMessage": null
}`}</CodeBlock>
      </div>

      {/* ── Task status ── */}
      <SectionTitle id="task-status">Получение статуса задачи</SectionTitle>

      <div className="space-y-4">
        <div className="flex items-center gap-2 text-sm">
          <Badge method="GET" color={GET_COLOR} />
          <code className="text-gray-200">/api/v1/transcription/task/:taskId</code>
        </div>

        <p className="text-sm text-gray-400">
          Возвращает текущее состояние задачи. Используйте polling (каждые 2-5 секунд) до перехода
          в <code className="text-indigo-400">COMPLETED</code> или <code className="text-indigo-400">FAILED</code>.
        </p>

        <CodeBlock title="Запрос" lang="curl">{`curl ${BASE}/api/v1/transcription/task/550e8400-e29b-41d4-a716-446655440000 \\
  -H "Authorization: Bearer <token>"`}</CodeBlock>

        <p className="text-xs font-medium text-gray-500 uppercase tracking-wider">Ответ — задача в процессе</p>
        <CodeBlock title="Ответ · 200 (PROCESSING)" lang="json">{`{
  "taskId": "550e8400-e29b-41d4-a716-446655440000",
  "status": "PROCESSING",
  "progressPct": 45.2,
  "createdAt": "2025-03-01T12:00:00.000Z",
  "transcriptText": null,
  "errorMessage": null
}`}</CodeBlock>

        <p className="text-xs font-medium text-gray-500 uppercase tracking-wider">Ответ — задача выполнена</p>
        <CodeBlock title="Ответ · 200 (COMPLETED)" lang="json">{`{
  "taskId": "550e8400-e29b-41d4-a716-446655440000",
  "status": "COMPLETED",
  "progressPct": 100,
  "createdAt": "2025-03-01T12:00:00.000Z",
  "completedAt": "2025-03-01T12:02:15.000Z",
  "transcriptText": "Привет, это пример расшифрованного текста из аудиозаписи.",
  "textLength": 57,
  "processingTime": 12.45,
  "durationSeconds": 120.0,
  "fileSize": 1548000,
  "taskParams": {
    "model": "v4_rnnt",
    "diarizationEnabled": true,
    "speakerMode": "auto",
    "maxSpeakers": 5
  },
  "extendedResult": {
    "raw_text": "привет это пример расшифрованного текста",
    "normalized_text": "Привет, это пример расшифрованного текста.",
    "speaker_text": "Спикер 1: Привет, это пример.\\nСпикер 2: Расшифрованного текста.",
    "speaker_text_with_timestamps": "[0:00] Спикер 1: Привет...",
    "segments": [
      {
        "start": 0.0,
        "end": 3.5,
        "speaker": "SPEAKER_00",
        "text": "Привет, это пример."
      },
      {
        "start": 3.5,
        "end": 7.2,
        "speaker": "SPEAKER_01",
        "text": "Расшифрованного текста."
      }
    ],
    "diarization": {
      "enabled": true,
      "backend": "pyannote",
      "pipeline": "speaker-diarization-3.1",
      "mode": "auto",
      "num_speakers": null,
      "max_speakers": 5,
      "diarization_segments_count": 2,
      "assigned_segments_count": 2,
      "fallback_reason": null
    }
  },
  "errorMessage": null
}`}</CodeBlock>

        <p className="text-xs font-medium text-gray-500 uppercase tracking-wider">Ответ — ошибка</p>
        <CodeBlock title="Ответ · 200 (FAILED)" lang="json">{`{
  "taskId": "550e8400-e29b-41d4-a716-446655440000",
  "status": "FAILED",
  "progressPct": null,
  "createdAt": "2025-03-01T12:00:00.000Z",
  "transcriptText": null,
  "errorMessage": "Не удалось скачать аудиофайл по указанному URL",
  "completedAt": "2025-03-01T12:00:35.000Z"
}`}</CodeBlock>
      </div>

      {/* ── History ── */}
      <SectionTitle id="history">История задач</SectionTitle>

      <div className="space-y-4">
        <div className="flex items-center gap-2 text-sm">
          <Badge method="GET" color={GET_COLOR} />
          <code className="text-gray-200">/api/v1/transcription/history</code>
        </div>

        <p className="text-sm text-gray-400">
          Возвращает пагинированный список задач текущего токена.
        </p>

        <table className="w-full text-left">
          <thead>
            <tr className="border-b border-gray-700 text-xs uppercase tracking-wider text-gray-500">
              <th className="pb-2 pr-3">Query-параметр</th>
              <th className="pb-2 pr-3">Тип</th>
              <th className="pb-2">Описание</th>
            </tr>
          </thead>
          <tbody>
            <ParamRow name="page" type="number">Номер страницы (с 1). По умолчанию 1</ParamRow>
            <ParamRow name="limit" type="number">Количество на странице. По умолчанию 10</ParamRow>
            <ParamRow name="search" type="string">Поисковый запрос (нечувствителен к регистру)</ParamRow>
          </tbody>
        </table>

        <CodeBlock title="Запрос" lang="curl">{`curl "${BASE}/api/v1/transcription/history?page=1&limit=20" \\
  -H "Authorization: Bearer <token>"`}</CodeBlock>

        <CodeBlock title="Ответ · 200" lang="json">{`{
  "data": [
    {
      "taskId": "550e8400-e29b-41d4-a716-446655440000",
      "status": "COMPLETED",
      "createdAt": "2025-03-01T12:00:00.000Z",
      "completedAt": "2025-03-01T12:02:15.000Z",
      "transcriptText": "Привет, это пример...",
      "textLength": 57,
      "processingTime": 12.45,
      "durationSeconds": 120.0
    }
  ],
  "total": 42
}`}</CodeBlock>
      </div>

      {/* ── Stats ── */}
      <SectionTitle id="stats">Статистика</SectionTitle>

      <div className="space-y-4">
        <div className="flex items-center gap-2 text-sm">
          <Badge method="GET" color={GET_COLOR} />
          <code className="text-gray-200">/api/v1/transcription/stats</code>
        </div>

        <p className="text-sm text-gray-400">
          Возвращает сводные данные по всем задачам платформы.
        </p>

        <CodeBlock title="Запрос" lang="curl">{`curl ${BASE}/api/v1/transcription/stats \\
  -H "Authorization: Bearer <token>"`}</CodeBlock>

        <CodeBlock title="Ответ · 200" lang="json">{`{
  "total": 1250,
  "completed": 1180,
  "failed": 45,
  "pending": 25
}`}</CodeBlock>
      </div>

      {/* ── Legacy ── */}
      <SectionTitle id="legacy">Обратная совместимость (snake_case)</SectionTitle>

      <div className="space-y-4">
        <p className="text-sm text-gray-400">
          Для совместимости со старым API доступны два дополнительных эндпоинта.
          Параметры принимаются в формате <code className="text-indigo-400">snake_case</code>.
        </p>

        <div className="space-y-6">
          <div className="space-y-3">
            <div className="flex items-center gap-2 text-sm">
              <Badge method="POST" color={POST_COLOR} />
              <code className="text-gray-200">/api/v1/transcription/transcribe/file</code>
            </div>
            <p className="text-sm text-gray-400">
              Аналог <code className="text-indigo-400">/submit</code>, но принимает параметры в snake_case и требует файл.
            </p>
            <CodeBlock title="Запрос" lang="curl">{`curl -X POST ${BASE}/api/v1/transcription/transcribe/file \\
  -H "Authorization: Bearer <token>" \\
  -F "file=@/path/to/audio.mp3" \\
  -F "model=v4_rnnt" \\
  -F "diarization_enabled=true" \\
  -F "speaker_mode=auto" \\
  -F "max_speakers=5"`}</CodeBlock>
          </div>

          <div className="space-y-3">
            <div className="flex items-center gap-2 text-sm">
              <Badge method="POST" color={POST_COLOR} />
              <code className="text-gray-200">/api/v1/transcription/transcribe/url</code>
            </div>
            <p className="text-sm text-gray-400">
              Создание задачи по ссылке, JSON-тело в snake_case.
            </p>
            <CodeBlock title="Запрос" lang="curl">{`curl -X POST ${BASE}/api/v1/transcription/transcribe/url \\
  -H "Authorization: Bearer <token>" \\
  -H "Content-Type: application/json" \\
  -d '{
    "audio_url": "https://example.com/audio.mp3",
    "model": "v4_rnnt",
    "diarization_enabled": true,
    "speaker_mode": "auto",
    "max_speakers": 5
  }'`}</CodeBlock>
          </div>
        </div>

        <div className="rounded-lg border border-yellow-500/20 bg-yellow-500/5 p-4 text-sm text-yellow-300/80">
          Рекомендуется использовать основной эндпоинт <code className="text-yellow-400">/api/v1/transcription/submit</code> с
          параметрами в camelCase. Эндпоинты <code className="text-yellow-400">/transcribe/file</code> и{' '}
          <code className="text-yellow-400">/transcribe/url</code> сохранены для обратной совместимости.
        </div>
      </div>

      {/* ── Models reference ── */}
      <SectionTitle id="models">Справочник моделей</SectionTitle>

      <div className="overflow-x-auto">
        <table className="w-full text-left text-sm">
          <thead>
            <tr className="border-b border-gray-700 text-xs uppercase tracking-wider text-gray-500">
              <th className="pb-2 pr-4">Модель</th>
              <th className="pb-2 pr-4">Описание</th>
              <th className="pb-2">Пунктуация</th>
            </tr>
          </thead>
          <tbody className="text-gray-400">
            {[
              ['v4_rnnt', 'GigaAM v4 RNN-Transducer (RU/EN, по умолчанию)', 'Встроена (e2e); none → raw'],
              ['v4_ctc', 'GigaAM v4 CTC-декодер (RU/EN, быстрая)', 'Встроена (e2e); none → raw'],
              ['multilingual_v2_rnnt', 'GigaAM Multilingual v2 RNN-T (21 язык)', 'Встроена (e2e); none → raw'],
            ].map(([model, desc, punct]) => (
              <tr key={model} className="border-b border-gray-800/60">
                <td className="py-2 pr-4"><code className="text-indigo-400">{model}</code></td>
                <td className="py-2 pr-4">{desc}</td>
                <td className="py-2 text-xs">{punct}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      <p className="text-xs text-gray-500">
        Обратная совместимость: устаревшие имена моделей{' '}
        <code className="text-gray-400">v3_rnnt</code>, <code className="text-gray-400">v3_ctc</code>,{' '}
        <code className="text-gray-400">v3_e2e_rnnt</code>, <code className="text-gray-400">v3_e2e_ctc</code>,{' '}
        <code className="text-gray-400">v2_rnnt</code>, <code className="text-gray-400">v2_ctc</code>{' '}
        сохранены на уровне API.
      </p>

      <div className="pb-12" />
    </div>
  )
}
