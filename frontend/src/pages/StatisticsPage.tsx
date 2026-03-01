import { useState, useEffect } from 'react'
import { apiService } from '@/services/api'
import type { ApiToken, TokenStatistics, TaskStatsResponse } from '@/types/api'
import {
  LineChart,
  Line,
  BarChart,
  Bar,
  XAxis,
  YAxis,
  CartesianGrid,
  Tooltip,
  ResponsiveContainer,
} from 'recharts'
import dayjs from 'dayjs'

export const StatisticsPage = () => {
  const [tokens, setTokens] = useState<ApiToken[]>([])
  const [selectedTokenId, setSelectedTokenId] = useState<number | null>(null)
  const [tokenStats, setTokenStats] = useState<TokenStatistics | null>(null)
  const [globalStats, setGlobalStats] = useState<TaskStatsResponse | null>(null)
  const [loading, setLoading] = useState(true)
  const [loadingStats, setLoadingStats] = useState(false)
  const [error, setError] = useState('')

  useEffect(() => {
    const init = async () => {
      try {
        const [tkns, stats] = await Promise.all([apiService.getTokens(), apiService.getStats()])
        setTokens(tkns)
        setGlobalStats(stats)
        if (tkns.length > 0) setSelectedTokenId(tkns[0].id)
      } catch (err: any) {
        setError(err.response?.data?.message || 'Ошибка загрузки данных')
      } finally {
        setLoading(false)
      }
    }
    init()
  }, [])

  useEffect(() => {
    if (!selectedTokenId) { setTokenStats(null); return }
    const load = async () => {
      setLoadingStats(true)
      try {
        setTokenStats(await apiService.getTokenStatistics(selectedTokenId))
        setError('')
      } catch (err: any) {
        setError(err.response?.data?.message || 'Ошибка загрузки статистики')
      } finally {
        setLoadingStats(false)
      }
    }
    load()
  }, [selectedTokenId])

  const chartData =
    tokenStats?.daily_statistics
      ?.slice()
      .reverse()
      .map((s) => ({
        date: dayjs(s.date).format('DD.MM'),
        requests: s.requests,
        audioMin: Number(s.audio_minutes.toFixed(2)),
        textK: Math.round(s.text_characters / 1000),
      })) ?? []

  if (loading) {
    return (
      <div className="flex items-center justify-center h-64">
        <div className="h-10 w-10 rounded-full border-4 border-gray-700 border-t-indigo-500 animate-spin" />
      </div>
    )
  }

  const tooltipStyle = {
    contentStyle: {
      backgroundColor: '#111827',
      border: '1px solid #1f2937',
      borderRadius: '0.5rem',
      fontSize: '12px',
      color: '#d1d5db',
    },
    itemStyle: { color: '#d1d5db' },
    labelStyle: { color: '#9ca3af' },
  }

  return (
    <div className="space-y-8">
      <div>
        <h1 className="text-2xl font-bold text-white">Статистика</h1>
        <p className="mt-1 text-sm text-gray-500">Обзор использования платформы</p>
      </div>

      {error && (
        <div className="rounded-lg bg-red-500/10 border border-red-500/20 px-4 py-3">
          <p className="text-sm text-red-400">{error}</p>
        </div>
      )}

      {/* Global stats */}
      {globalStats && (
        <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
          {[
            { label: 'Всего задач', value: globalStats.total, color: 'text-indigo-400' },
            { label: 'Завершено', value: globalStats.completed, color: 'text-emerald-400' },
            { label: 'Ошибки', value: globalStats.failed, color: 'text-red-400' },
            { label: 'В очереди', value: globalStats.pending, color: 'text-amber-400' },
          ].map((item) => (
            <div key={item.label} className="rounded-xl border border-gray-800 bg-gray-900 p-4">
              <p className="text-xs text-gray-500 mb-1">{item.label}</p>
              <p className={`text-2xl font-bold ${item.color}`}>{item.value}</p>
            </div>
          ))}
        </div>
      )}

      {/* Token selector */}
      <div>
        <label className="block text-sm font-medium text-gray-400 mb-1.5">Статистика по токену</label>
        <select
          value={selectedTokenId ?? ''}
          onChange={(e) => setSelectedTokenId(Number(e.target.value) || null)}
          className="w-full sm:w-72 rounded-lg border border-gray-700 bg-gray-800 px-3.5 py-2.5 text-sm text-gray-200 focus:border-indigo-500 focus:ring-1 focus:ring-indigo-500 outline-none transition-colors"
        >
          <option value="">Выберите токен</option>
          {tokens.map((t) => (
            <option key={t.id} value={t.id}>
              {t.name ?? `Token #${t.id}`} {t.isActive ? '' : '(неактивен)'}
            </option>
          ))}
        </select>
      </div>

      {loadingStats ? (
        <div className="flex items-center justify-center h-40">
          <div className="h-8 w-8 rounded-full border-4 border-gray-700 border-t-indigo-500 animate-spin" />
        </div>
      ) : tokenStats ? (
        <div className="space-y-6">
          {/* Token summary */}
          <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
            {[
              { label: 'Запросов', value: tokenStats.total_requests, color: 'text-indigo-400' },
              { label: 'Минут аудио', value: tokenStats.total_audio_minutes.toFixed(1), color: 'text-emerald-400' },
              { label: 'Символов', value: `${Math.round(tokenStats.total_text_characters / 1000)}k`, color: 'text-purple-400' },
              { label: 'Задач', value: `${tokenStats.completed_tasks}/${tokenStats.total_tasks}`, color: 'text-amber-400' },
            ].map((item) => (
              <div key={item.label} className="rounded-xl border border-gray-800 bg-gray-900 p-4">
                <p className="text-xs text-gray-500 mb-1">{item.label}</p>
                <p className={`text-2xl font-bold ${item.color}`}>{item.value}</p>
              </div>
            ))}
          </div>

          {/* Charts */}
          {chartData.length > 0 && (
            <div className="grid gap-6 lg:grid-cols-2">
              <div className="rounded-xl border border-gray-800 bg-gray-900 p-5">
                <h3 className="text-sm font-medium text-gray-400 mb-4">Запросы по дням</h3>
                <ResponsiveContainer width="100%" height={220}>
                  <BarChart data={chartData}>
                    <CartesianGrid strokeDasharray="3 3" stroke="#1f2937" />
                    <XAxis dataKey="date" tick={{ fontSize: 11, fill: '#6b7280' }} />
                    <YAxis tick={{ fontSize: 11, fill: '#6b7280' }} />
                    <Tooltip {...tooltipStyle} />
                    <Bar dataKey="requests" fill="#6366f1" radius={[4, 4, 0, 0]} name="Запросы" />
                  </BarChart>
                </ResponsiveContainer>
              </div>

              <div className="rounded-xl border border-gray-800 bg-gray-900 p-5">
                <h3 className="text-sm font-medium text-gray-400 mb-4">Минуты аудио</h3>
                <ResponsiveContainer width="100%" height={220}>
                  <LineChart data={chartData}>
                    <CartesianGrid strokeDasharray="3 3" stroke="#1f2937" />
                    <XAxis dataKey="date" tick={{ fontSize: 11, fill: '#6b7280' }} />
                    <YAxis tick={{ fontSize: 11, fill: '#6b7280' }} />
                    <Tooltip {...tooltipStyle} />
                    <Line type="monotone" dataKey="audioMin" stroke="#10b981" strokeWidth={2} dot={{ fill: '#10b981', r: 3 }} name="Минуты" />
                  </LineChart>
                </ResponsiveContainer>
              </div>

              <div className="rounded-xl border border-gray-800 bg-gray-900 p-5 lg:col-span-2">
                <h3 className="text-sm font-medium text-gray-400 mb-4">Символов текста (тысячи)</h3>
                <ResponsiveContainer width="100%" height={220}>
                  <BarChart data={chartData}>
                    <CartesianGrid strokeDasharray="3 3" stroke="#1f2937" />
                    <XAxis dataKey="date" tick={{ fontSize: 11, fill: '#6b7280' }} />
                    <YAxis tick={{ fontSize: 11, fill: '#6b7280' }} />
                    <Tooltip {...tooltipStyle} />
                    <Bar dataKey="textK" fill="#8b5cf6" radius={[4, 4, 0, 0]} name="Тыс. символов" />
                  </BarChart>
                </ResponsiveContainer>
              </div>
            </div>
          )}

          {chartData.length === 0 && (
            <div className="rounded-xl border border-dashed border-gray-800 bg-gray-900/50 py-10 text-center">
              <p className="text-sm text-gray-600">Нет данных за последние 30 дней</p>
            </div>
          )}
        </div>
      ) : (
        <div className="rounded-xl border border-dashed border-gray-800 bg-gray-900/50 py-10 text-center">
          <p className="text-sm text-gray-600">Выберите токен для просмотра статистики</p>
        </div>
      )}
    </div>
  )
}
