import { useMemo, useState, type ReactNode } from 'react'
import {
  AlignLeft,
  Check,
  Clock,
  Copy,
  Download,
  List,
  MessageSquareText,
  Search,
  Sparkles,
  X,
} from 'lucide-react'
import { Badge, Button, Card, EmptyState, Tabs, useToast } from '@/components/ui'
import type { DiarizationSegment, TaskResponse } from '@/types/api'
import { formatDuration, formatNumber, formatRtf, getModelDisplayName, getRoleLabel } from '@/utils/format'
import { InteractiveAudioPlayer } from './InteractiveAudioPlayer'
import { buildTxtExport, exportTask } from './utils/export'

type ResultViewMode = 'text' | 'segments' | 'dialogue'

interface TranscriptResultPanelProps {
  task: TaskResponse
  localBlobUrl?: string | null
  compact?: boolean
}

function highlightMatches(text: string, query: string): ReactNode {
  const trimmed = query.trim()
  if (!trimmed) return text
  const escaped = trimmed.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  const regex = new RegExp(`(${escaped})`, 'gi')
  const parts = text.split(regex)
  return parts.map((part, idx) =>
    idx % 2 === 1 ? (
      <mark
        key={idx}
        className="bg-primary-soft text-primary rounded-[3px] px-0.5 font-medium"
      >
        {part}
      </mark>
    ) : (
      part
    ),
  )
}

function isSegmentActive(seg: DiarizationSegment, currentTime: number): boolean {
  return currentTime >= seg.start && currentTime <= seg.end + 0.15
}

