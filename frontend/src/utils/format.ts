import type {
  ClusterDiarizationReason,
  TaskEventType,
  TaskStage,
  TaskStatus,
  WorkerDiarizationReason,
} from '@/types/api'

const NBSP = '\u00A0'

const dateTimeFormatter = new Intl.DateTimeFormat('ru-RU', {
  day: '2-digit',
  month: '2-digit',
  year: 'numeric',
  hour: '2-digit',
  minute: '2-digit',
})

const shortTimeFormatter = new Intl.DateTimeFormat('ru-RU', {
  hour: '2-digit',
  minute: '2-digit',
  second: '2-digit',
})

const shortDateFormatter = new Intl.DateTimeFormat('ru-RU', {
  day: '2-digit',
  month: 'short',
})

const numberFormatter = new Intl.NumberFormat('ru-RU')

export function formatNumber(value: number | null | undefined): string {
  if (value == null || Number.isNaN(value)) return '—'
  return numberFormatter.format(value)
}

export function formatDateTime(value: string | null | undefined): string {
  if (!value) return '—'
  const date = new Date(value)
  if (Number.isNaN(date.getTime())) return '—'
  return dateTimeFormatter.format(date)
}

export function formatShortTime(value: string | null | undefined): string {
  if (!value) return '—'
  const date = new Date(value)
  if (Number.isNaN(date.getTime())) return '—'
  return shortTimeFormatter.format(date)
}

export function formatShortDate(value: string): string {
  const date = new Date(value)
  if (Number.isNaN(date.getTime())) return value
  return shortDateFormatter.format(date)
}

export function formatRelativeTime(value: string | null | undefined): string {
  if (!value) return '—'
  const date = new Date(value)
  if (Number.isNaN(date.getTime())) return '—'
  const diffSec = Math.round((Date.now() - date.getTime()) / 1000)
  if (diffSec < 10) return 'только что'
  if (diffSec < 60) return `${diffSec}${NBSP}с назад`
  const diffMin = Math.floor(diffSec / 60)
  if (diffMin < 60) return `${diffMin}${NBSP}мин назад`
  const diffHours = Math.floor(diffMin / 60)
  if (diffHours < 24) return `${diffHours}${NBSP}ч назад`
  return formatDateTime(value)
}

export function formatDuration(seconds: number | null | undefined): string {
  if (seconds == null || !Number.isFinite(seconds) || seconds < 0) return '—'
  const total = Math.floor(seconds)
  const hrs = Math.floor(total / 3600)
  const mins = Math.floor((total % 3600) / 60)
  const secs = total % 60
  if (hrs > 0) {
    return `${hrs}:${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`
  }
  return `${mins}:${String(secs).padStart(2, '0')}`
}

export function formatFileSize(bytes: number | null | undefined): string {
  if (bytes == null || !Number.isFinite(bytes) || bytes < 0) return '—'
  if (bytes < 1024) return `${bytes}${NBSP}Б`
  const kb = bytes / 1024
  if (kb < 1024) return `${kb.toFixed(1)}${NBSP}КБ`
  const mb = kb / 1024
  if (mb < 1024) return `${mb.toFixed(2)}${NBSP}МБ`
  return `${(mb / 1024).toFixed(2)}${NBSP}ГБ`
}

export function formatRtf(
  processingTime: number | null | undefined,
  durationSeconds: number | null | undefined,
): string {
  if (!processingTime || !durationSeconds || durationSeconds <= 0) return '—'
  return `${(processingTime / durationSeconds).toFixed(2)}×`
}

export function formatUptime(seconds: number | null | undefined): string {
  if (seconds == null || seconds < 0) return '—'
  const days = Math.floor(seconds / 86400)
  const hrs = Math.floor((seconds % 86400) / 3600)
  const mins = Math.floor((seconds % 3600) / 60)
  if (days > 0) return `${days}д ${hrs}ч`
  if (hrs > 0) return `${hrs}ч ${mins}м`
  return `${mins}м`
}

export function getStatusLabel(status: TaskStatus): string {
  switch (status) {
    case 'PENDING':
      return 'В очереди'
    case 'PROCESSING':
      return 'В работе'
    case 'COMPLETED':
      return 'Готово'
    case 'FAILED':
      return 'Ошибка'
  }
}

export function getStageLabel(stage: TaskStage | null | undefined): string {
  switch (stage) {
    case 'downloading':
      return 'Загрузка аудио'
    case 'converting':
      return 'Конвертация (16 кГц)'
    case 'vad':
      return 'Сегментация Silero VAD'
    case 'diarization':
      return 'Диаризация спикеров'
    case 'transcribing':
      return 'Распознавание GigaAM v4'
    case 'saving_result':
      return 'Сохранение результата'
    default:
      return stage ? stage : 'Ожидание воркера'
  }
}

export function getTaskEventLabel(type: TaskEventType): string {
  switch (type) {
    case 'CREATED':
      return 'Задача создана'
    case 'ASSIGNED':
      return 'Назначена воркеру'
    case 'REASSIGNED':
      return 'Переназначена'
    case 'COMPLETED':
      return 'Успешно завершена'
    case 'FAILED':
      return 'Завершена с ошибкой'
    case 'LEASE_EXPIRED':
      return 'Истёк таймаут воркера'
  }
}

export function getClusterDiarizationHint(
  reason: ClusterDiarizationReason | undefined,
  featureEnabled?: boolean,
): string {
  if (reason === 'disabled_by_feature_flag' || featureEnabled === false) {
    return 'Диаризация отключена на сервере (DIARIZATION_FEATURE_ENABLED=false)'
  }
  if (reason === 'no_online_workers') {
    return 'Нет подключённых онлайн-воркеров для оценки доступности диаризации'
  }
  if (reason === 'no_capable_worker') {
    return 'Нет онлайн-воркеров с активным модулем диаризации'
  }
  return 'Диаризация сейчас недоступна в кластере'
}

export function getWorkerDiarizationReasonLabel(reason: WorkerDiarizationReason | undefined): string {
  switch (reason) {
    case 'disabled_at_build':
      return 'Собрано без модуля диаризации'
    case 'disabled_by_config':
      return 'Отключено в конфигурации (DIARIZATION_ENABLED=false)'
    case 'models_missing':
      return 'Не найдены модели диаризации'
    case 'init_failed':
      return 'Ошибка инициализации модуля диаризации'
    default:
      return 'Активна'
  }
}

export function getRoleLabel(role: string | undefined): string | null {
  if (!role) return null
  const normalized = role.toLowerCase()
  if (normalized === 'operator') return 'Оператор'
  if (normalized === 'client') return 'Клиент'
  return role
}

export function getModelDisplayName(model: string): string {
  switch (model) {
    case 'v4_rnnt':
      return 'GigaAM v4 RNN-T'
    case 'v4_ctc':
      return 'GigaAM v4 CTC'
    default:
      return model
  }
}
