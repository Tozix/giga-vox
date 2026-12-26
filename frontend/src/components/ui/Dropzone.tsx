import { useRef, useState, type ChangeEvent, type DragEvent } from 'react'
import { FileAudio, Upload, X } from 'lucide-react'
import { formatDuration, formatFileSize } from '@/utils/format'

export interface DropzoneProps {
  file: File | null
  durationSeconds?: number | null
  onFileSelect: (file: File | null) => void
  accept?: string
  disabled?: boolean
  error?: string | null
  maxSizeLabel?: string
}

export function Dropzone({
  file,
  durationSeconds,
  onFileSelect,
  accept = 'audio/*,.mp3,.wav,.ogg,.m4a,.flac,.aac,.webm,.opus,.mp4',
  disabled = false,
  error,
  maxSizeLabel = 'до 200 МБ',
}: DropzoneProps) {
  const inputRef = useRef<HTMLInputElement | null>(null)
  const [dragging, setDragging] = useState(false)

  const handleFiles = (files: FileList | null) => {
    if (!files || files.length === 0) return
    const next = files[0]
    if (next) {
      onFileSelect(next)
    }
  }

  const handleChange = (e: ChangeEvent<HTMLInputElement>) => {
    handleFiles(e.target.files)
    e.target.value = ''
  }

  const handleDragOver = (e: DragEvent<HTMLDivElement>) => {
    e.preventDefault()
    if (!disabled) setDragging(true)
  }

  const handleDragLeave = (e: DragEvent<HTMLDivElement>) => {
    e.preventDefault()
    setDragging(false)
  }

  const handleDrop = (e: DragEvent<HTMLDivElement>) => {
    e.preventDefault()
    setDragging(false)
    if (disabled) return
    handleFiles(e.dataTransfer.files)
  }

  return (
    <div className="space-y-2 min-w-0">
      <div
        onDragOver={handleDragOver}
        onDragLeave={handleDragLeave}
        onDrop={handleDrop}
        className={[
          'relative rounded-[var(--radius-md)] border border-dashed p-5 transition-colors duration-150',
          dragging
            ? 'border-primary bg-primary-soft/50'
            : error
              ? 'border-destructive bg-destructive-soft/30'
              : 'border-border-strong bg-surface-subtle hover:border-primary/60',
          disabled ? 'opacity-60 pointer-events-none' : '',
        ].join(' ')}
      >
        <input
          ref={inputRef}
          type="file"
          accept={accept}
          disabled={disabled}
          onChange={handleChange}
          className="sr-only"
          aria-label="Выбрать аудиофайл"
        />

        {file ? (
          <div className="flex items-center justify-between gap-3 min-w-0">
            <div className="flex items-center gap-3 min-w-0">
              <div className="w-10 h-10 rounded-[var(--radius-sm)] bg-primary-soft text-primary flex items-center justify-center shrink-0">
                <FileAudio className="w-5 h-5" aria-hidden="true" />
              </div>
              <div className="min-w-0">
                <p className="text-sm font-medium text-foreground truncate" title={file.name}>
                  {file.name}
                </p>
                <div className="flex flex-wrap items-center gap-x-2.5 gap-y-0.5 text-xs text-muted-foreground tabular-nums mt-0.5">
                  <span>{formatFileSize(file.size)}</span>
                  {durationSeconds != null && durationSeconds > 0 && (
                    <>
                      <span aria-hidden="true">·</span>
                      <span className="font-mono">{formatDuration(durationSeconds)}</span>
                    </>
                  )}
                </div>
              </div>
            </div>

            <div className="flex items-center gap-1.5 shrink-0">
              <button
                type="button"
                onClick={() => inputRef.current?.click()}
                disabled={disabled}
                className="px-2.5 h-8 text-xs font-medium rounded-[var(--radius-sm)] border border-border bg-surface text-foreground hover:bg-surface-raised transition-colors cursor-pointer"
              >
                Заменить
              </button>
              <button
                type="button"
                onClick={() => onFileSelect(null)}
                disabled={disabled}
                aria-label="Убрать выбранный файл"
                className="w-8 h-8 inline-flex items-center justify-center rounded-[var(--radius-sm)] text-muted-foreground hover:text-destructive hover:bg-destructive-soft transition-colors cursor-pointer"
              >
                <X className="w-4 h-4" aria-hidden="true" />
              </button>
            </div>
          </div>
        ) : (
          <button
            type="button"
            disabled={disabled}
            onClick={() => inputRef.current?.click()}
            className="w-full flex flex-col items-center justify-center text-center py-4 gap-2 cursor-pointer focus-visible:outline-none"
          >
            <div className="w-11 h-11 rounded-[var(--radius-md)] bg-surface-raised border border-border flex items-center justify-center text-primary">
              <Upload className="w-5 h-5" aria-hidden="true" />
            </div>
            <div className="space-y-1">
              <p className="text-sm font-medium text-foreground">
                Перетащите аудиофайл сюда или <span className="text-primary underline underline-offset-4">выберите на диске</span>
              </p>
              <p className="text-xs text-muted-foreground">
                WAV, MP3, OGG, M4A, FLAC, OPUS, WEBM · {maxSizeLabel}
              </p>
            </div>
          </button>
        )}
      </div>

      {error && (
        <p role="alert" className="text-xs text-destructive">
          {error}
        </p>
      )}
    </div>
  )
}
