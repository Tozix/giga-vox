import { useState, FormEvent, useEffect, useRef } from 'react'
import { apiService } from '@/services/api'
import type { TranscriptionTask, ApiToken, PunctuationMode, AsrModel } from '@/types/api'
import { isE2EModel } from '@/types/api'

const AudioPlayer: React.FC<{ src: string }> = ({ src }) => {
  const audioRef = useRef<HTMLAudioElement>(null)
  const [isPlaying, setIsPlaying] = useState(false)
  const [currentTime, setCurrentTime] = useState(0)
  const [duration, setDuration] = useState(0)
  const [volume, setVolume] = useState(1)

  useEffect(() => {
    const audio = audioRef.current
    if (!audio) return

    const updateTime = () => setCurrentTime(audio.currentTime)
    const updateDuration = () => setDuration(audio.duration)
    const handleEnded = () => setIsPlaying(false)

    audio.addEventListener('timeupdate', updateTime)
    audio.addEventListener('loadedmetadata', updateDuration)
    audio.addEventListener('ended', handleEnded)

    return () => {
      audio.removeEventListener('timeupdate', updateTime)
      audio.removeEventListener('loadedmetadata', updateDuration)
      audio.removeEventListener('ended', handleEnded)
    }
  }, [])

  const togglePlay = () => {
    const audio = audioRef.current
    if (!audio) return

    if (isPlaying) {
      audio.pause()
    } else {
      audio.play()
    }
    setIsPlaying(!isPlaying)
  }

  const handleSeek = (e: React.ChangeEvent<HTMLInputElement>) => {
    const audio = audioRef.current
    if (!audio) return

    const newTime = parseFloat(e.target.value)
    audio.currentTime = newTime
    setCurrentTime(newTime)
  }

  const handleVolumeChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const audio = audioRef.current
    if (!audio) return

    const newVolume = parseFloat(e.target.value)
    audio.volume = newVolume
    setVolume(newVolume)
  }

  const formatTime = (seconds: number) => {
    if (isNaN(seconds)) return '0:00'
    const mins = Math.floor(seconds / 60)
    const secs = Math.floor(seconds % 60)
    return `${mins}:${secs.toString().padStart(2, '0')}`
  }

  return (
    <div className="space-y-4">
      <audio ref={audioRef} src={src} />
      
      {/* Main Controls */}
      <div className="flex items-center space-x-4">
        <button
          onClick={togglePlay}
          className="flex-shrink-0 w-14 h-14 rounded-full bg-gradient-to-r from-blue-600 to-indigo-600 hover:from-blue-700 hover:to-indigo-700 text-white shadow-lg hover:shadow-xl transition-all duration-200 flex items-center justify-center focus:outline-none focus:ring-2 focus:ring-blue-500 focus:ring-offset-2"
        >
          {isPlaying ? (
            <svg className="w-6 h-6" fill="currentColor" viewBox="0 0 24 24">
              <path d="M6 4h4v16H6V4zm8 0h4v16h-4V4z" />
            </svg>
          ) : (
            <svg className="w-6 h-6 ml-1" fill="currentColor" viewBox="0 0 24 24">
              <path d="M8 5v14l11-7z" />
            </svg>
          )}
        </button>

        {/* Progress Bar */}
        <div className="flex-1">
          <input
            type="range"
            min="0"
            max={duration || 0}
            value={currentTime}
            onChange={handleSeek}
            className="w-full h-2 bg-gray-200 rounded-lg appearance-none cursor-pointer accent-blue-600"
            style={{
              background: `linear-gradient(to right, #3b82f6 0%, #3b82f6 ${(currentTime / duration) * 100}%, #e5e7eb ${(currentTime / duration) * 100}%, #e5e7eb 100%)`,
            }}
          />
          <div className="flex justify-between text-xs text-gray-500 mt-1">
            <span>{formatTime(currentTime)}</span>
            <span>{formatTime(duration)}</span>
          </div>
        </div>

        {/* Volume Control */}
        <div className="flex items-center space-x-2 flex-shrink-0">
          <svg className="w-5 h-5 text-gray-600" fill="currentColor" viewBox="0 0 24 24">
            {volume === 0 ? (
              <path d="M16.5 12c0-1.77-1.02-3.29-2.5-4.03v2.21l2.45 2.45c.03-.2.05-.41.05-.63zm2.5 0c0 .94-.2 1.82-.54 2.64l1.51 1.51C20.63 14.91 21 13.5 21 12c0-4.28-2.99-7.86-7-8.77v2.06c2.89.86 5 3.54 5 6.71zM4.27 3L3 4.27 7.73 9H3v6h4l5 5v-6.73l4.25 4.25c-.67.52-1.42.93-2.25 1.18v2.06c1.38-.31 2.63-.95 3.69-1.81L19.73 21 21 19.73l-9-9L4.27 3zM12 4L9.91 6.09 12 8.18V4z" />
            ) : (
              <path d="M3 9v6h4l5 5V4L7 9H3zm13.5 3c0-1.77-1.02-3.29-2.5-4.03v8.05c1.48-.73 2.5-2.25 2.5-4.02zM14 3.23v2.06c2.89.86 5 3.54 5 6.71s-2.11 5.85-5 6.71v2.06c4.01-.91 7-4.49 7-8.77s-2.99-7.86-7-8.77z" />
            )}
          </svg>
          <input
            type="range"
            min="0"
            max="1"
            step="0.01"
            value={volume}
            onChange={handleVolumeChange}
            className="w-20 h-2 bg-gray-200 rounded-lg appearance-none cursor-pointer accent-blue-600"
          />
        </div>
      </div>
    </div>
  )
}

