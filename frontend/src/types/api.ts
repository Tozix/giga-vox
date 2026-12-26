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

// Tasks
export type TaskStatus = 'PENDING' | 'PROCESSING' | 'COMPLETED' | 'FAILED'

export type AsrModel = 'v4_rnnt' | 'v4_ctc' | 'multilingual_v2_rnnt'

export type LegacyAsrModel =
  | 'v2_ctc'
  | 'v2_rnnt'
  | 'v3_ctc'
  | 'v3_rnnt'
  | 'v3_e2e_ctc'
  | 'v3_e2e_rnnt'

export const DEFAULT_ASR_MODEL: AsrModel = 'v4_rnnt'

export const E2E_MODELS: string[] = [
  'v4_rnnt',
  'v4_ctc',
  'multilingual_v2_rnnt',
  'v3_e2e_ctc',
  'v3_e2e_rnnt',
]

export function isE2EModel(model: string | undefined): boolean {
  return model !== undefined && E2E_MODELS.includes(model)
}

export interface CreateTaskRequest {
  audioUrl?: string
  model?: string
  punctuationMode?: string
  diarizationEnabled?: boolean
  speakerMode?: string
  numSpeakers?: number
  maxSpeakers?: number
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
  lastStage?: string | null
  errorMessage?: string | null
  audioUrl?: string | null
  filePath?: string | null
  fileSize?: number | null
  durationSeconds?: number | null
  processingTime?: number | null
  textLength?: number | null
  taskParams?: CreateTaskRequest | null
  extendedResult?: ExtendedResult | null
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
}

// Statistics
export interface DailyStatistics {
  date: string
  requests: number
  audio_minutes: number
  text_characters: number
}

export interface TokenStatistics {
  total_requests: number
  total_audio_minutes: number
  total_text_characters: number
  total_tasks: number
  completed_tasks: number
  daily_statistics: DailyStatistics[]
}

// Workers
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
}

export interface QueueStateResponse {
  nodes: WorkerQueueState[]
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

export type PunctuationMode = 'none' | 'basic' | 'pro'

// Diarization segment
export interface DiarizationSegment {
  start: number
  end: number
  speaker: string
  text: string | null
}

// Extended result with diarization data
export interface ExtendedResult {
  raw_text: string
  normalized_text: string
  speaker_text: string
  speaker_text_with_timestamps: string
  segments: DiarizationSegment[]
  merged_segments?: DiarizationSegment[]
  diarization: {
    enabled: boolean
    backend: string | null
    selected_backend: string | null
    pipeline: string
    mode: string
    num_speakers: number | null
    max_speakers: number | null
    diarization_segments_count: number
    assigned_segments_count: number
    turn_profile?: {
      median_turn_sec: number
      p25_turn_sec: number
      short_turn_ratio: number
      turns_per_min: number
      avg_turn_sec: number
    }
    candidate_scores?: Array<{
      backend: string
      score: number
      segments: number
      time_sec: number
      selected?: boolean
      skipped?: boolean
      error?: string
    }>
    audio_profile?: {
      duration_sec: number
      channels: number
      sample_rate: number
      telephony_like: boolean
      speech_ratio?: number
      short_speech_ratio?: number
      speech_fragments_per_min?: number
    }
    runtime_profile?: {
      arch: string
      has_cuda: boolean
      pyannote_audio_device: string
      availability: Record<
        string,
        { available: boolean; reason: string }
      >
    }
    fallback_reason: string | null
    profile: string | null
    preprocessing_profile: string
    exclusive_diarization_used: boolean
    exclusive_segments_count: number
    pyannote_audio_diagnostics?: {
      is_v4: boolean
      regular_segments_count: number
      exclusive_segments_count: number
      timeline_choice: string
      use_exclusive_config: boolean
      model_id: string
      device: string
      local_model: boolean
    }
  }
  role_labeling?: {
    mode: string
    roles: Array<{
      speaker_id: number
      role: string
      confidence: number
      source: string
      confidence_breakdown?: Record<string, unknown>
    }>
  }
}
