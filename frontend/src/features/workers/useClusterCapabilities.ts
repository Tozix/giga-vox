import { useEffect, useState } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { apiService } from '@/services/api'
import { subscribeSse, type SseConnectionState } from '@/services/sse'
import type { ClusterCapabilitiesResponse, SseWorkersUpdatedEvent } from '@/types/api'

export const clusterQueryKeys = {
  capabilities: ['cluster', 'capabilities'] as const,
  workers: ['cluster', 'workers'] as const,
  queueState: ['cluster', 'queue-state'] as const,
  health: ['cluster', 'health'] as const,
}

export function useClusterCapabilities(enabled = true) {
  const queryClient = useQueryClient()
  const [sseState, setSseState] = useState<SseConnectionState>('idle')

  useEffect(() => {
    if (!enabled) return
    const unsubscribe = subscribeSse({
      path: '/api/v1/transcription/events',
      onStateChange: setSseState,
      onWorkersUpdated: (payload: SseWorkersUpdatedEvent) => {
        queryClient.setQueryData<ClusterCapabilitiesResponse>(
          clusterQueryKeys.capabilities,
          (prev) => ({
            onlineWorkers: payload.onlineWorkers,
            totalSlots: payload.totalSlots,
            availableSlots: payload.availableSlots,
            diarizationAvailable: payload.diarizationAvailable,
            diarizationFeatureEnabled: payload.diarizationFeatureEnabled,
            diarizationReason: payload.diarizationAvailable
              ? null
              : !payload.diarizationFeatureEnabled
                ? 'disabled_by_feature_flag'
                : payload.onlineWorkers === 0
                  ? 'no_online_workers'
                  : 'no_capable_worker',
            models: prev?.models ?? ['v4_rnnt'],
            defaultModel: prev?.defaultModel ?? 'v4_rnnt',
          }),
        )
      },
      onTaskUpdated: () => {
        void queryClient.invalidateQueries({ queryKey: ['tasks'] })
      },
    })
    return unsubscribe
  }, [enabled, queryClient])

  const query = useQuery({
    queryKey: clusterQueryKeys.capabilities,
    queryFn: () => apiService.getClusterCapabilities(),
    enabled,
    staleTime: 10000,
    refetchInterval: sseState === 'open' ? 30000 : 10000,
    retry: 1,
  })

  return { ...query, sseState }
}
