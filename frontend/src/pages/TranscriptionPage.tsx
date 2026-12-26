import { apiService } from '@/services/api'
import type {
  AsrModel,
  DiarizationSegment,
  PunctuationMode,
  TaskResponse,
} from '@/types/api'
import { DEFAULT_ASR_MODEL, isE2EModel } from '@/types/api'
import { type FormEvent, useEffect, useRef, useState } from 'react'
import { Link } from 'react-router-dom'

const ASR_MODEL_OPTIONS: { value: AsrModel; label: string }[] = [
  {
    value: 'v4_rnnt',
    label: 'GigaAM v4 RNN-T (RU/EN, встроенная пунктуация, рекомендуется)',
  },
  {
    value: 'v4_ctc',
    label: 'GigaAM v4 CTC (RU/EN, быстрая, встроенная пунктуация)',
  },
  {
    value: 'multilingual_v2_rnnt',
    label: 'GigaAM Multilingual v2 RNN-T (21 язык, встроенная пунктуация)',
  },
]

const PUNCTUATION_OPTIONS: {
  value: PunctuationMode;
  label: string;
  desc: string;
}[] = [
  { value: "none", label: "Без пунктуации", desc: "Исходный текст" },
  { value: "basic", label: "Базовая", desc: "Рекомендуется" },
  { value: "pro", label: "Расширенная", desc: "Более точная" },
];

// Consistent pastel colours per speaker index
const SPEAKER_COLORS = [
  {
    bg: "bg-indigo-500/10 border-indigo-500/20",
    text: "text-indigo-400",
    badge: "bg-indigo-500/20 text-indigo-300",
  },
  {
    bg: "bg-emerald-500/10 border-emerald-500/20",
    text: "text-emerald-400",
    badge: "bg-emerald-500/20 text-emerald-300",
  },
  {
    bg: "bg-amber-500/10 border-amber-500/20",
    text: "text-amber-400",
    badge: "bg-amber-500/20 text-amber-300",
  },
  {
    bg: "bg-rose-500/10 border-rose-500/20",
    text: "text-rose-400",
    badge: "bg-rose-500/20 text-rose-300",
  },
  {
    bg: "bg-cyan-500/10 border-cyan-500/20",
    text: "text-cyan-400",
    badge: "bg-cyan-500/20 text-cyan-300",
  },
  {
    bg: "bg-violet-500/10 border-violet-500/20",
    text: "text-violet-400",
    badge: "bg-violet-500/20 text-violet-300",
  },
];

function getSpeakerColor(speaker: string, indexMap: Map<string, number>) {
  if (!indexMap.has(speaker)) {
    indexMap.set(speaker, indexMap.size);
  }
  return SPEAKER_COLORS[indexMap.get(speaker)! % SPEAKER_COLORS.length];
}

function fmtTs(s: number) {
  const m = Math.floor(s / 60);
  const sec = Math.floor(s % 60);
  return `${m}:${String(sec).padStart(2, "0")}`;
}

interface DiarizationResultProps {
  segments: DiarizationSegment[];
  speakerText: string;
  copiedText: boolean;
  onCopy: () => void;
}

function getDisplayedDiarizationSegments(task: TaskResponse): DiarizationSegment[] {
  const extended = task.extendedResult;
  if (!extended) return [];
  if (extended.merged_segments && extended.merged_segments.length > 0) {
    return extended.merged_segments;
  }
  return extended.segments || [];
}

