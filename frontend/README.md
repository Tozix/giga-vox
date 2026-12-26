# Giga-Vox Web Studio (Frontend)

Веб-студия транскрибации речи и управления кластером Giga-Vox на базе **React 19.3**, **Vite 8.4** и **TailwindCSS 4.3**.

## Стек

- **UI & Build:** React 19.3, TypeScript 5.9, Vite 8.4, TailwindCSS 4.3 (`@tailwindcss/vite`), Lucide React
- **Роутинг и данные:** React Router 7 (lazy routes + `manualChunks`), TanStack Query 5, Axios
- **Визуализация:** Recharts 3
- **Realtime:** fetch-based SSE с заголовком `Authorization: Bearer` (без токенов в URL) и автоматическим fallback на поллинг
- **Дизайн-система:** [`DESIGN.md`](DESIGN.md)

## Экраны приложения (7 маршрутов)

1. **`/login` (`LoginPage`)** — авторизация администратора (JWT, учётные данные задаются через `ADMIN_USERNAME` / `ADMIN_PASSWORD` на Master).
2. **`/` (`TranscriptionPage`)** — студия транскрибации: drag-and-drop загрузка и отправка по URL, выбор модели (`v4_rnnt` / `v4_ctc`) и пунктуации, отображение capabilities кластера (`GET /api/v1/workers/capabilities`), live-прогресс по SSE, интерактивный аудиоплеер с переходом по таймкодам, режимы просмотра (текст / сегменты / диалог), поиск и экспорт в `.txt`, `.srt`, `.vtt`, `.json`.
3. **`/tasks` (`ActiveTasksPage`)** — активные задачи и история с таймлайном `TaskEvent`, фильтрацией и повторным запуском (`retry`).
4. **`/monitoring` (`MonitoringPage`)** — мониторинг подключённых CPU-воркеров (CPU, RAM, активные слоты, capabilities) и состояние очереди.
5. **`/admin` (`AdminPage`)** — управление API-токенами (создание, редактирование, деактивация).
6. **`/statistics` (`StatisticsPage`)** — графики и сводная аналитика использования токенов на Recharts 3.
7. **`/docs` (`DocsPage`)** — встроенная документация по API и примеры интеграции.

## Структура проекта

```text
src/
├── components/
│   ├── ui/               # Общие UI-примитивы (Badge, Button, Card, Drawer, Dropzone,
│   │                     # EmptyState, ErrorBoundary, Input, Modal, Select, Skeleton, Switch, Tabs, Toast)
│   ├── Layout.tsx        # Оболочка навигации
│   └── ProtectedRoute.tsx
├── features/             # Доменные модули
│   ├── auth/
│   ├── transcription/
│   ├── tasks/
│   ├── workers/
│   ├── tokens/
│   ├── statistics/
│   └── docs/
├── pages/                # Lazy-загружаемые страницы (7 экранов)
├── context/              # AuthContext
├── services/             # HTTP и fetch-SSE клиенты
├── types/                # TypeScript-контракты API
├── utils/                # Форматирование, экспорт (.txt/.srt/.vtt/.json)
├── App.tsx
├── main.tsx
├── config.ts
└── index.css
```

## Локальный запуск

Требуется **Node.js 24+** и запущенный Master API (по умолчанию `http://localhost:3000`).

```bash
cd frontend
cp env.example .env
npm ci
npm run dev
```

Приложение откроется на `http://localhost:5173`.

### Переменные окружения (`env.example`)

- `VITE_API_URL` — базовый URL Master API (по умолчанию `http://localhost:3000`; в production при работе за одним Nginx можно оставить пустым для относительных запросов на тот же origin).
- `VITE_APP_TITLE` — заголовок приложения (по умолчанию `Giga-Vox`).

## Скрипты

```bash
npm run dev       # Vite dev server
npm run build     # Проверка типов (tsc) и production-сборка (dist/)
npm run preview   # Локальный просмотр собранного dist/
npm run lint      # ESLint 10 (--max-warnings 0)
```

## Сборка статики для production (Nginx)

Рекомендуемый способ — через корневой скрипт `build-frontend.sh` (собирает артефакт в контейнере Node 24 и копирует в целевой каталог):

```bash
cp frontend/env.example frontend/.env
# Укажите VITE_API_URL=https://your-domain.com (или оставьте пустым для same-origin)
OUTPUT_DIR=/var/www/gigavox ./build-frontend.sh
```

Настройка Nginx описана в [`../deploy/README.md`](../deploy/README.md).
