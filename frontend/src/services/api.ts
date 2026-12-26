import { config } from '@/config'
import type {
  ApiToken,
  CreateTokenRequest,
  LoginRequest,
  LoginResponse,
  MonitoringSummaryResponse,
  PunctuationMode,
  AsrModel,
  ProfileResponse,
  QueueStateResponse,
  TaskResponse,
  TaskStatsResponse,
  TasksPaginateResponse,
  TokenStatistics,
  TokensPaginateResponse,
  UpdateTokenRequest,
  WorkersPaginateResponse,
} from '@/types/api'
import { isE2EModel } from '@/types/api'
import axios, { type AxiosError, type AxiosInstance } from 'axios'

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

  // ── Auth ──────────────────────────────────────────────
  async login(data: LoginRequest): Promise<LoginResponse> {
    const res = await this.api.post<LoginResponse>('/api/v1/auth/login', data)
    return res.data
  }

  async getProfile(): Promise<ProfileResponse> {
    const res = await this.api.get<ProfileResponse>('/api/v1/auth/profile')
    return res.data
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
  async submitTask(
    file: File | null,
    opts: {
      audioUrl?: string
      model?: AsrModel
      punctuationMode?: PunctuationMode
      diarizationEnabled?: boolean
      speakerMode?: 'fixed_2' | 'auto'
      numSpeakers?: number
      maxSpeakers?: number
    },
  ): Promise<TaskResponse> {
    const formData = new FormData()
    if (file) formData.append('file', file)
    if (opts.audioUrl) formData.append('audioUrl', opts.audioUrl)
    if (opts.model) formData.append('model', opts.model)
    if (opts.punctuationMode) {
      formData.append('punctuationMode', opts.punctuationMode)
    } else if (!isE2EModel(opts.model)) {
      formData.append('punctuationMode', 'basic')
    }
    formData.append('diarizationEnabled', String(!!opts.diarizationEnabled))
    if (opts.diarizationEnabled) {
      formData.append('speakerMode', opts.speakerMode ?? 'fixed_2')
      if (opts.numSpeakers != null) formData.append('numSpeakers', String(opts.numSpeakers))
      if (opts.maxSpeakers != null) formData.append('maxSpeakers', String(opts.maxSpeakers))
    }

    const res = await this.api.post<TaskResponse>('/api/v1/transcription/submit', formData, {
      headers: { 'Content-Type': 'multipart/form-data' },
    })
    return res.data
  }

  async getTask(taskId: string): Promise<TaskResponse> {
    const res = await this.api.get<TaskResponse>(`/api/v1/transcription/task/${taskId}`)
    return res.data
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
      timeout: 30000,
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
    const res = await this.api.get<QueueStateResponse>('/api/v1/workers/queue-state', {
      timeout: 30000,
    })
    return res.data
  }
}

export const apiService = new ApiService()
