import { useEffect, useState, type FormEvent } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import {
  AlertCircle,
  FileAudio,
  Link2,
  Play,
  RefreshCw,
  SlidersHorizontal,
} from 'lucide-react'
import {
  Badge,
  Button,
  Card,
  CardHeader,
  Dropzone,
  Input,
  Select,
  Switch,
  Tabs,
  useToast,
} from '@/components/ui'
import { apiService, extractApiError } from '@/services/api'
import { subscribeSse, type SseConnectionState } from '@/services/sse'
import {
  DEFAULT_ASR_MODEL,
  type PunctuationMode,
  type SpeakerMode,
  type TaskResponse,
} from '@/types/api'
import { getClusterDiarizationHint, getModelDisplayName } from '@/utils/format'
import { useClusterCapabilities } from '@/features/workers/useClusterCapabilities'
import { StageStepper } from './StageStepper'
import { TranscriptResultPanel } from './TranscriptResultPanel'
import { RecentHistoryStrip } from './RecentHistoryStrip'

type SourceTab = 'file' | 'url'

function readAudioDuration(file: File): Promise<number | null> {
  return new Promise((resolve) => {
    const url = URL.createObjectURL(file)
    const audio = new Audio()
    const cleanup = () => URL.revokeObjectURL(url)
    audio.preload = 'metadata'
    audio.onloadedmetadata = () => {
      const dur = Number.isFinite(audio.duration) ? audio.duration : null
      cleanup()
      resolve(dur)
    }
    audio.onerror = () => {
      cleanup()
      resolve(null)
    }
    audio.src = url
  })
}

