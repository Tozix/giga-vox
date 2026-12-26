import axios, { type AxiosError, type AxiosInstance, type AxiosProgressEvent } from 'axios'
import { config } from '@/config'
import type {
  ApiToken,
  AsrModel,
  ClusterCapabilitiesResponse,
  CreateTokenRequest,
  HealthResponse,
  LoginRequest,
  LoginResponse,
  MonitoringSummaryResponse,
  ProfileResponse,
  PunctuationMode,
  QueueStateResponse,
  ServerInfoResponse,
  SpeakerMode,
  TaskResponse,
  TaskStatsResponse,
  TasksPaginateResponse,
  TokenStatistics,
  TokensPaginateResponse,
  UpdateTokenRequest,
  WorkersPaginateResponse,
} from '@/types/api'

export interface SubmitTaskOptions {
  audioUrl?: string
  model?: AsrModel
  punctuationMode?: PunctuationMode
  diarizationEnabled?: boolean
  speakerMode?: SpeakerMode
  numSpeakers?: number
  maxSpeakers?: number
  onUploadProgress?: (percent: number) => void
}

interface ApiErrorPayload {
  message?: string | string[]
  code?: string
  error?: string
}

export function extractApiError(error: unknown, fallback = 'Произошла ошибка при обращении к серверу'): string {
  if (axios.isAxiosError<ApiErrorPayload>(error)) {
    const data = error.response?.data
    if (data?.code === 'DIARIZATION_DISABLED') {
      return 'Диаризация отключена на сервере (DIARIZATION_FEATURE_ENABLED=false)'
    }
    if (data?.code === 'DIARIZATION_UNAVAILABLE') {
      return 'Нет онлайн-воркеров с поддержкой диаризации'
    }
    if (Array.isArray(data?.message) && data.message.length > 0) {
      return data.message.join('. ')
    }
    if (typeof data?.message === 'string' && data.message.trim().length > 0) {
      return data.message
    }
    if (error.response?.status === 401) {
      return 'Сессия истекла или неверные учётные данные'
    }
    if (error.response?.status === 403) {
      return 'Недостаточно прав для выполнения действия'
    }
    if (error.response?.status === 409) {
      return 'Похожая задача уже обрабатывается в очереди'
    }
    if (error.response?.status === 413) {
      return 'Файл превышает максимально допустимый размер'
    }
    if (error.code === 'ECONNABORTED') {
      return 'Превышено время ожидания ответа сервера'
    }
    if (!error.response) {
      return 'Сервер недоступен. Проверьте подключение к API'
    }
  }
  if (error instanceof Error && error.message) {
    return error.message
  }
  return fallback
}

class ApiService {
  private api: AxiosInstance
  onUnauthorized: (() => void) | null = null

  constructor() {
    this.api = axios.create({
      baseURL: config.apiUrl,
      headers: { 'Content-Type': 'application/json' },
      timeout: 30000,
    })

    this.api.interceptors.request.use((cfg) => {
      const token = localStorage.getItem('admin_token')
      if (token) {
        cfg.headers.Authorization = `Bearer ${token}`
      }
      return cfg
    })

    this.api.interceptors.response.use(
      (res) => res,
      (error: AxiosError) => {
        if (error.response?.status === 401) {
          this.onUnauthorized?.()
        }
        return Promise.reject(error)
      },
    )
  }

  getAuthToken(): string | null {
    return localStorage.getItem('admin_token')
  }

  // ── Health & Info ─────────────────────────────────────
  async getHealth(): Promise<HealthResponse> {
    const res = await this.api.get<HealthResponse>('/api/health')
    return res.data
  }

  async getServerInfo(): Promise<ServerInfoResponse> {
    const res = await this.api.get<ServerInfoResponse>('/api/v1/info')
    return res.data
  }

  // ── Auth ──────────────────────────────────────────────
  async login(data: LoginRequest): Promise<LoginResponse> {
    const res = await this.api.post<LoginResponse>('/api/v1/auth/login', data)
    return res.data
  }

  async getProfile(): Promise<ProfileResponse> {
    const res = await this.api.get<ProfileResponse>('/api/v1/auth/profile')
    return res.data
  }

  async logout(): Promise<void> {
    try {
      await this.api.post('/api/v1/auth/logout')
    } catch {
      // Logout is stateless on client; ignore network errors
    }
  }

  // ── Tokens ────────────────────────────────────────────
  async getTokens(): Promise<ApiToken[]> {
    const res = await this.api.get<TokensPaginateResponse>('/api/v1/admin/tokens')
    return res.data.data ?? []
  }

  async getToken(id: string): Promise<ApiToken> {
    const res = await this.api.get<ApiToken>(`/api/v1/admin/tokens/${id}`)
    return res.data
  }

  async createToken(data: CreateTokenRequest): Promise<ApiToken> {
    const res = await this.api.post<ApiToken>('/api/v1/admin/tokens', data)
    return res.data
  }

  async updateToken(id: string, data: UpdateTokenRequest): Promise<ApiToken> {
    const res = await this.api.put<ApiToken>(`/api/v1/admin/tokens/${id}`, data)
    return res.data
  }

