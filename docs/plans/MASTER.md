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
| дистрибуция | GitHub `wtfsoftware/ui-audit` содержал только старый начальный коммит (нет lib.mjs/тестов/фич) — CI-клоны тянули доисторический инструмент | done: v0.2.0 опубликован в origin/main (commit 4167196, tag `v0.2.0`); версионирование: `--version`, `toolVersion` в report.json, CHANGELOG.md, секция Versioning в README |
| UX «скачал — заработало» | Без конфига инструмент падал с «config not found»; браузер жёстко `channel:'chrome'`; не было скаффолда | done 0.3.0: zero-config `ui-audit <url>`; `--init` с определением dev-порта из package.json; автоцепочка браузеров chrome→msedge→chromium + строка `BROWSER <name>` |
| MASTER #10 | Третьим веб-виталом не было CLS | done 0.3.0: `budget.cls` (0..1), buffered layout-shift observer без input-caused сдвигов, `perf.cls` в отчёте |
| MASTER | Мёртвые внутренние ссылки (404-роуты) не ловились | done 0.3.0: `checkLinks` (default off — SPA-ловушка history-fallback), `maxLinks` 30, только same-origin http(s) |
| MASTER | Упавшую страницу в CI нельзя было триажить — только текст ошибки | done 0.3.0: `<variant>.error.png` + `errorShot` в report.json, ссылка в report.html |
| selftest | Запрос `/` в fixture-сервере → `readFileSync(каталог)` → EISDIR убивал весь selftest | done: `/` → index.html, проверка isFile |
| selftest | Red-proof битой страницы зависел от DNS (`//nonexistent.invalid`) — локальный security-ПО перехватывает DNS и отдаёт блок-страницы с HTTP-статусами (на этой машине: то 30s таймаут, то 401) | done: закрытый loopback-порт (`http://127.0.0.1:9/`) — детерминированный ERR_CONNECTION_REFUSED офлайн |
| CLS canary | Chrome 158 stable/Windows не доставляет layout-shift записи ни одному observ’еру (проверено 7 probe-скриптами); плюс сдвиг до первой отрисовки — не сдвиг (нет предыдущего кадра) | done: сбор по-записный (`__uaShifts`), форсированный canary-сдвиг будит flush; молчащий движок → `cls:null` + finding `unmeasurable`, никогда ложный 0; fixture-сдвиг на 400ms (после paint) |
| изоляция вариантов | Гипотеза «нужна изоляция context при --concurrency» | verified no-op: каждый вариант уже получает свой `browser.newContext` (задокументировано в SKILL.md) |
| auth «за логином» | Страницы за логином нельзя было ауди-ить — нечем было подставить сессию | done 0.4.0: config `storageState` + `--capture-login` (headed вход по Enter, `--headless` для скрипта); отсутствующий путь → exit 2; дефолт-имя подхватывается только если есть |
| golden-детерминизм | Анимации двигали golden между прогонами: `addStyleTag{animation:none}` не гасит Web Animations API (`element.animate`) | done 0.4.0: в `page.screenshot` добавлены `animations:'disabled'`, `caret:'hide'`; red-proof — fixture с WAAPI-боксом дрейфовал 0.067%, после — 0 |
| shell-ловушка | `cmd /c "... & echo %ERRORLEVEL%"` раскрывает `%ERRORLEVEL%` на парсинге — маркер выхода врал (0 при реальном fail); маскировал красный selftest | done: `cmd /v:on /c "... & echo X=!ERRORLEVEL!"` (отложенное раскрытие); проверено — честный 0/1 |
| CI flake | Прогон тега v0.4.0 упал на «error.png сохранён»: для connection-refused страницы Chromium может не иметь кадра для съёмки (локально Chrome рисует, Linux-Chromium — гонка); сам инструмент деградировал корректно — тест требовал невозможного | done 0.4.1: assertion перенесён на детерминированный кейс «отрисовалось → action упал» (новый knob `actionTimeoutMs` 100..120000, default 15000); connection-refused оставлен на status:error + no-abort |
| capture-login UX | `--capture-login` игнорировал `--serve` (упирался в холодный порт, ECONNREFUSED — red-тест), а с полным URL без конфиг-файла умирал на «no config» до блока capture | done 0.4.2: capture стартует/ждёт serve и убивает его (тесты на exit 0 + порт свободен); полный http(s) URL = zero-config, state в `.ui-audit-auth.json`; headed-путь проверен живьём (видимое окно, Enter → state) |
| POSIX kill-tree | CI 0.4.2 (Linux) упал на «serve process is killed»: dash форкает для `sh -c`, SIGKILL по pid шелла оставлял внука-сервер держать порт (Windows taskkill /T этого не делает — локально зелёный); shell-репро в WSL: sleep выживает kill -9 родителя, group-kill убивает даже после смерти лидера группы | done 0.4.3: serve-дети spawn'ятся detached, killTree шлёт SIGKILL группе (`kill(-pid)`); тот же латентный leak закрыт в основном flow |

## Что уже есть (не дублировать)

axe WCAG; bad-status; page-overflow-x / clipped-text (обе оси) / tiny-font /
small-target / target-spacing / focus-invisible / text-overlap (opt-in);
console+net с severity и фильтрами; perf-бюджеты (lcp/ttfb/load/cls); матрица
вариантов; golden-diff с ignore и OS-ключом; auth через `storageState` +
`--capture-login`; baseline-ratchet; html/junit/gh-репорты; строгий CLI;
unit-тесты (78) + мут-гейт Stryker (100%) + e2e selftest с red-proof.

## Итог: разумный максимум достигнут (v0.4.3, 2026-11-29)

Поверхность проверена целиком под критерий «скачал — заработало»: zero-config по
URL и по полному URL в `--capture-login`, `--init`, автоцепочка браузеров, capture
против холодного приложения (`--serve`, убой всей группы процессов на обеих ОС),
headed-путь проверен живьём (видимое Chrome-окно, Enter → state). Гейты:
vitest 78/78, Stryker 100.00 (0 survived, lib.mjs), полный e2e selftest зелёный
локально и на Linux CI (node 20+22), чистая установка `npx github:wtfsoftware/ui-audit`
печатает релизную версию.

Осталось только за пользователем:
- публикация в npm (аккаунт + выбор имени пакета); README уже документирует
  `npx github:wtfsoftware/ui-audit` как рабочий путь установки.

Принятые trade-off'ы (задокументированы в README Known limitations, не дефекты):
region-маски следуют текущим bounding box; `checkLinks` требует честных 4xx от
сервера (по умолчанию выключен); CLS на молчащем движке — `null` + finding
unmeasurable, никогда ложный 0.

Дальнейшие расширения (тренды между прогонами, дашборды, облачные отчёты) — это
новая продуктовая область, а не заделка дефектов: не начинаю без явного решения.
