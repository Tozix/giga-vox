// Auth
export interface LoginRequest {
  username: string
  password: string
}

export interface LoginResponse {
  access_token: string
}

export interface ProfileResponse {
  username: string
  type: string
  tokenId: string | null
}

// Health
export interface HealthResponse {
  status: 'healthy' | 'degraded'
  scheduler_running: boolean
  online_slaves: number
  slave_ids: string[]
  db: 'up' | 'down'
  onlineWorkers: number
  diarizationAvailable: boolean
  diarizationFeatureEnabled: boolean
}

// Server Info
export interface ServerInfoResponse {
  service: {
    name: string
    version: string
    engine: string
    runtime: string
  }
  auth: {
    scheme: string
    header: string
    queryTokenAllowed: boolean
    note: string
  }
  limits: {
    rateLimitMaxRequests: number
    rateLimitWindowSeconds: number
    maxFileSizeMb: number
    maxAudioDurationSeconds: number
    taskLeaseTimeoutSeconds: number
    maxTaskAttempts: number
    uploadRetentionHours: number
    supportedAudioFormats: string[]
  }
  queue: {
    mode: string
    storage: string
    autoRetryOnWorkerFailure: boolean
    maxAttempts: number
    diarizationUnavailableBehavior: string
  }
  cluster: {
    onlineWorkers: number
    totalSlots: number
    availableSlots: number
    models: string[]
    defaultModel: string
    legacyModelAliases: string[]
    punctuationModes: string[]
    diarizationFeatureEnabled: boolean
    diarizationAvailable: boolean
    diarizationReason: string | null
  }
  endpoints: {
    openapiJson: string
    openapiYaml: string
    swaggerUi: string
    health: string
    info: string
    submit: string
    transcribeFile: string
    transcribeUrl: string
    taskStatus: string
    taskRetry: string
    eventsStream: string
    taskEventsStream: string
  }
  integrationNotes: string[]
}

// Tokens
export interface ApiToken {
  id: string
  token: string
  name: string | null
  isActive: boolean
  createdAt: string
  updatedAt: string
}

export interface CreateTokenRequest {
  name: string
}

export interface UpdateTokenRequest {
  name?: string
  isActive?: boolean
}

export interface TokensPaginateResponse {
  data: ApiToken[]
  total: number
}

// Workers & Capabilities
export type WorkerDiarizationReason =
  | 'disabled_at_build'
  | 'disabled_by_config'
  | 'models_missing'
  | 'init_failed'
  | null

export type ClusterDiarizationReason =
  | 'disabled_by_feature_flag'
  | 'no_online_workers'
  | 'no_capable_worker'
  | null

export interface WorkerCapabilities {
  engine: string
  runtime: string
  device: string
  models: string[]
  default_model: string
  diarization: boolean
  diarization_build: boolean
  diarization_enabled: boolean
  diarization_reason: WorkerDiarizationReason
  voiceprints: boolean
  vad: string
  max_concurrent_jobs: number
}

export interface WorkerResources {
  active_jobs: number
  max_queue: number
  max_concurrent_jobs: number
  cpu_cores: number
  onnx_threads: number
  ffmpeg_threads: number
  mem_total_mb: number
  mem_rss_mb: number
  mem_pct: number
  uptime_sec: number
}

export interface ClusterCapabilitiesResponse {
  onlineWorkers: number
  totalSlots: number
  availableSlots: number
  diarizationAvailable: boolean
  diarizationFeatureEnabled: boolean
  diarizationReason: ClusterDiarizationReason
  models: string[]
  defaultModel: string
}

export interface WorkerNode {
  id: string
  nodeId: string
  status: 'ONLINE' | 'OFFLINE' | 'DRAINING'
  capacityCpu: number | null
  capacityMemMb: number | null
  maxQueue: number
  activeJobs: number
  lastSeenAt: string
  version: string | null
  isMaster: boolean
  registeredAt: string
  capabilities?: WorkerCapabilities | null
  metrics?: WorkerResources | null
}

export interface WorkersPaginateResponse {
  data: WorkerNode[]
  total: number
}

export interface WorkerQueueState {
  nodeId: string
  activeJobs: number
  runningTaskIds: string[]
  lastSeenAt: string
  maxQueue: number
  capabilities?: WorkerCapabilities | null
  memRssMb?: number | null
  memPct?: number | null
  memTotalMb?: number | null
  cpuCores?: number | null
  onnxThreads?: number | null
  version?: string | null
}