  async deleteToken(id: string): Promise<void> {
    await this.api.delete(`/api/v1/admin/tokens/${id}`)
  }

  async getTokenStatistics(id: string): Promise<TokenStatistics> {
    const res = await this.api.get<TokenStatistics>(`/api/v1/admin/tokens/${id}/statistics`)
    return res.data
  }

  // ── Transcription ─────────────────────────────────────
  async submitTask(file: File | null, opts: SubmitTaskOptions): Promise<TaskResponse> {
    const formData = new FormData()
    if (file) formData.append('file', file)
    if (opts.audioUrl) formData.append('audioUrl', opts.audioUrl)
    if (opts.model) formData.append('model', opts.model)
    if (opts.punctuationMode) {
      formData.append('punctuationMode', opts.punctuationMode)
    }
    formData.append('diarizationEnabled', String(Boolean(opts.diarizationEnabled)))
    if (opts.diarizationEnabled) {
      formData.append('speakerMode', opts.speakerMode ?? 'fixed_2')
      if (opts.numSpeakers != null) formData.append('numSpeakers', String(opts.numSpeakers))
      if (opts.maxSpeakers != null) formData.append('maxSpeakers', String(opts.maxSpeakers))
    }

    const res = await this.api.post<TaskResponse>('/api/v1/transcription/submit', formData, {
      headers: { 'Content-Type': 'multipart/form-data' },
      timeout: 180000,
      onUploadProgress: (evt: AxiosProgressEvent) => {
        if (evt.total && opts.onUploadProgress) {
          const pct = Math.min(100, Math.round((evt.loaded / evt.total) * 100))
          opts.onUploadProgress(pct)
        }
      },
    })
    return res.data
  }

  async transcribeUrl(
    opts: Omit<SubmitTaskOptions, 'onUploadProgress'> & { audioUrl: string },
  ): Promise<TaskResponse> {
    const payload: Record<string, unknown> = {
      audio_url: opts.audioUrl,
      diarization_enabled: Boolean(opts.diarizationEnabled),
    }
    if (opts.model !== undefined) payload.model = opts.model
    if (opts.punctuationMode !== undefined) payload.punctuation_mode = opts.punctuationMode
    if (opts.diarizationEnabled) {
      payload.speaker_mode = opts.speakerMode ?? 'fixed_2'
      if (opts.numSpeakers != null) payload.num_speakers = opts.numSpeakers
      if (opts.maxSpeakers != null) payload.max_speakers = opts.maxSpeakers
    }

    const res = await this.api.post<TaskResponse>('/api/v1/transcription/transcribe/url', payload)
    return res.data
  }

  async getTask(taskId: string): Promise<TaskResponse> {
    const res = await this.api.get<TaskResponse>(`/api/v1/transcription/task/${taskId}`)
    return res.data
  }

  async retryTask(taskId: string): Promise<TaskResponse> {
    const res = await this.api.post<TaskResponse>(`/api/v1/transcription/task/${taskId}/retry`)
    return res.data
  }

  async fetchTaskAudioBlob(taskId: string, signal?: AbortSignal): Promise<Blob | null> {
    try {
      const res = await this.api.get<Blob>(`/api/v1/transcription/task/${taskId}/audio`, {
        responseType: 'blob',
        signal,
      })
      return res.data
    } catch (err) {
      if (axios.isAxiosError(err) && err.response?.status === 404) {
        return null
      }
      throw err
    }
  }

  async getHistory(page = 1, limit = 20, status?: string): Promise<TasksPaginateResponse> {
    const res = await this.api.get<TasksPaginateResponse>('/api/v1/transcription/history', {
      params: { page, limit, ...(status ? { status } : {}) },
    })
    return res.data
  }

  async getStats(): Promise<TaskStatsResponse> {
    const res = await this.api.get<TaskStatsResponse>('/api/v1/transcription/stats')
    return res.data
  }

  async getAllTasks(page = 1, limit = 100, status?: string): Promise<TasksPaginateResponse> {
    const res = await this.api.get<TasksPaginateResponse>('/api/v1/transcription/all', {
      params: { page, limit, ...(status ? { status } : {}) },
    })
    return res.data
  }

  async getMonitoringSummary(): Promise<MonitoringSummaryResponse> {
    const res = await this.api.get<MonitoringSummaryResponse>('/api/v1/transcription/monitoring')
    return res.data
  }

  // ── Workers ───────────────────────────────────────────
  async getWorkers(): Promise<WorkersPaginateResponse> {
    const res = await this.api.get<WorkersPaginateResponse>('/api/v1/workers')
    return res.data
  }

  async getQueueState(): Promise<QueueStateResponse> {
    const res = await this.api.get<QueueStateResponse>('/api/v1/workers/queue-state')
    return res.data
  }

  async getClusterCapabilities(): Promise<ClusterCapabilitiesResponse> {
    const res = await this.api.get<ClusterCapabilitiesResponse>('/api/v1/workers/capabilities')
    return res.data
  }
}

export const apiService = new ApiService()
