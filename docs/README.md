# Документация giga-vox

| Документ | О чём |
|---|---|
| [DIARIZATION.md](DIARIZATION.md) | Итог расследования качества диаризации (ветка `ref24`): измеренный потолок FID 0.889, рекомендованный live-`.env` diff, как добавлять новые компании через `worker/test_data/reports/`, что НЕ делать (оверфит). |
| [PROD_UPGRADE.md](PROD_UPGRADE.md) | **Чек-лист обновления прода** — что менять в `worker/.env`, в `docker-compose.worker.gpu.yml`, порядок применения, проверки, rollback. Backend без изменений; миграции БД не нужны. |
| [VOICEPRINT.md](VOICEPRINT.md) | **Voiceprint enrollment операторов** — как зарегистрировать голос оператора однократно и получить акустическое определение роли operator/client (вместо лексических правил). Универсальная фича, default off, no overfit. |
| [RECOMMENDATIONS.md](RECOMMENDATIONS.md) | Все остальные технические рекомендации из аудита: security, воспроизводимость сборки, гонки БД/шедулера, тестовое покрытие, продуктовые фичи (voiceprint, per-company лексикон, бизнес-слой), приоритизированный backlog P0–P4. |

См. также:
- [`worker/TESTING.md`](../worker/TESTING.md) — как запускать локально и benchmark'ить ASR.
- [`worker/test_data/reports/README.md`](../worker/test_data/reports/README.md) — формат per-call отчётов для регрессии.
- [`AGENTS.md`](../AGENTS.md) — гайд для AI-ассистентов по проекту.