const DiarizationResult = ({
  segments,
  speakerText,
  copiedText,
  onCopy,
}: DiarizationResultProps) => {
  const [view, setView] = useState<"segments" | "text">("segments");
  const indexMap = new Map<string, number>();
  // Pre-populate map in order of appearance for consistent colours
  segments.forEach((s) => {
    if (!indexMap.has(s.speaker)) indexMap.set(s.speaker, indexMap.size);
  });

  return (
    <div>
      <div className="flex items-center justify-between mb-3">
        <div className="flex items-center gap-3">
          <p className="text-sm font-medium text-gray-400">Диаризация</p>
          <div className="flex rounded-lg overflow-hidden border border-gray-700 text-xs">
            <button
              type="button"
              onClick={() => setView("segments")}
              className={`px-3 py-1.5 transition-colors ${view === "segments" ? "bg-gray-700 text-gray-200" : "text-gray-500 hover:text-gray-300"}`}
            >
              Сегменты
            </button>
            <button
              type="button"
              onClick={() => setView("text")}
              className={`px-3 py-1.5 transition-colors ${view === "text" ? "bg-gray-700 text-gray-200" : "text-gray-500 hover:text-gray-300"}`}
            >
              Текст
            </button>
          </div>
        </div>
        <button
          type="button"
          onClick={onCopy}
          className={`text-xs rounded-md px-2.5 py-1 transition-colors ${
            copiedText
              ? "bg-emerald-500/10 text-emerald-400"
              : "bg-gray-800 text-gray-400 hover:text-gray-300"
          }`}
        >
          {copiedText ? "Скопировано" : "Копировать"}
        </button>
      </div>

      {view === "segments" ? (
        <div className="space-y-2">
          {segments.map((seg, i) => {
            const color = getSpeakerColor(seg.speaker, indexMap);
            return (
              <div
                key={i}
                className={`rounded-lg border ${color.bg} p-3 flex gap-3`}
              >
                <div className="shrink-0 pt-0.5">
                  <span
                    className={`inline-block rounded px-2 py-0.5 text-[10px] font-bold ${color.badge}`}
                  >
                    {seg.speaker}
                  </span>
                </div>
                <div className="flex-1 min-w-0">
                  <p className="text-sm text-gray-200 leading-relaxed">
                    {seg.text || "—"}
                  </p>
                  <p className="text-[10px] text-gray-600 mt-1">
                    {fmtTs(seg.start)} – {fmtTs(seg.end)}
                  </p>
                </div>
              </div>
            );
          })}
        </div>
      ) : (
        <div className="rounded-lg bg-gray-800/50 border border-gray-800 p-4">
          <p className="text-sm text-gray-200 whitespace-pre-wrap leading-relaxed font-mono">
            {speakerText}
          </p>
        </div>
      )}
    </div>
  );
};

