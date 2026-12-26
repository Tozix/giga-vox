import type { DiarizationSegment, TaskResponse } from '@/types/api'
import { getRoleLabel } from '@/utils/format'

function pad(value: number, width = 2): string {
  return String(Math.floor(value)).padStart(width, '0')
}

function formatSubtitleTimestamp(seconds: number, separator: ',' | '.'): string {
  const safe = Math.max(0, Number.isFinite(seconds) ? seconds : 0)
  const totalMs = Math.round(safe * 1000)
  const hrs = Math.floor(totalMs / 3_600_000)
  const mins = Math.floor((totalMs % 3_600_000) / 60_000)
  const secs = Math.floor((totalMs % 60_000) / 1000)
  const millis = totalMs % 1000
  return `${pad(hrs)}:${pad(mins)}:${pad(secs)}${separator}${pad(millis, 3)}`
}

function getExportSegments(task: TaskResponse): DiarizationSegment[] {
  const merged = task.extendedResult?.merged_segments
  if (merged && merged.length > 0) return merged
  const segments = task.extendedResult?.segments
  if (segments && segments.length > 0) return segments
  const text = (task.transcriptText ?? '').trim()
  if (!text) return []
  return [
    {
      start: 0,
      end: Math.max(task.durationSeconds ?? 5, 1),
      speaker: 'Спикер 1',
      text,
    },
  ]
}

function formatSpeakerPrefix(segment: DiarizationSegment, includeSpeaker: boolean): string {
  if (!includeSpeaker) return ''
  const roleLabel = getRoleLabel(segment.role)
  const speakerName = roleLabel ? `${roleLabel} (${segment.speaker})` : segment.speaker
  return speakerName ? `${speakerName}: ` : ''
}

export function buildTxtExport(task: TaskResponse): string {
  const ext = task.extendedResult
  if (ext?.diarization?.enabled && ext.speaker_text) {
    return ext.speaker_text.trim()
  }
  return (task.transcriptText ?? ext?.normalized_text ?? ext?.raw_text ?? '').trim()
}

export function buildSrtExport(task: TaskResponse): string {
  const segments = getExportSegments(task)
  const includeSpeaker = Boolean(task.extendedResult?.diarization?.enabled)
  return segments
    .filter((s) => (s.text ?? '').trim().length > 0)
    .map((seg, idx) => {
      const start = formatSubtitleTimestamp(seg.start, ',')
      const end = formatSubtitleTimestamp(Math.max(seg.end, seg.start + 0.1), ',')
      const prefix = formatSpeakerPrefix(seg, includeSpeaker)
      return `${idx + 1}\n${start} --> ${end}\n${prefix}${(seg.text ?? '').trim()}`
    })
    .join('\n\n')
}

export function buildVttExport(task: TaskResponse): string {
  const segments = getExportSegments(task)
  const includeSpeaker = Boolean(task.extendedResult?.diarization?.enabled)
  const body = segments
    .filter((s) => (s.text ?? '').trim().length > 0)
    .map((seg) => {
      const start = formatSubtitleTimestamp(seg.start, '.')
      const end = formatSubtitleTimestamp(Math.max(seg.end, seg.start + 0.1), '.')
      const prefix = formatSpeakerPrefix(seg, includeSpeaker)
      return `${start} --> ${end}\n${prefix}${(seg.text ?? '').trim()}`
    })
    .join('\n\n')
  return `WEBVTT\n\n${body}\n`
}

export function buildJsonExport(task: TaskResponse): string {
  return JSON.stringify(
    {
      taskId: task.taskId,
      status: task.status,
      createdAt: task.createdAt,
      completedAt: task.completedAt ?? null,
      durationSeconds: task.durationSeconds ?? null,
      processingTime: task.processingTime ?? null,
      transcriptText: task.transcriptText ?? '',
      extendedResult: task.extendedResult ?? null,
    },
    null,
    2,
  )
}

export function downloadExportFile(content: string, filename: string, mimeType: string): void {
  const blob = new Blob([content], { type: `${mimeType};charset=utf-8` })
  const url = URL.createObjectURL(blob)
  const anchor = document.createElement('a')
  anchor.href = url
  anchor.download = filename
  document.body.appendChild(anchor)
  anchor.click()
  document.body.removeChild(anchor)
  URL.revokeObjectURL(url)
}

export function exportTask(task: TaskResponse, format: 'txt' | 'srt' | 'vtt' | 'json'): void {
  const shortId = task.taskId.slice(0, 8)
  if (format === 'txt') {
    downloadExportFile(buildTxtExport(task), `transcript-${shortId}.txt`, 'text/plain')
  } else if (format === 'srt') {
    downloadExportFile(buildSrtExport(task), `transcript-${shortId}.srt`, 'application/x-subrip')
  } else if (format === 'vtt') {
    downloadExportFile(buildVttExport(task), `transcript-${shortId}.vtt`, 'text/vtt')
  } else {
    downloadExportFile(buildJsonExport(task), `transcript-${shortId}.json`, 'application/json')
  }
}