export function TranscriptionWorkspace() {
  const toast = useToast()
  const queryClient = useQueryClient()
  const { data: capabilities } = useClusterCapabilities(true)

  const [sourceTab, setSourceTab] = useState<SourceTab>('file')
  const [file, setFile] = useState<File | null>(null)
  const [fileDuration, setFileDuration] = useState<number | null>(null)
  const [localBlobUrl, setLocalBlobUrl] = useState<string | null>(null)
  const [audioUrl, setAudioUrl] = useState('')
  const [inputError, setInputError] = useState<string | null>(null)

  // Studio settings
  const availableModels = Array.from(
    new Set(capabilities?.models?.length ? capabilities.models : [DEFAULT_ASR_MODEL]),
  )

  const [model, setModel] = useState<string>(DEFAULT_ASR_MODEL)
  const [punctuationMode, setPunctuationMode] = useState<PunctuationMode>('basic')
  const [diarizationEnabled, setDiarizationEnabled] = useState(false)
  const [speakerMode, setSpeakerMode] = useState<SpeakerMode>('fixed_2')
  const [maxSpeakers, setMaxSpeakers] = useState<number>(4)

  // Active task & live progress
  const [activeTaskId, setActiveTaskId] = useState<string | null>(null)
  const [uploadProgress, setUploadProgress] = useState<number | null>(null)
  const [sseState, setSseState] = useState<SseConnectionState>('idle')

  const diarizationAvailable = Boolean(capabilities?.diarizationAvailable)
  const effectiveDiarization = diarizationAvailable && diarizationEnabled

  // Revoke previous object URL when it changes or on unmount
  useEffect(() => {
    return () => {
      if (localBlobUrl) {
        URL.revokeObjectURL(localBlobUrl)
      }
    }
  }, [localBlobUrl])

  const handleFileSelect = (next: File | null) => {
    setFile(next)
    setInputError(null)
    setFileDuration(null)
    if (!next) {
      setLocalBlobUrl(null)
      return
    }
    const nextUrl = URL.createObjectURL(next)
    setLocalBlobUrl(nextUrl)
    void readAudioDuration(next).then((dur) => {
      setFileDuration(dur)
    })
  }

  // Fetch recent history
  const historyQuery = useQuery({
    queryKey: ['tasks', 'recent'],
    queryFn: () => apiService.getHistory(1, 6),
    staleTime: 10000,
  })

  // Active task query (with fallback polling when SSE is not open)
  const activeTaskQuery = useQuery({
    queryKey: ['tasks', 'detail', activeTaskId],
    queryFn: () => apiService.getTask(activeTaskId!),
    enabled: Boolean(activeTaskId),
    refetchInterval: (query) => {
      const status = query.state.data?.status
      if (status === 'COMPLETED' || status === 'FAILED') return false
      return sseState === 'open' ? 12000 : 2000
    },
  })

  const activeTask = activeTaskQuery.data ?? null
  const isTaskInFlight =
    activeTask?.status === 'PENDING' || activeTask?.status === 'PROCESSING'

  // SSE subscription for the active task
  useEffect(() => {
    if (!activeTaskId) return
    if (activeTask?.status === 'COMPLETED' || activeTask?.status === 'FAILED') return

    const unsubscribe = subscribeSse({
      path: `/api/v1/transcription/task/${activeTaskId}/events`,
      onStateChange: setSseState,
      onTaskUpdated: (payload) => {
        if (payload.taskId !== activeTaskId) return
        queryClient.setQueryData<TaskResponse>(['tasks', 'detail', activeTaskId], (prev) => {
          if (!prev) return prev
          return {
            ...prev,
            status: payload.status,
            progressPct: payload.progressPct,
            lastStage: payload.lastStage,
            assignedNodeId: payload.assignedNodeId,
            durationSeconds: payload.durationSeconds ?? prev.durationSeconds,
            errorMessage: payload.errorMessage,
          }
        })
        if (payload.status === 'COMPLETED' || payload.status === 'FAILED') {
          void queryClient.invalidateQueries({ queryKey: ['tasks', 'detail', activeTaskId] })
          void queryClient.invalidateQueries({ queryKey: ['tasks', 'recent'] })
          if (payload.status === 'COMPLETED') {
            toast.success('Транскрибация завершена')
          } else {
            toast.error('Ошибка обработки аудио', payload.errorMessage ?? undefined)
          }
        }
      },
    })

    return unsubscribe
  }, [activeTaskId, activeTask?.status, queryClient, toast])

  // Submit mutation
  const submitMutation = useMutation({
    mutationFn: async () => {
      if (sourceTab === 'file') {
        if (!file) throw new Error('Выберите аудиофайл для расшифровки')
        setUploadProgress(0)
        return apiService.submitTask(file, {
          model,
          punctuationMode,
          diarizationEnabled: effectiveDiarization,
          speakerMode,
          maxSpeakers: speakerMode === 'auto' ? maxSpeakers : undefined,
          onUploadProgress: (pct) => setUploadProgress(pct),
        })
      } else {
        const cleanUrl = audioUrl.trim()
        if (!cleanUrl || !/^https?:\/\//i.test(cleanUrl)) {
          throw new Error('Укажите корректную ссылку, начинающуюся с http:// или https://')
        }
        return apiService.transcribeUrl({
          audioUrl: cleanUrl,
          model,
          punctuationMode,
          diarizationEnabled: effectiveDiarization,
          speakerMode,
          maxSpeakers: speakerMode === 'auto' ? maxSpeakers : undefined,
        })
      }
    },
    onSuccess: (created) => {
      setUploadProgress(null)
      setInputError(null)
      setActiveTaskId(created.taskId)
      queryClient.setQueryData(['tasks', 'detail', created.taskId], created)
      void queryClient.invalidateQueries({ queryKey: ['tasks', 'recent'] })
      toast.info('Задача отправлена в кластер')
    },
    onError: (err) => {
      setUploadProgress(null)
      const msg = extractApiError(err, 'Не удалось отправить задачу')
      setInputError(msg)
      toast.error('Не удалось запустить транскрибацию', msg)
    },
  })

  const retryMutation = useMutation({
    mutationFn: (taskId: string) => apiService.retryTask(taskId),
    onSuccess: (retried) => {
      queryClient.setQueryData(['tasks', 'detail', retried.taskId], retried)
      void queryClient.invalidateQueries({ queryKey: ['tasks', 'recent'] })
      toast.info('Задача повторно поставлена в очередь')
    },
    onError: (err) => {
      toast.error('Не удалось повторить задачу', extractApiError(err))
    },
  })

  const handleSubmit = (e: FormEvent) => {
    e.preventDefault()
    setInputError(null)
    if (sourceTab === 'file' && !file) {
      setInputError('Выберите аудиофайл или перетащите его в область загрузки')
      return
    }
    if (sourceTab === 'url' && !/^https?:\/\/.+/i.test(audioUrl.trim())) {
      setInputError('Укажите корректный URL аудиофайла (http:// или https://)')
      return
    }
    submitMutation.mutate()
  }

  const handleSelectHistoryTask = (task: TaskResponse) => {
    handleFileSelect(null)
    setActiveTaskId(task.taskId)
    void queryClient.invalidateQueries({ queryKey: ['tasks', 'detail', task.taskId] })
  }

  const handleReset = () => {
    setActiveTaskId(null)
    setUploadProgress(null)
    setInputError(null)
    setSseState('idle')
  }

  const modelOptions = availableModels.map((m) => ({
    value: m,
    label: getModelDisplayName(m),
  }))

  const punctuationOptions = [
    { value: 'basic', label: 'С пунктуацией (E2E)' },
    { value: 'none', label: 'Сырой текст (Raw)' },
  ]

  const effectiveSseState: SseConnectionState = activeTaskId ? sseState : 'idle'

  return (
    <div className="space-y-6">
      {/* Page header */}
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h1 className="text-2xl font-semibold tracking-[-0.02em] text-foreground">
            Студия транскрибации
          </h1>
          <p className="text-sm text-muted-foreground mt-1">
            Высокоточное распознавание русской речи на базе GigaAM v4 (CPU Sherpa-ONNX)
          </p>
        </div>
        {capabilities && capabilities.onlineWorkers === 0 && (
          <Badge variant="destructive" dot>
            Нет активных воркеров — задача встанет в очередь
          </Badge>
        )}
      </div>

      {/* Main asymmetric grid: Audio source (left) + Studio settings (right) */}
      <form onSubmit={handleSubmit} className="grid grid-cols-1 lg:grid-cols-12 gap-5 items-start">
        <Card className="lg:col-span-7 space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <h2 className="text-base font-semibold tracking-[-0.015em] text-foreground">
              Источник аудио
            </h2>
            <Tabs
              ariaLabel="Способ загрузки аудио"
              value={sourceTab}
              onChange={(val) => {
                setSourceTab(val)
                setInputError(null)
              }}
              items={[
                { id: 'file', label: 'Файл', icon: <FileAudio className="w-3.5 h-3.5" /> },
                { id: 'url', label: 'По URL', icon: <Link2 className="w-3.5 h-3.5" /> },
              ]}
            />
          </div>

          {sourceTab === 'file' ? (
            <Dropzone
              file={file}
              durationSeconds={fileDuration}
              disabled={submitMutation.isPending}
              error={inputError}
              onFileSelect={handleFileSelect}
            />
          ) : (
            <Input
              label="Прямая ссылка на аудиофайл"
              name="audioUrl"
              type="url"
              inputMode="url"
              spellCheck={false}
              autoCapitalize="none"
              placeholder="https://example.com/recordings/call-01.mp3"
              hint="Воркер загрузит аудио напрямую с проверкой SSRF и ограничением размера"
              value={audioUrl}
              onChange={(e) => {
                setAudioUrl(e.target.value)
                setInputError(null)
              }}
              error={inputError ?? undefined}
              disabled={submitMutation.isPending}
              leftIcon={<Link2 className="w-4 h-4" />}
            />
          )}

          {uploadProgress !== null && submitMutation.isPending && (
            <div className="space-y-1.5">
              <div className="flex items-center justify-between text-xs text-muted-foreground tabular-nums">
                <span>Загрузка файла на сервер…</span>
                <span className="font-mono text-foreground">{uploadProgress}%</span>
              </div>
              <div className="h-1.5 rounded-full bg-surface-raised overflow-hidden">
                <div
                  className="h-full bg-primary rounded-full transition-[width] duration-150"
                  style={{ width: `${uploadProgress}%` }}
                />
              </div>
            </div>
          )}

          <div className="pt-1 flex flex-wrap items-center justify-between gap-3">
            <p className="text-xs text-muted-foreground">
              {sourceTab === 'file'
                ? 'Аудио автоматически конвертируется в 16 кГц mono PCM.'
                : 'Поддерживаются публичные HTTP/HTTPS ссылки на аудио.'}
            </p>
            <Button
              type="submit"
              variant="primary"
              size="lg"
              loading={submitMutation.isPending}
              leftIcon={<Play className="w-4 h-4" />}
            >
              {submitMutation.isPending ? 'Отправка…' : 'Распознать речь'}
            </Button>
          </div>
        </Card>

        {/* Settings Panel */}
        <Card className="lg:col-span-5 space-y-4">
          <CardHeader
            title={
              <span className="inline-flex items-center gap-2">
                <SlidersHorizontal className="w-4 h-4 text-primary" aria-hidden="true" />
                Параметры распознавания
              </span>
            }
          />

          <Select
            label="Модель ASR"
            value={model}
            onChange={(e) => setModel(e.target.value)}
            options={modelOptions}
            hint="GigaAM v4 RNN-T рекомендуется для максимальной точности"
          />

          <Select
            label="Форматирование текста"
            value={punctuationMode}
            onChange={(e) => setPunctuationMode(e.target.value as PunctuationMode)}
            options={punctuationOptions}
          />

          <div className="pt-2 border-t border-border space-y-3">
            <Switch
              checked={effectiveDiarization}
              onChange={setDiarizationEnabled}
              disabled={!diarizationAvailable}
              disabledReason={
                !diarizationAvailable
                  ? getClusterDiarizationHint(
                      capabilities?.diarizationReason,
                      capabilities?.diarizationFeatureEnabled,
                    )
                  : undefined
              }
              label="Диаризация спикеров"
              description="Разделение диалога по участникам и определение ролей"
            />

            {effectiveDiarization && (
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 pt-1">
                <Select
                  label="Режим спикеров"
                  value={speakerMode}
                  onChange={(e) => setSpeakerMode(e.target.value as SpeakerMode)}
                  options={[
                    { value: 'fixed_2', label: 'Диалог (2 спикера)' },
                    { value: 'auto', label: 'Автоопределение' },
                  ]}
                />
                {speakerMode === 'auto' && (
                  <Input
                    label="Макс. спикеров"
                    type="number"
                    inputMode="numeric"
                    min={2}
                    max={10}
                    value={maxSpeakers}
                    onChange={(e) =>
                      setMaxSpeakers(Math.min(10, Math.max(2, Number(e.target.value) || 2)))
                    }
                  />
                )}
              </div>
            )}
          </div>
        </Card>
      </form>

      {/* Active Task Live Progress */}
      {activeTask && isTaskInFlight && (
        <StageStepper
          task={activeTask}
          uploadProgress={uploadProgress}
          diarizationEnabled={Boolean(activeTask.taskParams?.diarizationEnabled)}
          sseState={effectiveSseState}
          onReset={handleReset}
        />
      )}

      {/* Active Task Error State */}
      {activeTask && activeTask.status === 'FAILED' && (
        <Card className="border-destructive/40">
          <div className="flex flex-wrap items-start justify-between gap-4">
            <div className="flex items-start gap-3 min-w-0">
              <div className="w-9 h-9 rounded-[var(--radius-sm)] bg-destructive-soft text-destructive flex items-center justify-center shrink-0">
                <AlertCircle className="w-5 h-5" aria-hidden="true" />
              </div>
              <div className="min-w-0 space-y-1">
                <h2 className="text-sm font-semibold text-foreground">
                  Не удалось обработать аудиозапись
                </h2>
                <p className="text-sm text-destructive break-words">
                  {activeTask.errorMessage || 'Произошла внутренняя ошибка воркера'}
                </p>
                <p className="text-xs font-mono text-muted-foreground">
                  ID: {activeTask.taskId}
                </p>
              </div>
            </div>
            <div className="flex items-center gap-2 shrink-0">
              <Button
                variant="secondary"
                size="sm"
                loading={retryMutation.isPending}
                onClick={() => retryMutation.mutate(activeTask.taskId)}
                leftIcon={<RefreshCw className="w-3.5 h-3.5" />}
              >
                Повторить
              </Button>
              <Button variant="ghost" size="sm" onClick={handleReset}>
                Скрыть
              </Button>
            </div>
          </div>
        </Card>
      )}

      {/* Active Task Result */}
      {activeTask && activeTask.status === 'COMPLETED' && (
        <TranscriptResultPanel
          key={activeTask.taskId}
          task={activeTask}
          localBlobUrl={sourceTab === 'file' && file ? localBlobUrl : null}
        />
      )}

      {/* Recent history */}
      <RecentHistoryStrip
        tasks={historyQuery.data?.data ?? []}
        isLoading={historyQuery.isLoading}
        activeTaskId={activeTaskId}
        onSelectTask={handleSelectHistoryTask}
      />
    </div>
  )
}