export const TranscriptionPage = () => {
  const [files, setFiles] = useState<File[]>([]);
  const [url, setUrl] = useState("");
  const [mode, setMode] = useState<"file" | "url">("file");
  const [model, setModel] = useState<AsrModel>(DEFAULT_ASR_MODEL)
  const [punctuation, setPunctuation] = useState<PunctuationMode>('basic')

  // Diarization
  const [diarizationEnabled, setDiarizationEnabled] = useState(false);
  const [speakerMode, setSpeakerMode] = useState<"fixed_2" | "auto">("fixed_2");
  const [numSpeakers, setNumSpeakers] = useState<number>(2);
  const [maxSpeakers, setMaxSpeakers] = useState<number>(6);

  const [tasks, setTasks] = useState<TaskResponse[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");
  const [copiedText, setCopiedText] = useState<string | null>(null);

  // Array of audio URLs for preview
  const [audioUrls, setAudioUrls] = useState<string[]>([]);

  // Ref for holding all active intervals
  const pollingRefs = useRef<Record<string, number>>({});
  const fileInputRef = useRef<HTMLInputElement>(null);
  const submitGuardRef = useRef(false);

  useEffect(() => {
    return () => {
      Object.values(pollingRefs.current).forEach(window.clearInterval)
    }
  }, [])

  useEffect(() => {
    return () => {
      audioUrls.forEach((u) => {
        if (u.startsWith('blob:')) URL.revokeObjectURL(u)
      })
    }
  }, [audioUrls])

  const startPolling = (taskId: string) => {
    const interval = window.setInterval(async () => {
      try {
        const data = await apiService.getTask(taskId);
        setTasks((prev) => prev.map((t) => (t.taskId === taskId ? data : t)));

        if (data.status === "COMPLETED" || data.status === "FAILED") {
          clearInterval(interval);
          delete pollingRefs.current[taskId];
        }
      } catch {
        // Silent catch for polling
      }
    }, 2000);
    pollingRefs.current[taskId] = interval;
  };

  const resetForm = () => {
    setTasks([]);
    setError("");
    setFiles([]);
    setUrl("");
    setCopiedText(null);

    // Cleanup generated object URLs
    audioUrls.forEach((url) => {
      if (url.startsWith("blob:")) URL.revokeObjectURL(url);
    });
    setAudioUrls([]);

    if (fileInputRef.current) fileInputRef.current.value = "";
  };

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();

    if (submitGuardRef.current) {
      return;
    }
    submitGuardRef.current = true;

    setError("");
    setLoading(true);
    setTasks([]);
    setCopiedText(null);

    // Clear old polling intervals just in case
    Object.values(pollingRefs.current).forEach(window.clearInterval);
    pollingRefs.current = {};

    try {
      const taskParams = {
        model,
        punctuationMode: isE2EModel(model)
          ? punctuation === 'none'
            ? ('none' as PunctuationMode)
            : undefined
          : punctuation,
        diarizationEnabled,
        speakerMode: diarizationEnabled ? speakerMode : undefined,
        numSpeakers:
          diarizationEnabled && speakerMode === "fixed_2"
            ? numSpeakers
            : undefined,
        maxSpeakers:
          diarizationEnabled && speakerMode === "auto"
            ? maxSpeakers
            : undefined,
      };

      if (mode === "file") {
        if (files.length === 0) {
          setError("Выберите хотя бы один файл");
          setLoading(false);
          return;
        }

        // Generate blob URLs for preview
        const newAudioUrls = files.map((f) => URL.createObjectURL(f));
        setAudioUrls(newAudioUrls);

        // Save references before clearing
        const submittedFiles = [...files];
        setFiles([]);
        if (fileInputRef.current) fileInputRef.current.value = "";

        // Start all tasks concurrently
        const initialTasks = await Promise.all(
          submittedFiles.map((f) => apiService.submitTask(f, taskParams)),
        );
        setTasks(initialTasks);

        // Start polling for all tasks
        initialTasks.forEach((t) => startPolling(t.taskId));
      } else {
        if (!url) {
          setError("Введите URL");
          setLoading(false);
          return;
        }
        const submittedUrl = url;
        setAudioUrls([url]);
        setUrl("");

        const res = await apiService.submitTask(null, {
          audioUrl: submittedUrl,
          ...taskParams,
        });
        setTasks([res]);
        startPolling(res.taskId);
      }
    } catch (err: any) {
      setError(err.response?.data?.message || "Ошибка отправки задачи");
    } finally {
      setLoading(false);
      submitGuardRef.current = false;
    }
  };

  const fmt = (s: number | null | undefined) => {
    if (s == null) return "-";
    return fmtTs(s);
  };

  const fmtSize = (b: number | null | undefined) => {
    if (b == null) return "-";
    if (b < 1024) return `${b} B`;
    if (b < 1024 * 1024) return `${(b / 1024).toFixed(1)} KB`;
    return `${(b / (1024 * 1024)).toFixed(1)} MB`;
  };

  const isProcessing =
    tasks.length > 0 &&
    tasks.some((t) => t.status === "PENDING" || t.status === "PROCESSING");
  const isDone =
    tasks.length > 0 &&
    tasks.every((t) => t.status === "COMPLETED" || t.status === "FAILED");
  const showForm = tasks.length === 0 || isDone;

  const handleCopyText = async (task: TaskResponse, taskId: string) => {
    const extended = task?.extendedResult;
    const hasSegments = getDisplayedDiarizationSegments(task).length > 0;
    const hasDiarization =
      extended?.diarization?.enabled &&
      hasSegments &&
      !extended.diarization.fallback_reason;

    let text = "";
    if (hasDiarization) {
      text =
        extended!.speaker_text_with_timestamps || extended!.speaker_text || "";
    } else {
      text = task?.transcriptText || "";
    }
    await navigator.clipboard.writeText(text);
    setCopiedText(taskId);
    setTimeout(() => setCopiedText(null), 2000);
  };

  // Calculate batch totals
  const totalDuration = tasks.reduce(
    (acc, t) => acc + (t.durationSeconds || 0),
    0,
  );
  const totalProcessingTime = tasks.reduce(
    (acc, t) => acc + (t.processingTime || 0),
    0,
  );
  const totalFiles = tasks.length;

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-2xl font-bold text-white">Транскрибация</h1>
        <p className="mt-1 text-sm text-gray-500">
          Загрузите аудиофайл или укажите URL для распознавания речи
        </p>
      </div>

      {/* Processing indicator (show if any task is still processing) */}
      {isProcessing && !isDone && (
        <div className="rounded-xl border border-gray-800 bg-gray-900 p-12">
          <div className="flex flex-col items-center text-center">
            <div className="h-16 w-16 rounded-full border-4 border-gray-700 border-t-indigo-500 animate-spin mb-6" />
            <h3 className="text-lg font-semibold text-white mb-1">
              Обработка файлов (
              {
                tasks.filter(
                  (t) => t.status === "COMPLETED" || t.status === "FAILED",
                ).length
              }{" "}
              / {tasks.length})
            </h3>
            <p className="text-sm text-gray-500 mb-6">
              Идёт транскрибация файлов, пожалуйста подождите...
            </p>
            <Link
              to="/tasks"
              className="text-sm text-indigo-400 hover:text-indigo-300 underline mb-4"
            >
              Перейти к списку задач в работе →
            </Link>

            <div className="w-full max-w-md space-y-3 mt-4 text-left">
              {tasks.map((task, idx) => (
                <div
                  key={task.taskId}
                  className="bg-gray-800/50 p-3 rounded-lg border border-gray-800"
                >
                  <div className="flex justify-between items-center mb-1">
                    <span
                      className="text-sm text-gray-300 font-mono truncate mr-2"
                      title={task.taskId}
                    >
                      Файл {idx + 1} ({task.taskId.slice(0, 8)})
                    </span>
                    <span className="text-xs font-semibold px-2 py-0.5 rounded-full whitespace-nowrap bg-gray-700 text-gray-300">
                      {task.status}
                    </span>
                  </div>
                  {task.progressPct != null && task.status === "PROCESSING" && (
                    <div className="mt-2">
                      <div className="flex justify-between items-center text-xs text-gray-500 mb-1">
                        <span>
                          {task.lastStage === "loading_audio" && "Загрузка аудио"}
                          {task.lastStage === "diarization" && "Диаризация"}
                          {task.lastStage === "transcribing" && "Транскрибация"}
                          {task.lastStage === "saving_result" && "Сохранение"}
                          {task.lastStage && !["loading_audio", "diarization", "transcribing", "saving_result"].includes(task.lastStage) && task.lastStage}
                        </span>
                        <span>{Math.round(task.progressPct)}%</span>
                      </div>
                      <div className="h-1.5 w-full rounded-full bg-gray-900">
                        <div
                          className="h-1.5 rounded-full bg-indigo-500 transition-[width] duration-500"
                          style={{ width: `${task.progressPct}%` }}
                        />
                      </div>
                      {task.durationSeconds != null && task.durationSeconds > 0 && (
                        <p className="text-xs text-gray-500 mt-1">
                          Длительность: {(task.durationSeconds / 60).toFixed(1)} мин
                        </p>
                      )}
                    </div>
                  )}
                </div>
              ))}
            </div>
          </div>
        </div>
      )}

      {/* Error */}
      {error && showForm && (
        <div
          role="alert"
          aria-live="polite"
          className="rounded-lg bg-red-500/10 border border-red-500/20 px-4 py-3"
        >
          <p className="text-sm text-red-400">{error}</p>
        </div>
      )}

      {/* Form */}
      {showForm && !isDone && (
        <div className="rounded-xl border border-gray-800 bg-gray-900 p-6 space-y-6">
          {/* Mode toggle */}
          <div className="flex gap-2">
            {(["file", "url"] as const).map((m) => (
              <button
                key={m}
                type="button"
                onClick={() => {
                  setMode(m);
                  resetForm();
                }}
                className={`rounded-lg px-4 py-2 text-sm font-medium transition-colors ${
                  mode === m
                    ? "bg-indigo-600 text-white"
                    : "bg-gray-800 text-gray-400 hover:text-gray-300"
                }`}
              >
                {m === "file" ? "Загрузка файла" : "По URL"}
              </button>
            ))}
          </div>

          {/* Model */}
          <div>
            <label
              htmlFor="asr-model-select"
              className="block text-sm font-medium text-gray-400 mb-1.5"
            >
              Модель ASR
            </label>
            <select
              id="asr-model-select"
              value={model}
              onChange={(e) => setModel(e.target.value as AsrModel)}
              className="w-full rounded-lg border border-gray-700 bg-gray-800 px-3.5 py-2.5 text-sm text-gray-200 focus:border-indigo-500 focus:ring-1 focus:ring-indigo-500 outline-none transition-colors"
            >
              {ASR_MODEL_OPTIONS.map((o) => (
                <option key={o.value} value={o.value}>
                  {o.label}
                </option>
              ))}
            </select>
          </div>

          {/* Punctuation */}
          {isE2EModel(model) ? (
            <div className="rounded-lg border border-indigo-500/20 bg-indigo-500/5 p-4 space-y-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="text-sm font-medium text-gray-300">
                  Пунктуация и нормализация
                </span>
                <span className="inline-flex items-center rounded-full border border-indigo-500/30 bg-indigo-500/15 px-2.5 py-0.5 text-xs font-medium text-indigo-300">
                  Встроена в GigaAM v4
                </span>
              </div>
              <p className="text-xs text-gray-400 leading-relaxed">
                Пунктуация, регистр и числа встроены в e2e-голову GigaAM v4. При
                необходимости можно получить сырой текст (raw) без знаков
                препинания.
              </p>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                <button
                  type="button"
                  onClick={() => setPunctuation('basic')}
                  className={`rounded-lg border px-3 py-2.5 text-left transition-colors ${
                    punctuation !== 'none'
                      ? 'border-indigo-500 bg-indigo-500/10 text-indigo-300'
                      : 'border-gray-700 bg-gray-800/80 text-gray-400 hover:border-gray-600'
                  }`}
                >
                  <p className="text-sm font-medium">Встроенная (e2e)</p>
                  <p className="text-xs mt-0.5 text-gray-500">
                    Пунктуация, регистр и числа (рекомендуется)
                  </p>
                </button>
                <button
                  type="button"
                  onClick={() => setPunctuation('none')}
                  className={`rounded-lg border px-3 py-2.5 text-left transition-colors ${
                    punctuation === 'none'
                      ? 'border-indigo-500 bg-indigo-500/10 text-indigo-300'
                      : 'border-gray-700 bg-gray-800/80 text-gray-400 hover:border-gray-600'
                  }`}
                >
                  <p className="text-sm font-medium">Без пунктуации (raw)</p>
                  <p className="text-xs mt-0.5 text-gray-500">
                    Сырой текст из raw-головы модели
                  </p>
                </button>
              </div>
            </div>
          ) : (
            <div>
              <label className="block text-sm font-medium text-gray-400 mb-2">
                Пунктуация
              </label>
              <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
                {PUNCTUATION_OPTIONS.map((o) => (
                  <button
                    key={o.value}
                    type="button"
                    onClick={() => setPunctuation(o.value)}
                    className={`rounded-lg border px-3 py-2.5 text-left transition-colors ${
                      punctuation === o.value
                        ? 'border-indigo-500 bg-indigo-500/10 text-indigo-400'
                        : 'border-gray-700 bg-gray-800 text-gray-400 hover:border-gray-600'
                    }`}
                  >
                    <p className="text-sm font-medium">{o.label}</p>
                    <p className="text-xs mt-0.5 text-gray-500">{o.desc}</p>
                  </button>
                ))}
              </div>
            </div>
          )}

          {/* Diarization toggle */}
          <div className="rounded-lg border border-gray-700 bg-gray-800/50 p-4 space-y-4">
            <button
              type="button"
              onClick={() => setDiarizationEnabled(!diarizationEnabled)}
              className="flex items-center justify-between w-full"
            >
              <div>
                <p className="text-sm font-medium text-gray-300 text-left">
                  Диаризация спикеров
                </p>
                <p className="text-xs text-gray-600 text-left mt-0.5">
                  Разделение речи по голосам
                </p>
              </div>
              <div
                className={`relative inline-flex h-5 w-9 shrink-0 rounded-full transition-colors ${
                  diarizationEnabled ? "bg-indigo-600" : "bg-gray-700"
                }`}
              >
                <span
                  className={`pointer-events-none inline-block h-4 w-4 rounded-full bg-white shadow transform transition-transform my-0.5 ${
                    diarizationEnabled ? "translate-x-4" : "translate-x-0.5"
                  }`}
                />
              </div>
            </button>

            {diarizationEnabled && (
              <div className="space-y-4 pt-1 border-t border-gray-700">
                {/* Speaker mode */}
                <div>
                  <label className="block text-xs font-medium text-gray-500 mb-2 uppercase tracking-wider">
                    Режим определения спикеров
                  </label>
                  <div className="grid grid-cols-2 gap-2">
                    <button
                      type="button"
                      onClick={() => setSpeakerMode("fixed_2")}
                      className={`rounded-lg border px-3 py-2.5 text-left transition-colors ${
                        speakerMode === "fixed_2"
                          ? "border-indigo-500 bg-indigo-500/10 text-indigo-400"
                          : "border-gray-700 text-gray-400 hover:border-gray-600"
                      }`}
                    >
                      <p className="text-sm font-medium">Фиксированное число</p>
                      <p className="text-xs mt-0.5 text-gray-500">
                        Точное количество спикеров
                      </p>
                    </button>
                    <button
                      type="button"
                      onClick={() => setSpeakerMode("auto")}
                      className={`rounded-lg border px-3 py-2.5 text-left transition-colors ${
                        speakerMode === "auto"
                          ? "border-indigo-500 bg-indigo-500/10 text-indigo-400"
                          : "border-gray-700 text-gray-400 hover:border-gray-600"
                      }`}
                    >
                      <p className="text-sm font-medium">Авто</p>
                      <p className="text-xs mt-0.5 text-gray-500">
                        Определяется автоматически
                      </p>
                    </button>
                  </div>
                </div>

                {speakerMode === "fixed_2" ? (
                  <div>
                    <label className="block text-xs font-medium text-gray-500 mb-1.5">
                      Количество спикеров:{" "}
                      <span className="text-indigo-400">{numSpeakers}</span>
                    </label>
                    <input
                      type="range"
                      min={1}
                      max={10}
                      value={numSpeakers}
                      onChange={(e) => setNumSpeakers(Number(e.target.value))}
                      className="w-full accent-indigo-500"
                    />
                    <div className="flex justify-between text-xs text-gray-600 mt-0.5">
                      <span>1</span>
                      <span>10</span>
                    </div>
                  </div>
                ) : (
                  <div>
                    <label className="block text-xs font-medium text-gray-500 mb-1.5">
                      Максимум спикеров:{" "}
                      <span className="text-indigo-400">{maxSpeakers}</span>
                    </label>
                    <input
                      type="range"
                      min={2}
                      max={12}
                      value={maxSpeakers}
                      onChange={(e) => setMaxSpeakers(Number(e.target.value))}
                      className="w-full accent-indigo-500"
                    />
                    <div className="flex justify-between text-xs text-gray-600 mt-0.5">
                      <span>2</span>
                      <span>12</span>
                    </div>
                  </div>
                )}
              </div>
            )}
          </div>

          <form onSubmit={handleSubmit} className="space-y-4">
            {mode === "file" ? (
              <div>
                <label className="block text-sm font-medium text-gray-400 mb-1.5">
                  Аудиофайлы (один или несколько)
                </label>
                <input
                  ref={fileInputRef}
                  type="file"
                  multiple
                  accept="audio/*,video/*"
                  onChange={(e) => setFiles(Array.from(e.target.files || []))}
                  className="block w-full rounded-lg border border-gray-700 bg-gray-800 text-sm text-gray-400 file:mr-4 file:rounded-md file:border-0 file:bg-indigo-600 file:px-4 file:py-2 file:text-sm file:font-medium file:text-white hover:file:bg-indigo-500 cursor-pointer focus:outline-none"
                />
                {files.length > 0 && (
                  <div className="mt-3 max-h-32 overflow-y-auto space-y-1">
                    {files.map((f, i) => (
                      <p
                        key={i}
                        className="text-xs text-gray-500 truncate mr-2"
                      >
                        ✓ {f.name} ({fmtSize(f.size)})
                      </p>
                    ))}
                    <p className="text-xs font-semibold text-indigo-400 pt-1 border-t border-gray-800 mt-2">
                      Всего файлов выбрано: {files.length}
                    </p>
                  </div>
                )}
              </div>
            ) : (
              <div>
                <label className="block text-sm font-medium text-gray-400 mb-1.5">
                  URL аудиофайла
                </label>
                <input
                  type="url"
                  value={url}
                  onChange={(e) => setUrl(e.target.value)}
                  placeholder="https://example.com/audio.mp3"
                  className="w-full rounded-lg border border-gray-700 bg-gray-800 px-3.5 py-2.5 text-sm text-gray-200 placeholder-gray-600 focus:border-indigo-500 focus:ring-1 focus:ring-indigo-500 outline-none transition-colors"
                />
              </div>
            )}

            <button
              type="submit"
              disabled={
                loading || (mode === "file" ? files.length === 0 : !url)
              }
              className="w-full rounded-lg bg-indigo-600 px-4 py-3 text-sm font-semibold text-white hover:bg-indigo-500 disabled:opacity-40 disabled:cursor-not-allowed transition-colors"
            >
              {loading ? (
                <span className="flex items-center justify-center gap-2">
                  <svg
                    className="h-4 w-4 animate-spin"
                    viewBox="0 0 24 24"
                    fill="none"
                  >
                    <circle
                      className="opacity-25"
                      cx="12"
                      cy="12"
                      r="10"
                      stroke="currentColor"
                      strokeWidth="4"
                    />
                    <path
                      className="opacity-75"
                      fill="currentColor"
                      d="M4 12a8 8 0 018-8V0C5.373 0 0 5.373 0 12h4z"
                    />
                  </svg>
                  Отправка...
                </span>
              ) : (
                "Начать транскрибацию"
              )}
            </button>
            <p className="text-center text-xs text-gray-500">
              После отправки можно уйти со страницы — список задач в очереди и в обработке сохраняется на странице{" "}
              <Link to="/tasks" className="text-indigo-400 hover:text-indigo-300 underline">
                Задачи в работе
              </Link>
              .
            </p>
          </form>
        </div>
      )}

      {/* Results List */}
      {isDone && (
        <div className="space-y-6">
          {/* Batch Summary */}
          {tasks.length > 1 && (
            <div className="rounded-xl border border-indigo-500/30 bg-indigo-500/5 p-5 flex flex-col sm:flex-row items-center justify-between gap-4">
              <div>
                <h3 className="text-lg font-semibold text-white">
                  Пакетная транскрибация завершена
                </h3>
                <p className="text-sm text-gray-400 mt-1">
                  Обработано {totalFiles} файлов. Успешных:{" "}
                  {tasks.filter((t) => t.status === "COMPLETED").length}, С
                  ошибками: {tasks.filter((t) => t.status === "FAILED").length}.
                </p>
              </div>
              <div className="flex gap-4 sm:border-l sm:border-gray-700 sm:pl-6">
                <div>
                  <p className="text-xs text-gray-500">Общая длительность</p>
                  <p className="text-lg font-mono font-medium text-emerald-400">
                    {fmt(totalDuration)}
                  </p>
                </div>
                <div>
                  <p className="text-xs text-gray-500">Общее время обработки</p>
                  <p className="text-lg font-mono font-medium text-indigo-400">
                    {totalProcessingTime.toFixed(1)} с
                  </p>
                </div>
              </div>
            </div>
          )}

          {tasks.map((task, index) => {
            const extended = task.extendedResult;
            const displayedSegments = getDisplayedDiarizationSegments(task);
            const hasSegments = displayedSegments.length > 0;
            const hasDiarization =
              extended?.diarization?.enabled &&
              hasSegments &&
              !extended.diarization.fallback_reason;
            const audioUrl = audioUrls[index];
            const isTaskCopied = copiedText === task.taskId;

            return (
              <div
                key={task.taskId}
                className="rounded-xl border border-gray-800 bg-gray-900 p-6 space-y-5"
              >
                <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 border-b border-gray-800 pb-4">
                  <div>
                    <h2 className="text-lg font-semibold text-white">
                      {tasks.length > 1 ? `Файл ${index + 1}` : "Результат"}
                      <span className="text-sm font-mono text-gray-500 ml-3 font-normal opacity-50">
                        #{task.taskId.slice(0, 8)}
                      </span>
                    </h2>
                  </div>
                  <div className="flex flex-wrap items-center gap-2">
                    {hasDiarization && (
                      <span className="inline-flex items-center rounded-full border border-indigo-500/20 bg-indigo-500/10 px-2.5 py-0.5 text-xs font-medium text-indigo-400">
                        Диаризация
                      </span>
                    )}
                    {extended?.diarization?.enabled &&
                      extended.diarization.fallback_reason && (
                        <span className="inline-flex items-center rounded-full border border-amber-500/20 bg-amber-500/10 px-2.5 py-0.5 text-xs font-medium text-amber-400">
                          Fallback
                        </span>
                      )}
                    <span
                      className={`inline-flex items-center rounded-full px-3 py-1 text-xs font-semibold border ${
                        task.status === "COMPLETED"
                          ? "bg-emerald-500/10 text-emerald-400 border-emerald-500/20"
                          : "bg-red-500/10 text-red-400 border-red-500/20"
                      }`}
                    >
                      {task.status === "COMPLETED" ? "Завершено" : "Ошибка"}
                    </span>
                  </div>
                </div>

                {/* Meta */}
                <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
                  {[
                    task.durationSeconds != null
                      ? {
                          label: "Длительность",
                          value: fmt(task.durationSeconds),
                        }
                      : null,
                    task.fileSize != null
                      ? { label: "Размер", value: fmtSize(task.fileSize) }
                      : null,
                    task.processingTime != null
                      ? {
                          label: "Время обработки",
                          value: `${task.processingTime.toFixed(1)} с`,
                        }
                      : null,
                    task.textLength != null
                      ? { label: "Символов", value: String(task.textLength) }
                      : null,
                  ]
                    .filter(Boolean)
                    .map((item, i) => (
                      <div
                        key={i}
                        className="rounded-lg bg-gray-800/50 border border-gray-800 px-3 py-2"
                      >
                        <p className="text-xs text-gray-500">{item!.label}</p>
                        <p className="text-sm font-medium text-gray-200 mt-0.5">
                          {item!.value}
                        </p>
                      </div>
                    ))}
                </div>

                {/* Diarization meta info */}
                {extended?.diarization && (
                  <div className="rounded-lg bg-gray-800/30 border border-gray-800 px-4 py-3 text-xs text-gray-500 flex flex-wrap gap-3">
                    <span>
                      Спикеров обнаружено:{" "}
                      <span className="text-gray-400 font-medium">
                        {
                          new Set(
                            displayedSegments.map(
                              (s: any) => s.speaker,
                            ),
                          ).size
                        }
                      </span>
                    </span>
                    <span>
                      Сегментов:{" "}
                      <span className="text-gray-400 font-medium">
                        {displayedSegments.length}
                      </span>
                    </span>
                    {extended.diarization.mode && (
                      <span>
                        Режим:{" "}
                        <span className="text-gray-400 font-medium">
                          {extended.diarization.mode === "fixed_2"
                            ? "Фиксированный"
                            : "Авто"}
                        </span>
                      </span>
                    )}
                    {extended.diarization.fallback_reason && (
                      <span className="text-amber-500">
                        Fallback: {extended.diarization.fallback_reason}
                      </span>
                    )}
                  </div>
                )}

                {task.errorMessage && (
                  <div className="rounded-lg bg-red-500/10 border border-red-500/20 px-4 py-3">
                    <p className="text-sm text-red-400">{task.errorMessage}</p>
                  </div>
                )}

                {/* Audio */}
                {audioUrl && (
                  <div>
                    <audio
                      controls
                      src={audioUrl}
                      className="w-full h-10 rounded-lg outline-none"
                    />
                  </div>
                )}

                {/* Diarization result — segmented view */}
                {hasDiarization && extended && (
                  <DiarizationResult
                    segments={displayedSegments}
                    speakerText={
                      extended.speaker_text_with_timestamps ||
                      extended.speaker_text
                    }
                    copiedText={isTaskCopied}
                    onCopy={() => handleCopyText(task, task.taskId)}
                  />
                )}

                {/* Plain transcript (when no diarization or diarization failed) */}
                {task.transcriptText && !hasDiarization && (
                  <div>
                    <div className="flex items-center justify-between mb-2">
                      <p className="text-sm font-medium text-gray-400">Текст</p>
                      <button
                        type="button"
                        onClick={() => handleCopyText(task, task.taskId)}
                        className={`text-xs rounded-md px-2.5 py-1 transition-colors ${
                          isTaskCopied
                            ? "bg-emerald-500/10 text-emerald-400"
                            : "bg-gray-800 text-gray-400 hover:text-gray-300"
                        }`}
                      >
                        {isTaskCopied ? "Скопировано" : "Копировать"}
                      </button>
                    </div>
                    <div className="rounded-lg bg-gray-800/50 border border-gray-800 p-4">
                      <p className="text-sm text-gray-200 whitespace-pre-wrap leading-relaxed">
                        {task.transcriptText}
                      </p>
                    </div>
                  </div>
                )}
              </div>
            );
          })}

          <button
            type="button"
            onClick={resetForm}
            className="w-full mt-4 rounded-lg bg-gray-800 border border-gray-700 px-4 py-3 text-sm font-medium text-gray-300 hover:text-white transition-colors shadow-lg"
          >
            Новая транскрибация {tasks.length > 1 ? "(пакет)" : ""}
          </button>
        </div>
      )}
    </div>
  );
};
