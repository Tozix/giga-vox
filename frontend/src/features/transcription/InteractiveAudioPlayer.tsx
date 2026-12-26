import { useEffect, useRef, useState } from 'react'
import { Pause, Play, RotateCcw, RotateCw, Volume2, VolumeX } from 'lucide-react'
import { apiService } from '@/services/api'
import { formatDuration } from '@/utils/format'

interface InteractiveAudioPlayerProps {
  taskId: string
  localBlobUrl?: string | null
  audioUrl?: string | null
  fallbackDuration?: number | null
  seekRequest?: { time: number; seq: number } | null
  onTimeUpdate?: (currentTime: number) => void
}

const SPEED_STEPS = [1, 1.25, 1.5, 2] as const

interface FetchedAudioState {
  taskId: string
  src: string | null
  status: 'loading' | 'ready' | 'unavailable'
}

export function InteractiveAudioPlayer({
  taskId,
  localBlobUrl,
  audioUrl,
  fallbackDuration,
  seekRequest,
  onTimeUpdate,
}: InteractiveAudioPlayerProps) {
  const audioRef = useRef<HTMLAudioElement | null>(null)
  const directSrc =
    localBlobUrl || (audioUrl && /^https?:\/\//i.test(audioUrl) ? audioUrl : null)

  const [fetched, setFetched] = useState<FetchedAudioState>({
    taskId: '',
    src: null,
    status: 'loading',
  })
  const [mediaError, setMediaError] = useState(false)
  const [playing, setPlaying] = useState(false)
  const [currentTime, setCurrentTime] = useState(0)
  const [duration, setDuration] = useState<number>(fallbackDuration ?? 0)
  const [speedIdx, setSpeedIdx] = useState(0)
  const [muted, setMuted] = useState(false)

  // Fetch authenticated /task/:id/audio only when neither localBlobUrl nor external audioUrl exists
  useEffect(() => {
    if (directSrc) return
    let revokedUrl: string | null = null
    const controller = new AbortController()

    apiService
      .fetchTaskAudioBlob(taskId, controller.signal)
      .then((blob) => {
        if (controller.signal.aborted) return
        if (!blob) {
          setFetched({ taskId, src: null, status: 'unavailable' })
          return
        }
        const url = URL.createObjectURL(blob)
        revokedUrl = url
        setFetched({ taskId, src: url, status: 'ready' })
      })
      .catch(() => {
        if (!controller.signal.aborted) {
          setFetched({ taskId, src: null, status: 'unavailable' })
        }
      })

    return () => {
      controller.abort()
      if (revokedUrl) {
        URL.revokeObjectURL(revokedUrl)
      }
    }
  }, [taskId, directSrc])

  const resolvedSrc = directSrc ?? (fetched.taskId === taskId ? fetched.src : null)
  const loadingAudio = !directSrc && (fetched.taskId !== taskId || fetched.status === 'loading')
  const unavailable =
    mediaError || (!directSrc && fetched.taskId === taskId && fetched.status === 'unavailable')

  // Handle external seek requests from clicking a transcript segment
  useEffect(() => {
    if (!seekRequest || !audioRef.current || !resolvedSrc) return
    const audio = audioRef.current
    audio.currentTime = Math.max(0, seekRequest.time)
    void audio.play().catch(() => {
      // Browser autoplay policy may block play; seek still applied
    })
  }, [seekRequest, resolvedSrc])

  const togglePlay = () => {
    const audio = audioRef.current
    if (!audio || !resolvedSrc) return
    if (audio.paused) {
      void audio.play().catch(() => {})
    } else {
      audio.pause()
    }
  }

  const jumpBy = (deltaSec: number) => {
    const audio = audioRef.current
    if (!audio) return
    const maxDur = audio.duration || duration || 0
    const next = Math.min(Math.max(0, audio.currentTime + deltaSec), maxDur)
    audio.currentTime = next
    setCurrentTime(next)
    onTimeUpdate?.(next)
  }

  const cycleSpeed = () => {
    const nextIdx = (speedIdx + 1) % SPEED_STEPS.length
    setSpeedIdx(nextIdx)
    if (audioRef.current) {
      audioRef.current.playbackRate = SPEED_STEPS[nextIdx]
    }
  }

  const toggleMute = () => {
    const next = !muted
    setMuted(next)
    if (audioRef.current) {
      audioRef.current.muted = next
    }
  }

  if (unavailable) {
    return (
      <div className="flex items-center justify-between gap-3 rounded-[var(--radius-sm)] border border-border bg-surface-subtle px-3.5 py-2.5 text-xs text-muted-foreground">
        <span>Исходный аудиофайл уже очищен на сервере после завершения обработки.</span>
        {fallbackDuration != null && fallbackDuration > 0 && (
          <span className="font-mono tabular-nums shrink-0">{formatDuration(fallbackDuration)}</span>
        )}
      </div>
    )
  }

  const effectiveDuration = duration > 0 ? duration : fallbackDuration ?? 0
  const playbackRate = SPEED_STEPS[speedIdx]

  return (
    <div className="rounded-[var(--radius-sm)] border border-border bg-surface-subtle px-3.5 py-3 space-y-2.5">
      {resolvedSrc && (
        <audio
          ref={audioRef}
          src={resolvedSrc}
          preload="metadata"
          onLoadedMetadata={(e) => {
            const d = e.currentTarget.duration
            if (Number.isFinite(d) && d > 0) setDuration(d)
            e.currentTarget.playbackRate = playbackRate
            e.currentTarget.muted = muted
          }}
          onTimeUpdate={(e) => {
            const t = e.currentTarget.currentTime
            setCurrentTime(t)
            onTimeUpdate?.(t)
          }}
          onPlay={() => setPlaying(true)}
          onPause={() => setPlaying(false)}
          onEnded={() => setPlaying(false)}
          onError={() => setMediaError(true)}
        />
      )}

      <div className="flex flex-wrap items-center gap-2.5">
        <button
          type="button"
          onClick={togglePlay}
          disabled={!resolvedSrc || loadingAudio}
          aria-label={playing ? 'Пауза' : 'Воспроизвести'}
          className="w-9 h-9 rounded-full bg-primary text-primary-foreground hover:bg-primary-hover inline-flex items-center justify-center transition-colors cursor-pointer disabled:opacity-50 shrink-0"
        >
          {playing ? (
            <Pause className="w-4 h-4" aria-hidden="true" />
          ) : (
            <Play className="w-4 h-4 translate-x-0.25" aria-hidden="true" />
          )}
        </button>

        <button
          type="button"
          onClick={() => jumpBy(-5)}
          disabled={!resolvedSrc}
          aria-label="Назад на 5 секунд"
          className="w-8 h-8 rounded-[var(--radius-sm)] text-muted-foreground hover:text-foreground hover:bg-surface-raised inline-flex items-center justify-center transition-colors cursor-pointer disabled:opacity-40 shrink-0"
        >
          <RotateCcw className="w-3.5 h-3.5" aria-hidden="true" />
        </button>

        <button
          type="button"
          onClick={() => jumpBy(5)}
          disabled={!resolvedSrc}
          aria-label="Вперёд на 5 секунд"
          className="w-8 h-8 rounded-[var(--radius-sm)] text-muted-foreground hover:text-foreground hover:bg-surface-raised inline-flex items-center justify-center transition-colors cursor-pointer disabled:opacity-40 shrink-0"
        >
          <RotateCw className="w-3.5 h-3.5" aria-hidden="true" />
        </button>

        <div className="flex-1 min-w-[140px] flex items-center gap-2.5">
          <span className="text-xs font-mono tabular-nums text-foreground w-11 text-right shrink-0">
            {formatDuration(currentTime)}
          </span>
          <input
            type="range"
            min={0}
            max={effectiveDuration || 1}
            step={0.1}
            value={Math.min(currentTime, effectiveDuration || 1)}
            disabled={!resolvedSrc}
            aria-label="Позиция воспроизведения"
            onChange={(e) => {
              const val = Number(e.target.value)
              setCurrentTime(val)
              if (audioRef.current) {
                audioRef.current.currentTime = val
              }
              onTimeUpdate?.(val)
            }}
            className="studio-range flex-1 min-w-0"
          />
          <span className="text-xs font-mono tabular-nums text-muted-foreground w-11 shrink-0">
            {formatDuration(effectiveDuration)}
          </span>
        </div>

        <div className="flex items-center gap-1 shrink-0">
          <button
            type="button"
            onClick={cycleSpeed}
            aria-label={`Скорость воспроизведения ${playbackRate}x`}
            className="px-2 h-8 rounded-[var(--radius-sm)] border border-border bg-surface text-xs font-mono font-medium tabular-nums text-foreground hover:border-border-strong transition-colors cursor-pointer"
          >
            {playbackRate}×
          </button>

          <button
            type="button"
            onClick={toggleMute}
            aria-label={muted ? 'Включить звук' : 'Выключить звук'}
            className="w-8 h-8 rounded-[var(--radius-sm)] text-muted-foreground hover:text-foreground hover:bg-surface-raised inline-flex items-center justify-center transition-colors cursor-pointer"
          >
            {muted ? (
              <VolumeX className="w-4 h-4" aria-hidden="true" />
            ) : (
              <Volume2 className="w-4 h-4" aria-hidden="true" />
            )}
          </button>
        </div>
      </div>
    </div>
  )
}
