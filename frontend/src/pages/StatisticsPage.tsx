import { useState, useEffect } from 'react'
import { apiService } from '@/services/api'
import type { ApiToken, TokenStatistics } from '@/types/api'
import {
  LineChart,
  Line,
  BarChart,
  Bar,
  XAxis,
  YAxis,
  CartesianGrid,
  Tooltip,
  Legend,
  ResponsiveContainer,
} from 'recharts'
import dayjs from 'dayjs'

export const StatisticsPage = () => {
  const [tokens, setTokens] = useState<ApiToken[]>([])
  const [selectedTokenId, setSelectedTokenId] = useState<number | null>(null)
  const [statistics, setStatistics] = useState<TokenStatistics | null>(null)
  const [loading, setLoading] = useState(true)
  const [loadingStats, setLoadingStats] = useState(false)
  const [error, setError] = useState('')

  useEffect(() => {
    loadTokens()
  }, [])

  useEffect(() => {
    if (selectedTokenId) {
      loadStatistics(selectedTokenId)
    } else {
      setStatistics(null)
    }
  }, [selectedTokenId])

  const loadTokens = async () => {
    try {
      setLoading(true)
      const data = await apiService.getTokens()
      setTokens(data)
      if (data.length > 0 && !selectedTokenId) {
        setSelectedTokenId(data[0].id)
      }
      setError('')
    } catch (err: any) {
      setError(err.response?.data?.detail || 'Ошибка загрузки токенов')
    } finally {
      setLoading(false)
    }
  }

  const loadStatistics = async (tokenId: number) => {
    try {
      setLoadingStats(true)
      const data = await apiService.getTokenStatistics(tokenId)
      setStatistics(data)
      setError('')
    } catch (err: any) {
      setError(err.response?.data?.detail || 'Ошибка загрузки статистики')
    } finally {
      setLoadingStats(false)
    }
  }

  const formatChartDate = (dateString: string) => {
    try {
      return dayjs(dateString).format('DD.MM')
    } catch {
      return dateString
    }
  }

  if (loading) {
    return (
      <div className="flex justify-center items-center h-64">
        <div className="animate-spin rounded-full h-12 w-12 border-b-2 border-blue-600"></div>
      </div>
    )
  }

  const chartData =
    statistics?.daily_statistics
      .slice()
      .reverse()
      .map((stat) => ({
        date: formatChartDate(stat.date),
        requests: stat.requests,
        audioMinutes: Number(stat.audio_minutes.toFixed(2)),
        textCharacters: Math.round(stat.text_characters / 1000), // В тысячах
      })) || []

  return (
    <div className="px-4 py-6 sm:px-0">
      <div className="bg-white/80 backdrop-blur-xl shadow-2xl rounded-2xl border border-white/20 overflow-hidden">
        <div className="px-6 py-6 sm:px-8 sm:py-8">
          <div className="mb-8">
            <h1 className="text-3xl font-bold bg-gradient-to-r from-blue-600 to-indigo-600 bg-clip-text text-transparent">
              Статистика использования
            </h1>
            <p className="mt-1 text-sm text-gray-600">Просмотр статистики по API токенам</p>
          </div>

          {error && (
            <div className="mb-4 rounded-md bg-red-50 p-4">
              <div className="text-sm text-red-800">{error}</div>
            </div>
          )}

          {/* Token Selector */}
          <div className="mb-6">
            <label htmlFor="token_select" className="block text-sm font-medium text-gray-700 mb-2">
              Выберите токен
            </label>
            <select
              id="token_select"
              value={selectedTokenId || ''}
              onChange={(e) => setSelectedTokenId(Number(e.target.value) || null)}
              className="block w-full px-4 py-3 border border-gray-300 rounded-xl shadow-sm placeholder-gray-400 focus:outline-none focus:ring-2 focus:ring-blue-500 focus:border-transparent transition-all duration-200 bg-white"
            >
              <option value="">Выберите токен</option>
              {tokens.map((token) => (
                <option key={token.id} value={token.id}>
                  {token.name} {token.is_active ? '' : '(неактивен)'}
                </option>
              ))}
            </select>
          </div>

          {loadingStats ? (
            <div className="flex justify-center items-center h-64">
              <div className="relative">
                <div className="w-16 h-16 border-4 border-blue-200 border-t-blue-600 rounded-full animate-spin shadow-lg"></div>
                <div className="absolute inset-0 flex items-center justify-center">
                  <span className="text-2xl">📊</span>
                </div>
              </div>
            </div>
          ) : statistics ? (
            <div className="space-y-8">
              {/* Summary Cards */}
              <div className="grid grid-cols-1 gap-6 sm:grid-cols-2 lg:grid-cols-4">
                <div className="bg-gradient-to-br from-blue-50 to-blue-100 overflow-hidden shadow-xl rounded-2xl border border-blue-200/50 hover:shadow-2xl transition-all duration-200 transform hover:-translate-y-1">
                  <div className="p-6">
                    <div className="flex items-center justify-between">
                      <div>
                        <p className="text-sm font-medium text-blue-700 mb-1">Всего запросов</p>
                        <p className="text-3xl font-bold text-blue-900">
                          {statistics.total_requests}
                        </p>
                      </div>
                      <div className="text-4xl">📊</div>
                    </div>
                  </div>
                </div>

                <div className="bg-gradient-to-br from-green-50 to-green-100 overflow-hidden shadow-xl rounded-2xl border border-green-200/50 hover:shadow-2xl transition-all duration-200 transform hover:-translate-y-1">
                  <div className="p-6">
                    <div className="flex items-center justify-between">
                      <div>
                        <p className="text-sm font-medium text-green-700 mb-1">Минут аудио</p>
                        <p className="text-3xl font-bold text-green-900">
                          {statistics.total_audio_minutes.toFixed(1)}
                        </p>
                      </div>
                      <div className="text-4xl">🎵</div>
                    </div>
                  </div>
                </div>

                <div className="bg-gradient-to-br from-purple-50 to-purple-100 overflow-hidden shadow-xl rounded-2xl border border-purple-200/50 hover:shadow-2xl transition-all duration-200 transform hover:-translate-y-1">
                  <div className="p-6">
                    <div className="flex items-center justify-between">
                      <div>
                        <p className="text-sm font-medium text-purple-700 mb-1">Символов текста</p>
                        <p className="text-3xl font-bold text-purple-900">
                          {Math.round(statistics.total_text_characters / 1000)}k
                        </p>
                      </div>
                      <div className="text-4xl">📝</div>
                    </div>
                  </div>
                </div>

                <div className="bg-gradient-to-br from-yellow-50 to-yellow-100 overflow-hidden shadow-xl rounded-2xl border border-yellow-200/50 hover:shadow-2xl transition-all duration-200 transform hover:-translate-y-1">
                  <div className="p-6">
                    <div className="flex items-center justify-between">
                      <div>
                        <p className="text-sm font-medium text-yellow-700 mb-1">Завершено задач</p>
                        <p className="text-3xl font-bold text-yellow-900">
                          {statistics.completed_tasks} / {statistics.total_tasks}
                        </p>
                      </div>
                      <div className="text-4xl">✅</div>
                    </div>
                  </div>
                </div>
              </div>

              {/* Charts */}
              {chartData.length > 0 && (
                <>
                  <div className="bg-white rounded-2xl p-6 shadow-lg border border-gray-200">
                    <h2 className="text-xl font-bold text-gray-900 mb-6">
                      📈 Запросы по дням
                    </h2>
                    <ResponsiveContainer width="100%" height={300}>
                      <BarChart data={chartData}>
                        <CartesianGrid strokeDasharray="3 3" stroke="#e5e7eb" />
                        <XAxis dataKey="date" stroke="#6b7280" />
                        <YAxis stroke="#6b7280" />
                        <Tooltip
                          contentStyle={{
                            backgroundColor: 'white',
                            border: '1px solid #e5e7eb',
                            borderRadius: '0.75rem',
                            boxShadow: '0 10px 15px -3px rgba(0, 0, 0, 0.1)',
                          }}
                        />
                        <Legend />
                        <Bar dataKey="requests" fill="url(#blueGradient)" name="Запросы" radius={[8, 8, 0, 0]} />
                        <defs>
                          <linearGradient id="blueGradient" x1="0" y1="0" x2="0" y2="1">
                            <stop offset="5%" stopColor="#3b82f6" stopOpacity={0.9} />
                            <stop offset="95%" stopColor="#3b82f6" stopOpacity={0.3} />
                          </linearGradient>
                        </defs>
                      </BarChart>
                    </ResponsiveContainer>
                  </div>

                  <div className="bg-white rounded-2xl p-6 shadow-lg border border-gray-200">
                    <h2 className="text-xl font-bold text-gray-900 mb-6">
                      🎵 Минуты аудио по дням
                    </h2>
                    <ResponsiveContainer width="100%" height={300}>
                      <LineChart data={chartData}>
                        <CartesianGrid strokeDasharray="3 3" stroke="#e5e7eb" />
                        <XAxis dataKey="date" stroke="#6b7280" />
                        <YAxis stroke="#6b7280" />
                        <Tooltip
                          contentStyle={{
                            backgroundColor: 'white',
                            border: '1px solid #e5e7eb',
                            borderRadius: '0.75rem',
                            boxShadow: '0 10px 15px -3px rgba(0, 0, 0, 0.1)',
                          }}
                        />
                        <Legend />
                        <Line
                          type="monotone"
                          dataKey="audioMinutes"
                          stroke="#10b981"
                          strokeWidth={3}
                          name="Минуты аудио"
                          dot={{ fill: '#10b981', r: 5 }}
                          activeDot={{ r: 8 }}
                        />
                      </LineChart>
                    </ResponsiveContainer>
                  </div>

                  <div className="bg-white rounded-2xl p-6 shadow-lg border border-gray-200">
                    <h2 className="text-xl font-bold text-gray-900 mb-6">
                      📝 Символов текста по дням (тысячи)
                    </h2>
                    <ResponsiveContainer width="100%" height={300}>
                      <BarChart data={chartData}>
                        <CartesianGrid strokeDasharray="3 3" stroke="#e5e7eb" />
                        <XAxis dataKey="date" stroke="#6b7280" />
                        <YAxis stroke="#6b7280" />
                        <Tooltip
                          contentStyle={{
                            backgroundColor: 'white',
                            border: '1px solid #e5e7eb',
                            borderRadius: '0.75rem',
                            boxShadow: '0 10px 15px -3px rgba(0, 0, 0, 0.1)',
                          }}
                        />
                        <Legend />
                        <Bar dataKey="textCharacters" fill="url(#purpleGradient)" name="Тысячи символов" radius={[8, 8, 0, 0]} />
                        <defs>
                          <linearGradient id="purpleGradient" x1="0" y1="0" x2="0" y2="1">
                            <stop offset="5%" stopColor="#8b5cf6" stopOpacity={0.9} />
                            <stop offset="95%" stopColor="#8b5cf6" stopOpacity={0.3} />
                          </linearGradient>
                        </defs>
                      </BarChart>
                    </ResponsiveContainer>
                  </div>
                </>
              )}

              {chartData.length === 0 && (
                <div className="text-center py-12">
                  <p className="text-gray-500">Нет данных для отображения</p>
                </div>
              )}
            </div>
          ) : (
            <div className="text-center py-12">
              <p className="text-gray-500">Выберите токен для просмотра статистики</p>
            </div>
          )}
        </div>
      </div>
    </div>
  )
}