export interface QueueStateResponse {
  nodes: WorkerQueueState[]
}

// Tasks & Events
export type TaskStatus = 'PENDING' | 'PROCESSING' | 'COMPLETED' | 'FAILED'

export type TaskEventType =
  | 'CREATED'
  | 'ASSIGNED'
  | 'REASSIGNED'
  | 'COMPLETED'
  | 'FAILED'
  | 'LEASE_EXPIRED'

export type TaskStage =
  | 'downloading'
  | 'converting'
  | 'vad'
  | 'diarization'
  | 'transcribing'
  | 'saving_result'
  | string

export type AsrModel = 'v4_rnnt' | 'v4_ctc' | string

export type PunctuationMode = 'none' | 'basic' | 'pro' | 'e2e'

export type SpeakerMode = 'fixed_2' | 'auto'

export const DEFAULT_ASR_MODEL = 'v4_rnnt'

export interface TaskEvent {
  id?: string
  taskId?: string
  eventType: TaskEventType
  fromNode?: string | null
  toNode?: string | null
  reason?: string | null
  createdAt: string
}

export interface CreateTaskRequest {
  audioUrl?: string
  model?: string
  punctuationMode?: string
  diarizationEnabled?: boolean
  speakerMode?: SpeakerMode
  numSpeakers?: number
  maxSpeakers?: number
}

export interface DiarizationSegment {
  start: number
  end: number
  speaker: string
  role?: 'operator' | 'client' | string
  text: string | null
}

export interface ExtendedResult {
  raw_text: string
  normalized_text: string
  speaker_text: string
  speaker_text_with_timestamps: string
  model_requested?: string
  model_resolved?: string
  punctuation_mode?: string
  segments: DiarizationSegment[]
  merged_segments?: DiarizationSegment[]
  diarization?: {
    enabled: boolean
    backend: string | null
    selected_backend: string | null
    pipeline: string
    mode: string
    num_speakers: number | null
    max_speakers: number | null
    diarization_segments_count: number
    assigned_segments_count: number
    fallback_reason: string | null
    runtime_profile?: {
      engine?: string
      runtime?: string
      device?: string
      arch?: string
      onnx_threads?: number
    }
  }
  role_labeling?: {
    mode: string
    roles: Array<{
      speaker_id?: number
      speaker?: string
      role: string
      confidence?: number
      source?: string
    }>
  }
}

export interface TaskResponse {
  taskId: string
  status: TaskStatus
  transcriptText?: string | null
  createdAt: string
  completedAt?: string | null
  startedAt?: string | null
  assignedNodeId?: string | null
  progressPct?: number | null
  lastStage?: TaskStage | null
  errorMessage?: string | null
  audioUrl?: string | null
  filePath?: string | null
  fileSize?: number | null
  durationSeconds?: number | null
  processingTime?: number | null
  textLength?: number | null
  attempt?: number
  maxAttempts?: number
  taskParams?: CreateTaskRequest | null
  extendedResult?: ExtendedResult | null
  events?: TaskEvent[]
  tokenName?: string | null
  tokenValue?: string | null
}

export interface TasksPaginateResponse {
  data: TaskResponse[]
  total: number
}

export interface TaskStatsResponse {
  total: number
  completed: number
  failed: number
  pending: number
  processing?: number
}

export interface MonitoringSummaryResponse {
  activeTasks: TaskResponse[]
  stats: {
    total: number
    pending: number
    processing: number
    completed: number
    failed: number
  }
}

// Statistics
export interface DailyStatistics {
  date: string
  requests: number
  audio_minutes: number
  text_characters: number
}

export interface TokenStatistics {
  total_requests?: number
  total_audio_minutes?: number
  total_text_characters?: number
  total_characters?: number
  total_tasks?: number
  completed_tasks?: number
  daily_statistics?: DailyStatistics[]
}

// SSE Event Payloads
export interface SseTaskUpdatedEvent {
  taskId: string
  status: TaskStatus
  progressPct: number | null
  lastStage: TaskStage | null
  assignedNodeId: string | null
  durationSeconds: number | null
  errorMessage: string | null
  updatedAt: string
}

export interface SseTaskEventPayload {
  taskId: string
  eventType: TaskEventType
  fromNode: string | null
  toNode: string | null
  reason: string | null
  createdAt: string
}

export interface SseWorkersUpdatedEvent {
  onlineWorkers: number
  totalSlots: number
  availableSlots: number
  diarizationAvailable: boolean
  diarizationFeatureEnabled: boolean
}