export function TranscriptResultPanel({
  task,
  localBlobUrl,
  compact = false,
}: TranscriptResultPanelProps) {
  const toast = useToast()
  const ext = task.extendedResult
  const hasDiarization = Boolean(ext?.diarization?.enabled)

  const segments = useMemo<DiarizationSegment[]>(() => {
    const raw =
      ext?.merged_segments && ext.merged_segments.length > 0
        ? ext.merged_segments
        : ext?.segments ?? []
    return raw.filter((s) => (s.text ?? '').trim().length > 0)
  }, [ext])

  const defaultMode: ResultViewMode = hasDiarization
    ? 'dialogue'
    : segments.length > 0
      ? 'segments'
      : 'text'

  const [viewMode, setViewMode] = useState<ResultViewMode>(defaultMode)
  const [searchQuery, setSearchQuery] = useState('')
  const [copied, setCopied] = useState(false)
  const [currentTime, setCurrentTime] = useState(0)
  const [seekRequest, setSeekRequest] = useState<{ time: number; seq: number } | null>(null)

  const plainText = buildTxtExport(task)

  const filteredSegments = useMemo(() => {
    const q = searchQuery.trim().toLowerCase()
    if (!q) return segments
    return segments.filter(
      (s) =>
        (s.text ?? '').toLowerCase().includes(q) ||
        s.speaker.toLowerCase().includes(q) ||
        (getRoleLabel(s.role) ?? '').toLowerCase().includes(q),
    )
  }, [segments, searchQuery])

  const handleSeek = (time: number) => {
    setSeekRequest((prev) => ({ time, seq: (prev?.seq ?? 0) + 1 }))
  }

  const handleCopy = async () => {
    const textToCopy =
      viewMode === 'segments' && segments.length > 0
        ? segments
            .map(
              (s) =>
                `[${formatDuration(s.start)} - ${formatDuration(s.end)}] ${
                  hasDiarization ? `${getRoleLabel(s.role) ?? s.speaker}: ` : ''
                }${(s.text ?? '').trim()}`,
            )
            .join('\n')
        : plainText
    try {
      await navigator.clipboard.writeText(textToCopy)
      setCopied(true)
      toast.success('Текст скопирован в буфер обмена')
      setTimeout(() => setCopied(false), 1800)
    } catch {
      toast.error('Не удалось скопировать текст')
    }
  }

  const handleExport = (fmt: 'txt' | 'srt' | 'vtt' | 'json') => {
    exportTask(task, fmt)
    toast.info(`Экспорт .${fmt.toUpperCase()} сформирован`)
  }

  const tabItems = [
    { id: 'text' as const, label: 'Сплошной текст', icon: <AlignLeft className="w-3.5 h-3.5" /> },
    {
      id: 'segments' as const,
      label: 'Таймкоды',
      icon: <List className="w-3.5 h-3.5" />,
      badge: segments.length > 0 ? segments.length : undefined,
      disabled: segments.length === 0,
    },
    {
      id: 'dialogue' as const,
      label: 'Диалог',
      icon: <MessageSquareText className="w-3.5 h-3.5" />,
      disabled: !hasDiarization || segments.length === 0,
    },
  ]

  const modelResolved = ext?.model_resolved ?? task.taskParams?.model ?? 'v4_rnnt'

  return (
    <Card padding={compact ? 'sm' : 'md'} className="space-y-4">
      {/* Header + metadata */}
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="space-y-1.5 min-w-0">
          <div className="flex flex-wrap items-center gap-2">
            <h2 className="text-base font-semibold tracking-[-0.015em] text-foreground">
              Результат транскрибации
            </h2>
            <Badge variant="primary" icon={<Sparkles className="w-3 h-3" />}>
              {getModelDisplayName(modelResolved)}
            </Badge>
            {hasDiarization && <Badge variant="info">Диаризация</Badge>}
          </div>
          <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-muted-foreground tabular-nums">
            <span className="inline-flex items-center gap-1">
              <Clock className="w-3.5 h-3.5" aria-hidden="true" />
              Аудио: <strong className="font-mono text-foreground">{formatDuration(task.durationSeconds)}</strong>
            </span>
            <span>
              Обработка:{' '}
              <strong className="font-mono text-foreground">
                {task.processingTime != null ? `${task.processingTime.toFixed(2)}\u00A0с` : '—'}
              </strong>
            </span>
            <span>
              RTF:{' '}
              <strong className="font-mono text-foreground">
                {formatRtf(task.processingTime, task.durationSeconds)}
              </strong>
            </span>
            <span>
              Символов:{' '}
              <strong className="font-mono text-foreground">
                {formatNumber(plainText.length)}
              </strong>
            </span>
          </div>
        </div>

        {/* Copy & Export */}
        <div className="flex flex-wrap items-center gap-1.5">
          <Button
            variant="secondary"
            size="sm"
            onClick={() => void handleCopy()}
            leftIcon={copied ? <Check className="w-3.5 h-3.5 text-success" /> : <Copy className="w-3.5 h-3.5" />}
          >
            {copied ? 'Скопировано' : 'Копировать'}
          </Button>
          {(['txt', 'srt', 'vtt', 'json'] as const).map((fmt) => (
            <Button
              key={fmt}
              variant="outline"
              size="sm"
              onClick={() => handleExport(fmt)}
              leftIcon={<Download className="w-3.5 h-3.5" />}
            >
              .{fmt}
            </Button>
          ))}
        </div>
      </div>

      {/* Audio player */}
      <InteractiveAudioPlayer
        taskId={task.taskId}
        localBlobUrl={localBlobUrl}
        audioUrl={task.audioUrl}
        fallbackDuration={task.durationSeconds}
        seekRequest={seekRequest}
        onTimeUpdate={setCurrentTime}
      />

      {/* Toolbar: view mode + search */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <Tabs
          items={tabItems}
          value={viewMode}
          onChange={setViewMode}
          ariaLabel="Режим отображения расшифровки"
        />

        <div className="relative w-full sm:w-64">
          <Search
            className="w-4 h-4 text-muted-foreground absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none"
            aria-hidden="true"
          />
          <input
            type="search"
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            placeholder="Поиск по тексту…"
            aria-label="Поиск по тексту расшифровки"
            className="w-full h-9 pl-9 pr-8 rounded-[var(--radius-sm)] border border-border bg-surface-raised text-sm text-foreground placeholder:text-muted-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
          />
          {searchQuery && (
            <button
              type="button"
              onClick={() => setSearchQuery('')}
              aria-label="Очистить поиск"
              className="absolute right-2 top-1/2 -translate-y-1/2 text-muted-foreground hover:text-foreground p-1 cursor-pointer"
            >
              <X className="w-3.5 h-3.5" aria-hidden="true" />
            </button>
          )}
        </div>
      </div>

      {/* Content */}
      {!plainText && segments.length === 0 ? (
        <EmptyState
          compact
          icon={<AlignLeft className="w-5 h-5" />}
          title="Речь не обнаружена"
          description="Аудиозапись обработана, но распознанный текст пуст."
        />
      ) : viewMode === 'text' ? (
        <div className="rounded-[var(--radius-sm)] bg-surface-subtle border border-border p-4 max-h-[52vh] overflow-y-auto">
          <p className="text-[15px] leading-[1.7] text-foreground whitespace-pre-wrap break-words max-w-[74ch]">
            {highlightMatches(plainText, searchQuery)}
          </p>
        </div>
      ) : viewMode === 'segments' ? (
        filteredSegments.length === 0 ? (
          <EmptyState
            compact
            icon={<Search className="w-5 h-5" />}
            title="Совпадений не найдено"
            description="Попробуйте изменить поисковый запрос."
            action={
              <Button variant="outline" size="sm" onClick={() => setSearchQuery('')}>
                Сбросить поиск
              </Button>
            }
          />
        ) : (
          <div className="rounded-[var(--radius-sm)] border border-border bg-surface-subtle divide-y divide-border max-h-[52vh] overflow-y-auto">
            {filteredSegments.map((seg, idx) => {
              const active = isSegmentActive(seg, currentTime)
              const roleLabel = getRoleLabel(seg.role)
              return (
                <button
                  key={`${seg.start}-${idx}`}
                  type="button"
                  onClick={() => handleSeek(seg.start)}
                  className={[
                    'w-full text-left px-4 py-3 flex items-start gap-3 transition-colors duration-150 cursor-pointer',
                    active ? 'bg-primary-soft/60' : 'hover:bg-surface-raised/70',
                  ].join(' ')}
                >
                  <span
                    className={[
                      'font-mono text-xs tabular-nums px-2 py-0.5 rounded-[6px] border shrink-0 mt-0.5',
                      active
                        ? 'bg-primary text-primary-foreground border-primary'
                        : 'bg-surface text-muted-foreground border-border',
                    ].join(' ')}
                  >
                    {formatDuration(seg.start)}
                  </span>
                  <div className="min-w-0 flex-1 space-y-1">
                    {hasDiarization && (
                      <div className="flex items-center gap-2">
                        <span className="text-xs font-semibold text-foreground">
                          {roleLabel ?? seg.speaker}
                        </span>
                        {roleLabel && (
                          <span className="text-[11px] font-mono text-muted-foreground">
                            {seg.speaker}
                          </span>
                        )}
                      </div>
                    )}
                    <p className="text-sm leading-relaxed text-foreground break-words">
                      {highlightMatches((seg.text ?? '').trim(), searchQuery)}
                    </p>
                  </div>
                </button>
              )
            })}
          </div>
        )
      ) : (
        // Dialogue view (diarized)
        filteredSegments.length === 0 ? (
          <EmptyState
            compact
            icon={<Search className="w-5 h-5" />}
            title="Реплик по запросу не найдено"
            action={
              <Button variant="outline" size="sm" onClick={() => setSearchQuery('')}>
                Сбросить поиск
              </Button>
            }
          />
        ) : (
          <div className="space-y-2.5 max-h-[52vh] overflow-y-auto pr-1">
            {filteredSegments.map((seg, idx) => {
              const active = isSegmentActive(seg, currentTime)
              const role = seg.role?.toLowerCase()
              const isOperator = role === 'operator' || (!role && seg.speaker.endsWith('1'))
              const roleLabel = getRoleLabel(seg.role)

              return (
                <button
                  key={`${seg.start}-${idx}`}
                  type="button"
                  onClick={() => handleSeek(seg.start)}
                  className={[
                    'w-full text-left rounded-[var(--radius-sm)] border px-4 py-3 transition-colors duration-150 cursor-pointer block',
                    active
                      ? 'border-primary bg-primary-soft/55'
                      : 'border-border bg-surface-subtle hover:border-border-strong',
                  ].join(' ')}
                >
                  <div className="flex flex-wrap items-center justify-between gap-2 mb-1.5">
                    <div className="flex items-center gap-2">
                      <Badge variant={isOperator ? 'primary' : 'info'}>
                        {roleLabel ?? seg.speaker}
                      </Badge>
                      {roleLabel && (
                        <span className="text-xs text-muted-foreground">{seg.speaker}</span>
                      )}
                    </div>
                    <span className="text-xs font-mono tabular-nums text-muted-foreground">
                      {formatDuration(seg.start)} – {formatDuration(seg.end)}
                    </span>
                  </div>
                  <p className="text-sm leading-relaxed text-foreground break-words">
                    {highlightMatches((seg.text ?? '').trim(), searchQuery)}
                  </p>
                </button>
              )
            })}
          </div>
        )
      )}
    </Card>
  )
}
