# ui-audit — master plan

Состояние на 2026-11-29 (после сессии реализации всего плана). Оценки: S ~ час, M ~ день, L — больше.

## Баги (найдены при ревью index.mjs) — все исправлены, red-proof до, green после

| Источник | Описание | Оценка | Статус |
|---|---|---|---|
| index.mjs:28 vs 137 | `--base-url` кладётся в `args['base-url']`, читается `args.baseUrl`; опечатка `--foo` проглатывалась | S | done: строгий parseArgs (lib.mjs) + алиасы из FLAG_SPEC; регрессионный тест + selftest `--base-url` |
| index.mjs:155-225 | Исключение на любой странице рвало весь прогон (exit 2, partial report) | M | done: per-variant изоляция, `status:"error"` в отчёте; selftest «broken page, no abort-all» |
| index.mjs:174 | HTTP-статус не проверялся: 404/500 проходила чисто. Уточнение: до фикса 404 ловилась только случайно — через console-сообщение Chromium, явной проверки не было | S | done: явный `bad-status` (>=400) + selftest |
| index.mjs:139 | Дубли `name` молча перезаписывали golden | S | done: уникальность в normalizeConfig + selftest |
| index.mjs:192-193, 207-208 | Ignore-прямоугольники по текущим boundingBox — diff в новом месте замаскирован | — | done: trade-off задокументирован в README |

## Улучшения — выполнены, кроме #12

| # | Идея | Оценка | Статус |
|---|---|---|---|
| 1 | Baseline/ratchet `--update-baseline` | M | done: `ui-audit.baseline.json`, ratchet по count, `fixed`-сигнал, re-pin |
| 2 | Severity `rules: {id|"*": off/warn/error}` | S | done: wildcard, legacy `ignoreRules`, warn не валит exit; `rules.net` для console |
| 3 | Детерминированный рендер + golden `name@WxH-scheme.os.png` | M | done: launch-флаги фиксированы, OS-ключ в goldenName |
| 4 | Матрица viewport'ов | M | done: глобальные + per-page viewports, самопроверка матрицы 2 варианта |
| 5 | Actions-DSL | M | done: wait/click/clickText/fill/press/waitFor/scroll/check/uncheck/hover; валидация unknown-key (`every`) |
| 6 | Новые эвристики | M | done: target-spacing (SC 2.5.8), focus-invisible, text-overlap (opt-in), clipped-text axis=y |
| 7 | report.html + GH annotations + JUnit XML | M | done: три репорта + annotations (cap 50) |
| 8 | `--concurrency` + networkidle | M | done: 1..8 c валидацией, `idleTimeoutMs` networkidle |
| 9 | ignoreConsole/ignoreRequests + валидация конфига | S | done: компиляция regex с понятными ошибками |
| 10 | Perf-бюджет | M | done: lcpMs/ttfbMs/loadMs, buffered PerformanceObserver |
| 11 | reduced-motion + dark/light варианты | M | done: в матрице вариантов, ключ `+rm`/`-scheme` |
| 12 | Публикация в npm | S | частично: метаданные (bin/files/engines/license) готовы; сам publish — за пользователем (аккаунт, имя пакета) |

## Находки этой сессии

| Источник | Описание | Статус |
|---|---|---|
| мут-тесты | Hypothesis «Stryker+Vitest5 даёт false greens» опровергнута: минимальный sandbox (vitest 5.1.2 + stryker 10.1.1, perTest) убил 12/13 мутантов. «Ложно-зелёные» выжившие были реальными пробелами тестов (я применял руками другой мутант, чем выживал) | done: disproven, 4 слоя killer-тестов → mutation score 100.00 (621 killed, 1 timeout, 0 survived) |
| Stryker 10.1.1 | Синтаксис disable-директив: scope `next-line` (дефис), причина после `:`; мой `disable next line ... -- ...` распарсился как file-scope disable и проигнорил 176 мутантов до EOF | done: директива убрана совсем — alias-цикл переписан без условия (эквивалентных мутантов нет) |
| Stryker-мутант validateAction | Мутант выявил реальный hole: проверка unknown-action была на `some` — typo-ключ рядом с валидным проскакивал (phantom control) | done: `every` + тест `clickTex` рядом с `click` |
| npm audit | 5 moderate: qs (цепочка stryker→typed-rest-client) — done: overrides `qs ^6.16.1` (поставлен 6.17.1); minimatch GHSA-g3hv-75wg-m249 — фиксов нет, dev-only, задокументировано в README | done: 3 moderate (minimatch-цепочка, no fix upstream) |
| selftest | Базовый конфиг-файл selftest'а collided с default baseline-именем | done: переименован (bl-base.json) |
| скилл ui-audit | Глобальный скилл описывал старую поверхность (viewport/ignoreRules, 3 действия, без baseline/severity/вариантов) — будущие сессии подключали бы проекты по устаревшему API | done: SKILL.md переписан под текущую поверхность |
| дистрибуция | GitHub `wtfsoftware/ui-audit` существует, но с 1 старым коммитом (нет lib.mjs/тестов/фич); локальный checkout вообще не git-репозиторий — проекта-потребителя нечем «кормить» | done (со стороны кода): версия 0.2.0, `--version`, `toolVersion` в report.json, CHANGELOG.md, секция Versioning в README; git init + push на пользователя (не дела без явного запроса) |

## Что уже есть (не дублировать)

axe WCAG; bad-status; page-overflow-x / clipped-text (обе оси) / tiny-font /
small-target / target-spacing / focus-invisible / text-overlap (opt-in);
console+net с severity и фильтрами; perf-бюджеты; матрица вариантов; golden-diff с
ignore и OS-ключом; baseline-ratchet; html/junit/gh-репорты; строгий CLI;
unit-тесты (67) + мут-гейт Stryker (100%) + e2e selftest с red-proof.
