// Auth types
export interface LoginRequest {
  username: string;
  password: string;
}

export interface LoginResponse {
  access_token: string;
  token_type: string;
  expires_in: number;
}

export interface VerifyResponse {
  valid: boolean;
  username?: string;
}

// Token types
export interface ApiToken {
  id: number;
  token: string;
  name: string;
  is_active: boolean;
  created_at: string;
  updated_at: string;
}

export interface CreateTokenRequest {
  name: string;
}

export interface UpdateTokenRequest {
  name?: string;
  is_active?: boolean;
}

// Transcription types
export type AsrModel =
  | "v2_ctc"
  | "v2_rnnt"
  | "v3_ctc"
  | "v3_rnnt"
  | "v3_e2e_ctc"
  | "v3_e2e_rnnt";

export const E2E_MODELS: AsrModel[] = ["v3_e2e_ctc", "v3_e2e_rnnt"];

export function isE2EModel(model: AsrModel | undefined): boolean {
  return model !== undefined && E2E_MODELS.includes(model);
}

export interface TranscriptionTask {
  task_id: string;
  status: "pending" | "processing" | "completed" | "failed";
  created_at: string;
  started_at: string | null;
  completed_at: string | null;
  transcript_text: string | null;
  text_length: number | null;
  processing_time: number | null;
  error_message: string | null;
  duration_seconds: number | null;
  file_size: number | null;
}

export interface TranscribeFileResponse {
  task_id: string;
  status: string;
  message: string;
  model?: string;
}

export interface TranscribeUrlRequest {
  audio_url: string;
  punctuation_mode?: "none" | "basic" | "advanced";
  model?: AsrModel;
}

export type PunctuationMode = "none" | "basic" | "advanced";

export interface TranscribeUrlResponse {
  task_id: string;
  status: string;
  message: string;
  model?: string;
}

// Statistics types
export interface DailyStatistics {
  date: string;
  requests: number;
  audio_minutes: number;
  text_characters: number;
}

export interface TokenStatistics {
  total_requests: number;
  total_audio_minutes: number;
  total_text_characters: number;
  total_tasks: number;
  completed_tasks: number;
  daily_statistics: DailyStatistics[];
}

// Workers types
export interface WorkerNode {
  id: number;
  nodeId: string;
  status: "ONLINE" | "OFFLINE" | "DRAINING";
  capacityCpu: number | null;
  capacityMemMb: number | null;
  maxQueue: number;
  activeJobs: number;
  lastSeenAt: string;
  version: string | null;
}

// Health types
export interface HealthResponse {
  status: string;
  scheduler_running: boolean;
  online_slaves: number;
  slave_ids: string[];
}

// API Response types
export interface ApiResponse<T> {
  data?: T;
  error?: string;
}
