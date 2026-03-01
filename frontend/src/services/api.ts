import { config } from "@/config";
import type {
  ApiToken,
  AsrModel,
  CreateTokenRequest,
  HealthResponse,
  LoginRequest,
  LoginResponse,
  PunctuationMode,
  TokenStatistics,
  TranscribeFileResponse,
  TranscribeUrlRequest,
  TranscribeUrlResponse,
  TranscriptionTask,
  UpdateTokenRequest,
  VerifyResponse,
  WorkerNode,
} from "@/types/api";
import { isE2EModel } from "@/types/api";
import axios, { AxiosError, AxiosInstance } from "axios";

class ApiService {
  private api: AxiosInstance;

  constructor() {
    this.api = axios.create({
      baseURL: config.apiUrl,
      headers: {
        "Content-Type": "application/json",
      },
    });

    // Request interceptor для добавления админского токена
    // НЕ добавляем токен для эндпоинтов транскрибации, так как там используется API токен
    this.api.interceptors.request.use((config) => {
      const url = config.url || "";
      const isTranscriptionEndpoint = url.startsWith("/api/v1/transcription");

      // Для эндпоинтов транскрибации не добавляем админский токен
      // Там используется API токен, который передается явно в headers
      if (isTranscriptionEndpoint) {
        return config;
      }

      // Для всех остальных эндпоинтов (админка, авторизация) добавляем админский токен
      const token = localStorage.getItem("admin_token");
      if (token) {
        config.headers.Authorization = `Bearer ${token}`;
      }

      return config;
    });

    // Response interceptor для обработки ошибок
    this.api.interceptors.response.use(
      (response) => response,
      (error: AxiosError) => {
        // Проверяем, что это админский эндпоинт, а не транскрибация
        const url = error.config?.url || "";
        const isAdminEndpoint =
          url.startsWith("/api/v1/admin") || url.startsWith("/api/v1/auth");

        if (error.response?.status === 401 && isAdminEndpoint) {
          // Токен истек или невалиден только для админских эндпоинтов
          localStorage.removeItem("admin_token");
          window.location.href = "/login";
        }
        return Promise.reject(error);
      },
    );
  }

  // Auth endpoints
  async login(data: LoginRequest): Promise<LoginResponse> {
    const response = await this.api.post<LoginResponse>(
      "/api/v1/auth/login",
      data,
    );
    return response.data;
  }

  async verify(token: string): Promise<VerifyResponse> {
    const response = await this.api.get<VerifyResponse>("/api/v1/auth/verify", {
      params: { token },
    });
    return response.data;
  }

  async logout(): Promise<void> {
    await this.api.post("/api/v1/auth/logout");
  }

  // Admin token endpoints
  async createToken(data: CreateTokenRequest): Promise<ApiToken> {
    const response = await this.api.post<ApiToken>(
      "/api/v1/admin/tokens",
      data,
    );
    return response.data;
  }

  async getTokens(): Promise<ApiToken[]> {
    const response = await this.api.get<any>("/api/v1/admin/tokens");
    return Array.isArray(response.data)
      ? response.data
      : response.data?.data || [];
  }

  async getToken(tokenId: number): Promise<ApiToken> {
    const response = await this.api.get<ApiToken>(
      `/api/v1/admin/tokens/${tokenId}`,
    );
    return response.data;
  }

  async updateToken(
    tokenId: number,
    data: UpdateTokenRequest,
  ): Promise<ApiToken> {
    const response = await this.api.put<ApiToken>(
      `/api/v1/admin/tokens/${tokenId}`,
      data,
    );
    return response.data;
  }

  async deleteToken(tokenId: number): Promise<void> {
    await this.api.delete(`/api/v1/admin/tokens/${tokenId}`);
  }

  async getTokenStatistics(tokenId: number): Promise<TokenStatistics> {
    const response = await this.api.get<TokenStatistics>(
      `/api/v1/admin/tokens/${tokenId}/statistics`,
    );
    return response.data;
  }

  // Workers endpoints
  async getWorkers(): Promise<WorkerNode[]> {
    const response = await this.api.get<any>("/api/v1/workers");
    return Array.isArray(response.data)
      ? response.data
      : response.data?.data || [];
  }

  // Transcription endpoints (используют API токен, не админский JWT)
  async transcribeFile(
    file: File,
    apiToken: string,
    punctuationMode: PunctuationMode = "basic",
    model?: AsrModel,
  ): Promise<TranscribeFileResponse> {
    const formData = new FormData();
    formData.append("file", file);
    if (model) {
      formData.append("model", model);
    }
    if (!isE2EModel(model)) {
      formData.append("punctuation_mode", punctuationMode);
    }

    const response = await this.api.post<TranscribeFileResponse>(
      "/api/v1/transcription/transcribe/file",
      formData,
      {
        headers: {
          "Content-Type": "multipart/form-data",
          Authorization: `Bearer ${apiToken}`,
        },
      },
    );
    return response.data;
  }

  async transcribeUrl(
    data: TranscribeUrlRequest,
    apiToken: string,
  ): Promise<TranscribeUrlResponse> {
    const body: Record<string, string> = { audio_url: data.audio_url };
    if (data.model) {
      body.model = data.model;
    }
    if (!isE2EModel(data.model)) {
      body.punctuation_mode = data.punctuation_mode ?? "basic";
    }
    const response = await this.api.post<TranscribeUrlResponse>(
      "/api/v1/transcription/transcribe/url",
      body,
      {
        headers: {
          Authorization: `Bearer ${apiToken}`,
        },
      },
    );
    return response.data;
  }

  async getTask(taskId: string, apiToken: string): Promise<TranscriptionTask> {
    const response = await this.api.get<TranscriptionTask>(
      `/api/v1/transcription/task/${taskId}`,
      {
        headers: {
          Authorization: `Bearer ${apiToken}`,
        },
      },
    );
    return response.data;
  }

  // Health endpoint
  async getHealth(): Promise<HealthResponse> {
    const response = await this.api.get<HealthResponse>("/api/v1/health");
    return response.data;
  }
}

export const apiService = new ApiService();