const ASR_MODEL_OPTIONS: { value: AsrModel; label: string }[] = [
  { value: 'v2_ctc', label: 'V2 CTC' },
  { value: 'v2_rnnt', label: 'V2 RNN-T' },
  { value: 'v3_ctc', label: 'V3 CTC' },
  { value: 'v3_rnnt', label: 'V3 RNN-T' },
  { value: 'v3_e2e_ctc', label: 'V3 E2E CTC (пунктуация встроена)' },
  { value: 'v3_e2e_rnnt', label: 'V3 E2E RNN-T (пунктуация встроена)' },
]

export const TranscriptionPage = () => {
  const [tokens, setTokens] = useState<ApiToken[]>([])
  const [selectedTokenId, setSelectedTokenId] = useState<number | null>(null)
  const [selectedApiToken, setSelectedApiToken] = useState<string>('')
  const [file, setFile] = useState<File | null>(null)
  const [url, setUrl] = useState('')
  const [mode, setMode] = useState<'file' | 'url'>('file')
  const [selectedModel, setSelectedModel] = useState<AsrModel | ''>('')
  const [punctuationMode, setPunctuationMode] = useState<PunctuationMode>('basic')
  const [usedModel, setUsedModel] = useState<string | null>(null)
  const [task, setTask] = useState<TranscriptionTask | null>(null)
  const [loading, setLoading] = useState(false)
  const [tokensLoading, setTokensLoading] = useState(true)
  const [error, setError] = useState('')
  const [pollingInterval, setPollingInterval] = useState<number | null>(null)
  const [audioUrl, setAudioUrl] = useState<string | null>(null)
  const [copiedText, setCopiedText] = useState(false)
  const fileInputRef = useRef<HTMLInputElement>(null)

  useEffect(() => {
    loadTokens()
  }, [])

  useEffect(() => {
    if (tokens.length > 0 && selectedTokenId) {
      const token = tokens.find((t) => t.id === selectedTokenId)
      if (token && token.is_active) {
        setSelectedApiToken(token.token)
      }
    } else if (tokens.length > 0 && !selectedTokenId) {
      // Автоматически выбираем первый активный токен
      const activeToken = tokens.find((t) => t.is_active)
      if (activeToken) {
        setSelectedTokenId(activeToken.id)
        setSelectedApiToken(activeToken.token)
      }
    }
  }, [tokens, selectedTokenId])

  const loadTokens = async () => {
    try {
      setTokensLoading(true)
      const data = await apiService.getTokens()
      setTokens(data)
      setError('')
    } catch (err: any) {
      setError(err.response?.data?.detail || 'Ошибка загрузки токенов')
    } finally {
      setTokensLoading(false)
    }
  }

  useEffect(() => {
    // Очистка интервала при размонтировании
    return () => {
      if (pollingInterval) {
        clearInterval(pollingInterval)
      }
    }
  }, [pollingInterval])

  const startPolling = (taskId: string, apiToken: string) => {
    const interval = setInterval(async () => {
      try {
        const taskData = await apiService.getTask(taskId, apiToken)
        setTask(taskData)

        if (taskData.status === 'completed' || taskData.status === 'failed') {
          clearInterval(interval)
          setPollingInterval(null)
        }
      } catch (err: any) {
        setError(err.response?.data?.detail || 'Ошибка получения статуса задачи')
        clearInterval(interval)
        setPollingInterval(null)
      }
    }, 2000) // Опрос каждые 2 секунды

    setPollingInterval(interval)
  }

  const resetForm = () => {
    setFile(null)
    setUrl('')
    setTask(null)
    setError('')
    setCopiedText(false)
    setUsedModel(null)
    if (audioUrl) {
      URL.revokeObjectURL(audioUrl)
      setAudioUrl(null)
    }
    if (fileInputRef.current) {
      fileInputRef.current.value = ''
    }
  }

  // Очистка URL при размонтировании
  useEffect(() => {
    return () => {
      if (audioUrl && audioUrl.startsWith('blob:')) {
        URL.revokeObjectURL(audioUrl)
      }
    }
  }, [audioUrl])

  const handleFileSubmit = async (e: FormEvent) => {
    e.preventDefault()
    if (!file) {
      setError('Выберите файл')
      return
    }
    if (!selectedApiToken) {
      setError('Выберите API токен')
      return
    }

    setLoading(true)
    setError('')
    setTask(null)
    const submittedFile = file

    // Создаем URL для файла для последующего воспроизведения
    const fileUrl = URL.createObjectURL(submittedFile)
    setAudioUrl(fileUrl)

    // Очищаем форму сразу после отправки
    setFile(null)
    setUrl('')
    if (fileInputRef.current) {
      fileInputRef.current.value = ''
    }

    try {
      const model = selectedModel || undefined
      const response = await apiService.transcribeFile(
        submittedFile,
        selectedApiToken,
        punctuationMode,
        model
      )
      setUsedModel(response.model ?? null)
      startPolling(response.task_id, selectedApiToken)
    } catch (err: any) {
      setError(err.response?.data?.detail || 'Ошибка отправки файла')
    } finally {
      setLoading(false)
    }
  }

  const handleUrlSubmit = async (e: FormEvent) => {
    e.preventDefault()
    if (!url) {
      setError('Введите URL')
      return
    }
    if (!selectedApiToken) {
      setError('Выберите API токен')
      return
    }

    setLoading(true)
    setError('')
    setTask(null)
    const submittedUrl = url

    // Сохраняем URL для последующего воспроизведения
    setAudioUrl(submittedUrl)

    // Очищаем форму сразу после отправки
    setUrl('')
    setFile(null)

    try {
      const model = selectedModel || undefined
      const requestData = {
        audio_url: submittedUrl,
        model,
        ...(!isE2EModel(model) && { punctuation_mode: punctuationMode }),
      }
      const response = await apiService.transcribeUrl(requestData, selectedApiToken)
      setUsedModel(response.model ?? null)
      startPolling(response.task_id, selectedApiToken)
    } catch (err: any) {
      setError(err.response?.data?.detail || 'Ошибка отправки URL')
    } finally {
      setLoading(false)
    }
  }

  const formatDuration = (seconds: number | null) => {
    if (!seconds) return '-'
    const mins = Math.floor(seconds / 60)
    const secs = Math.floor(seconds % 60)
    return `${mins}:${secs.toString().padStart(2, '0')}`
  }

  const formatFileSize = (size: number | null) => {
    if (!size) return '-'
    if (size < 1024) return `${size.toFixed(2)} B`
    if (size < 1024 * 1024) return `${(size / 1024).toFixed(2)} KB`
    return `${(size / (1024 * 1024)).toFixed(2)} MB`
  }

  const isProcessing = task && (task.status === 'pending' || task.status === 'processing')
  const isCompleted = task && (task.status === 'completed' || task.status === 'failed')
  const showForm = !task || isCompleted

  return (
    <div className="px-4 py-6 sm:px-0">
      <div className="bg-white/80 backdrop-blur-xl shadow-2xl rounded-2xl border border-white/20 overflow-hidden">
        <div className="px-6 py-6 sm:px-8 sm:py-8">
          <div className="mb-8">
            <h1 className="text-3xl font-bold bg-gradient-to-r from-blue-600 to-indigo-600 bg-clip-text text-transparent">
              Транскрибация аудио
            </h1>
            <p className="mt-1 text-sm text-gray-600">Загрузите аудиофайл или укажите URL для транскрибации</p>
          </div>

          {/* Token Selector */}
          {showForm && (
            <div className="mb-6">
              <label htmlFor="token_select" className="block text-sm font-medium text-gray-700 mb-2">
                API Токен
              </label>
              {tokensLoading ? (
                <div className="text-sm text-gray-500">Загрузка токенов...</div>
              ) : tokens.length === 0 ? (
                <div className="p-4 bg-red-50 border border-red-200 rounded-xl">
                  <div className="text-sm text-red-800">
                    Нет доступных токенов. Создайте токен в разделе{' '}
                    <a href="/admin" className="font-medium underline hover:text-red-900">
                      Управление токенами
                    </a>
                  </div>
                </div>
              ) : (
                <select
                  id="token_select"
                  value={selectedTokenId || ''}
                  onChange={(e) => {
                    const tokenId = Number(e.target.value)
                    setSelectedTokenId(tokenId)
                    const token = tokens.find((t) => t.id === tokenId)
                    if (token) {
                      setSelectedApiToken(token.token)
                    }
                  }}
                  className="block w-full px-4 py-3 border border-gray-300 rounded-xl shadow-sm placeholder-gray-400 focus:outline-none focus:ring-2 focus:ring-blue-500 focus:border-transparent transition-all duration-200 bg-white"
                >
                  <option value="">Выберите токен</option>
                  {tokens
                    .filter((t) => t.is_active)
                    .map((token) => (
                      <option key={token.id} value={token.id}>
                        {token.name}
                      </option>
                    ))}
                </select>
              )}
            </div>
          )}

          {/* Model Selector */}
          {showForm && (
            <div className="mb-6">
              <label htmlFor="model_select" className="block text-sm font-medium text-gray-700 mb-2">
                Модель ASR
              </label>
              <select
                id="model_select"
                value={selectedModel}
                onChange={(e) => setSelectedModel((e.target.value || '') as AsrModel | '')}
                className="block w-full px-4 py-3 border border-gray-300 rounded-xl shadow-sm placeholder-gray-400 focus:outline-none focus:ring-2 focus:ring-blue-500 focus:border-transparent transition-all duration-200 bg-white"
              >
                <option value="">По умолчанию (из конфига сервера)</option>
                {ASR_MODEL_OPTIONS.map((opt) => (
                  <option key={opt.value} value={opt.value}>
                    {opt.label}
                  </option>
                ))}
              </select>
            </div>
          )}

          {/* Punctuation Mode Selector */}
          {showForm && (
            <div className="mb-6">
              <label className="block text-sm font-medium text-gray-700 mb-3">
                Режим восстановления пунктуации
              </label>
              {isE2EModel(selectedModel || undefined) ? (
                <p className="text-sm text-gray-600 px-4 py-3 bg-gray-50 rounded-xl border border-gray-200">
                  Для выбранной модели пунктуация встроена, настройка не используется
                </p>
              ) : (
              <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                <button
                  type="button"
                  onClick={() => setPunctuationMode('none')}
                  className={`px-4 py-3 rounded-xl font-medium transition-all duration-200 text-left border-2 ${
                    punctuationMode === 'none'
                      ? 'bg-gradient-to-r from-blue-50 to-indigo-50 border-blue-500 text-blue-700 shadow-md'
                      : 'bg-white border-gray-300 text-gray-700 hover:border-gray-400 hover:bg-gray-50'
                  }`}
                >
                  <div className="font-semibold mb-1">Без</div>
                  <div className="text-xs text-gray-600">Исходный текст как есть</div>
                </button>
                <button
                  type="button"
                  onClick={() => setPunctuationMode('basic')}
                  className={`px-4 py-3 rounded-xl font-medium transition-all duration-200 text-left border-2 ${
                    punctuationMode === 'basic'
                      ? 'bg-gradient-to-r from-blue-50 to-indigo-50 border-blue-500 text-blue-700 shadow-md'
                      : 'bg-white border-gray-300 text-gray-700 hover:border-gray-400 hover:bg-gray-50'
                  }`}
                >
                  <div className="font-semibold mb-1">Базовая</div>
                  <div className="text-xs text-gray-600">Рекомендуется</div>
                </button>
                <button
                  type="button"
                  onClick={() => setPunctuationMode('advanced')}
                  className={`px-4 py-3 rounded-xl font-medium transition-all duration-200 text-left border-2 ${
                    punctuationMode === 'advanced'
                      ? 'bg-gradient-to-r from-blue-50 to-indigo-50 border-blue-500 text-blue-700 shadow-md'
                      : 'bg-white border-gray-300 text-gray-700 hover:border-gray-400 hover:bg-gray-50'
                  }`}
                >
                  <div className="font-semibold mb-1">Расширенная</div>
                  <div className="text-xs text-gray-600">Более точная</div>
                </button>
              </div>
              )}
            </div>
          )}

          {/* Processing Loader */}
          {isProcessing && (
            <div className="py-16">
              <div className="flex flex-col items-center justify-center">
                <div className="relative mb-8">
                  <div className="w-24 h-24 border-4 border-blue-200 border-t-blue-600 rounded-full animate-spin shadow-lg"></div>
                  <div className="absolute inset-0 flex items-center justify-center">
                    <div className="w-12 h-12 bg-gradient-to-r from-blue-600 to-indigo-600 rounded-full flex items-center justify-center shadow-xl">
                      <span className="text-2xl">🎙️</span>
                    </div>
                  </div>
                </div>
                <div className="text-center">
                  <h3 className="text-2xl font-bold text-gray-900 mb-3">
                    {task.status === 'pending' ? 'Задача в очереди' : 'Обработка аудио'}
                  </h3>
                  <p className="text-base text-gray-600 mb-4">
                    {task.status === 'pending'
                      ? 'Ваш файл добавлен в очередь обработки'
                      : 'Идет транскрибация аудиофайла, пожалуйста подождите...'}
                  </p>
                  {task.task_id && (
                    <div className="inline-block px-4 py-2 bg-gray-100 rounded-lg">
                      <p className="text-xs text-gray-500 font-mono">{task.task_id}</p>
                    </div>
                  )}
                </div>
              </div>
            </div>
          )}

          {/* Error Display */}
          {error && showForm && (
            <div className="mb-4 rounded-md bg-red-50 p-4">
              <div className="text-sm text-red-800">{error}</div>
            </div>
          )}

          {/* Form */}
          {showForm && (
            <>
              {/* Mode Toggle */}
              <div className="mb-6">
              <div className="flex space-x-3">
                <button
                  type="button"
                  onClick={() => {
                    setMode('file')
                    resetForm()
                  }}
                  className={`px-6 py-3 rounded-xl font-medium transition-all duration-200 ${
                    mode === 'file'
                      ? 'bg-gradient-to-r from-blue-600 to-indigo-600 text-white shadow-lg shadow-blue-500/50'
                      : 'bg-gray-100 text-gray-700 hover:bg-gray-200'
                  }`}
                >
                  📁 Загрузка файла
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setMode('url')
                    resetForm()
                  }}
                  className={`px-6 py-3 rounded-xl font-medium transition-all duration-200 ${
                    mode === 'url'
                      ? 'bg-gradient-to-r from-blue-600 to-indigo-600 text-white shadow-lg shadow-blue-500/50'
                      : 'bg-gray-100 text-gray-700 hover:bg-gray-200'
                  }`}
                >
                  🔗 По URL
                </button>
              </div>
              </div>

              {/* File Upload Form */}
              {mode === 'file' && (
                <form onSubmit={handleFileSubmit} className="space-y-4">
                  <div>
                    <label htmlFor="file" className="block text-sm font-medium text-gray-700 mb-2">
                      Выберите аудиофайл
                    </label>
                    <input
                      ref={fileInputRef}
                      id="file"
                      type="file"
                      accept="audio/*"
                      onChange={(e) => setFile(e.target.files?.[0] || null)}
                      className="block w-full text-sm text-gray-500 file:mr-4 file:py-2 file:px-4 file:rounded-md file:border-0 file:text-sm file:font-semibold file:bg-blue-50 file:text-blue-700 hover:file:bg-blue-100"
                    />
                    {file && (
                      <p className="mt-2 text-sm text-gray-600">
                        Выбран файл: <span className="font-medium">{file.name}</span> (
                        {formatFileSize(file.size)})
                      </p>
                    )}
                  </div>
                  <button
                    type="submit"
                    disabled={loading || !file || !selectedApiToken}
                    className="w-full flex justify-center items-center py-4 px-6 border border-transparent rounded-xl shadow-lg text-base font-medium text-white bg-gradient-to-r from-blue-600 to-indigo-600 hover:from-blue-700 hover:to-indigo-700 focus:outline-none focus:ring-2 focus:ring-offset-2 focus:ring-blue-500 disabled:opacity-50 disabled:cursor-not-allowed transition-all duration-200 transform hover:-translate-y-0.5 hover:shadow-xl"
                  >
                    {loading ? (
                      <>
                        <svg
                          className="animate-spin -ml-1 mr-3 h-5 w-5 text-white"
                          xmlns="http://www.w3.org/2000/svg"
                          fill="none"
                          viewBox="0 0 24 24"
                        >
                          <circle
                            className="opacity-25"
                            cx="12"
                            cy="12"
                            r="10"
                            stroke="currentColor"
                            strokeWidth="4"
                          ></circle>
                          <path
                            className="opacity-75"
                            fill="currentColor"
                            d="M4 12a8 8 0 018-8V0C5.373 0 0 5.373 0 12h4zm2 5.291A7.962 7.962 0 014 12H0c0 3.042 1.135 5.824 3 7.938l3-2.647z"
                          ></path>
                        </svg>
                        Отправка...
                      </>
                    ) : (
                      <>
                        <span className="mr-2">🚀</span>
                        Начать транскрибацию
                      </>
                    )}
                  </button>
                </form>
              )}

              {/* URL Form */}
              {mode === 'url' && (
                <form onSubmit={handleUrlSubmit} className="space-y-4">
                  <div>
                    <label htmlFor="url" className="block text-sm font-medium text-gray-700 mb-2">
                      URL аудиофайла
                    </label>
                    <input
                      id="url"
                      type="url"
                      value={url}
                      onChange={(e) => setUrl(e.target.value)}
                      className="shadow-sm focus:ring-blue-500 focus:border-blue-500 block w-full sm:text-sm border-gray-300 rounded-md"
                      placeholder="https://example.com/audio.mp3"
                    />
                  </div>
                  <button
                    type="submit"
                    disabled={loading || !url || !selectedApiToken}
                    className="w-full flex justify-center items-center py-4 px-6 border border-transparent rounded-xl shadow-lg text-base font-medium text-white bg-gradient-to-r from-blue-600 to-indigo-600 hover:from-blue-700 hover:to-indigo-700 focus:outline-none focus:ring-2 focus:ring-offset-2 focus:ring-blue-500 disabled:opacity-50 disabled:cursor-not-allowed transition-all duration-200 transform hover:-translate-y-0.5 hover:shadow-xl"
                  >
                    {loading ? (
                      <>
                        <svg
                          className="animate-spin -ml-1 mr-3 h-5 w-5 text-white"
                          xmlns="http://www.w3.org/2000/svg"
                          fill="none"
                          viewBox="0 0 24 24"
                        >
                          <circle
                            className="opacity-25"
                            cx="12"
                            cy="12"
                            r="10"
                            stroke="currentColor"
                            strokeWidth="4"
                          ></circle>
                          <path
                            className="opacity-75"
                            fill="currentColor"
                            d="M4 12a8 8 0 018-8V0C5.373 0 0 5.373 0 12h4zm2 5.291A7.962 7.962 0 014 12H0c0 3.042 1.135 5.824 3 7.938l3-2.647z"
                          ></path>
                        </svg>
                        Отправка...
                      </>
                    ) : (
                      <>
                        <span className="mr-2">🚀</span>
                        Начать транскрибацию
                      </>
                    )}
                  </button>
                </form>
              )}
            </>
          )}

          {/* Task Result */}
          {isCompleted && (
            <div className="space-y-6">
              <div className="bg-gradient-to-br from-gray-50 to-blue-50 rounded-2xl p-8 border border-gray-200/50 shadow-xl">
                <div className="flex items-center justify-between mb-6">
                  <h2 className="text-2xl font-bold text-gray-900">Результат транскрибации</h2>
                  <span
                    className={`inline-flex items-center px-4 py-2 rounded-full text-sm font-semibold shadow-lg ${
                      task.status === 'completed'
                        ? 'bg-gradient-to-r from-green-500 to-green-600 text-white'
                        : 'bg-gradient-to-r from-red-500 to-red-600 text-white'
                    }`}
                  >
                    {task.status === 'completed' ? '✓ Завершено' : '✗ Ошибка'}
                  </span>
                </div>

                <div className="grid grid-cols-2 gap-4 mb-4">
                  <div>
                    <span className="text-sm text-gray-600">ID задачи:</span>
                    <p className="text-sm font-mono text-gray-900 break-all">{task.task_id}</p>
                  </div>
                  {usedModel && (
                    <div>
                      <span className="text-sm text-gray-600">Модель:</span>
                      <p className="text-sm font-medium text-gray-900">{usedModel}</p>
                    </div>
                  )}
                  {task.duration_seconds && (
                    <div>
                      <span className="text-sm text-gray-600">Длительность:</span>
                      <p className="text-sm font-medium text-gray-900">
                        {formatDuration(task.duration_seconds)}
                      </p>
                    </div>
                  )}
                  {task.file_size && (
                    <div>
                      <span className="text-sm text-gray-600">Размер файла:</span>
                      <p className="text-sm font-medium text-gray-900">
                        {formatFileSize(task.file_size)}
                      </p>
                    </div>
                  )}
                  {task.processing_time && (
                    <div>
                      <span className="text-sm text-gray-600">Время обработки:</span>
                      <p className="text-sm font-medium text-gray-900">
                        {task.processing_time.toFixed(2)} сек
                      </p>
                    </div>
                  )}
                </div>

                {task.error_message && (
                  <div className="mb-4 p-3 bg-red-50 border border-red-200 rounded-md">
                    <span className="text-sm font-medium text-red-800">Ошибка:</span>
                    <p className="mt-1 text-sm text-red-700">{task.error_message}</p>
                  </div>
                )}

                {/* Audio Player */}
                {audioUrl && (
                  <div className="mb-6">
                    <label className="block text-sm font-semibold text-gray-700 mb-3">
                      🎵 Аудиофайл:
                    </label>
                    <div className="bg-white rounded-xl border border-gray-200 shadow-lg p-6">
                      <AudioPlayer src={audioUrl} />
                    </div>
                  </div>
                )}

                {task.transcript_text && (
                  <div className="mt-6">
                    <label className="block text-sm font-semibold text-gray-700 mb-3">
                      Транскрибированный текст:
                    </label>
                    <div className="p-6 bg-white rounded-xl border border-gray-200 shadow-lg">
                      <p className="text-base text-gray-900 whitespace-pre-wrap leading-relaxed">
                        {task.transcript_text}
                      </p>
                      {task.text_length && (
                        <div className="mt-4 pt-4 border-t border-gray-200 flex items-center justify-between">
                          <span className="text-xs text-gray-500">Символов: {task.text_length}</span>
                          <button
                            onClick={async () => {
                              try {
                                await navigator.clipboard.writeText(task.transcript_text || '')
                                setCopiedText(true)
                                setTimeout(() => setCopiedText(false), 2000)
                              } catch (err) {
                                console.error('Ошибка копирования:', err)
                              }
                            }}
                            className={`text-xs px-3 py-1.5 rounded-lg transition-all duration-200 flex items-center space-x-1 ${
                              copiedText
                                ? 'text-green-700 bg-green-50 hover:bg-green-100'
                                : 'text-blue-600 bg-blue-50 hover:bg-blue-100 hover:text-blue-800'
                            }`}
                          >
                            {copiedText ? (
                              <>
                                <span>✓</span>
                                <span>Скопировано!</span>
                              </>
                            ) : (
                              <>
                                <span>📋</span>
                                <span>Копировать текст</span>
                              </>
                            )}
                          </button>
                        </div>
                      )}
                    </div>
                  </div>
                )}
              </div>

              <button
                onClick={resetForm}
                className="w-full flex justify-center items-center py-4 px-6 border border-transparent rounded-xl shadow-lg text-base font-medium text-white bg-gradient-to-r from-blue-600 to-indigo-600 hover:from-blue-700 hover:to-indigo-700 focus:outline-none focus:ring-2 focus:ring-offset-2 focus:ring-blue-500 transition-all duration-200 transform hover:-translate-y-0.5 hover:shadow-xl"
              >
                <span className="mr-2">🔄</span>
                Загрузить новый файл
              </button>
            </div>
          )}
        </div>
      </div>
    </div>
  )
}
