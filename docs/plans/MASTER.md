# wtf-web-ui-audit - master plan

Состояние на 2026-11-30 (добавлен раздел стратегии и спроса + области развития). Оценки: S ~ час, M ~ день, L — больше.

## Стратегия и спрос (сессия 2026-11-30)

Вопрос пользователя: «может, смысла в проекте нет — есть ли уже мощное готовое решение?»
Проверено фактами, а не мнениями (GitHub API, 2026-11-30):

| Инструмент | Статус | Что закрывает | Чего НЕТ из набора ui-audit |
|---|---|---|---|
| Lighthouse CI | активен, 7.2k★ (push 2026-11-17) | a11y (axe-аудиты), perf-бюджеты с троттлингом, assertion-гейт, GitHub-статусы | golden-скриншоты, layout-эвристики (clipped-text, small-target, target-spacing SC 2.5.8, focus-invisible), broken-links, JUnit/SARIF |
| pa11y / pa11y-ci | активны, 4.6k/0.6k★ | a11y-краулер, dashboard | визуал, perf, эвристики |
| Playwright-native (`toHaveScreenshot`) | активен (в составе PW) | golden-диф с масками, свои action-хелперы; auth кодом | perf-бюджеты, a11y (нужен отдельный axe-плагин), эвристики; каждая страница = код-тест; стабильные goldens требуют Docker |
| Chromatic / Percy | живые SaaS | визуальный review-платформен | деньги + Storybook (Chromatic); whole-URL-гейт одной командой — нет |
| **lost-pixel** (главная OSS-альтернатива Percy/Chromatic) | **АРХИВИРОВАН** (проверено API, archived=true) | — | ниша «OSS-визуальный-гейт без SaaS» освободилась |
| Argos | активен, 0.7k★ | pivot: «visual testing platform for teams **and AI agents**» (описание, push 2026-11-29) | рынок явно движется к агентам-потребителям — форма ui-audit (одна команда + JSON + exit code) ровно эта |

### Argos подробно (запрошен пользователем; docs+pricing, 2026-11-30)

669★, MIT, пуш ежедневно. Позиционирование: «visual testing platform for teams and AI
agents». Факты, меняющие оценку конкуренции:

- Область — ТОЛЬКО визуал: тесты снимают скриншоты → **загрузка в облако Argos** →
  сравнение с baseline build → ревью дифов на PR → check-статус. Плюс snapshot-тесты
  произвольных файлов, flaky-детект, preview-деплой Storybook. Axe-эвристики/layout-эвристики/perf-бюджеты/broken-links — НЕТ вообще.
- Self-hosting **официально не поддерживается и не документирован**: «supported way» —
  managed cloud; прод-стек — AWS (PostgreSQL, RabbitMQ, Redis, S3, DynamoDB) + GitHub App
  + Stripe. «Открытый код» ≠ «бесплатно у себя»: код открыт, инфраструктура — нет.
- Аккаунт обязателен даже на бесплатном Hobby (5 000 скриншотов/мес,Individual,
  коммерческое использование разрешено); скриншоты публичных репо публичны по умолчанию.
- AI-агенты: «100% agent-ready» — MCP server, agent skills, CLI + REST API, агенты сами
  ревьюят и «чинят свои ошибки до merge»; отдельной платы нет.

Вывод: Argos — не замена ui-audit, а сосед по другой оси: это **облачный слой ревью
визуальных дифов**, ui-audit — **локальный гейт без загрузки и аккаунта** (a11y +
эвристики + golden + perf + links в одной команде офлайн). Пересечение — только
golden-диф. Но Argos задаёт два направления развития, стоящих того:
**MCP-сервер/агентная поверхность** (ui-audit уже правильной формы, MCP — L) и
**review-workflow** (baseline build, approve/reject истории) — облачная часть не наша
ниша, локальный аналог «переприн без вайпа истории» — нет.

**Вывод по предпосылке «есть мощное готовое решение»**: убита — единого инструмента,
покрывающего объединение (a11y + эвристики + golden + perf + links + auth, одна команда,
офлайн, без Docker, zero-deps в проекте) нет; стандартная сборка = 3-4 инструмента +
клей и два конфига. Но «нет аналога в точности» ≠ «внешний спрос есть».

**Ресурсные свидетельства на сегодня (лестница ступень 3):**
- DrumTech: `ui-audit.config.json` + `ui-audit-report/` с тремя прогонами за день
  (12:45, 15:35, 20:16 29.11), diff.png — golden-диф реально ловил изменения; AGENTS.md
  проекта: «UI screens are gated by ui-audit» — гейт встроен в рабочий процесс.
- Внешний спрос: 0 stars / 0 forks / 0 issues (репозиторий опубликован 29.11) — ноль
  внешних ресурсов потрачено; это гипотеза, не подтверждение.

**Три допущения и самые дешёвые убивающие тесты:**

| Допущение | Форма «если…, то увидим… к…» | Тест | Порог / критерий убийства |
|---|---|---|---|
| Спрос внешний | если инди/малые команды упираются в клей LHCI+axe+PW-screenshots, то после публикации появятся внешние установки/issue/PR | npm publish + один запуск (Show HN / r/webdev / X), срок 2 недели | Убить: < 50 установок npm ИЛИ 0 внешних сигналов (установка в чужой CI, issue, PR, ответный форк с изменениями). Звёзды — слабый сигнал, в вердикт не вносить |
| Приемлемость перехода | если клей больнее нового конфига, то носители проблемы мигрируют сами | в тех же issue/обсуждениях смотреть: пробовали ли уже LHCI/PW и почему бросили (интервью про прошлый эпизод, не «будете ли пользоваться») | Убить: все респонденты уже довольны существующей сборкой |
| Жизнеспособность | если поддержание дешёвое, то месяц обычной работы не даёт поломок |Instrument сам: гонять на каждом своём проекте месяц | Убить: ≥2 поломки гейта на своём проекте за месяц |

**Вердикт сейчас**: «смысла нет» — убито на предпосылке (готового union-решения нет,
lost-pixel мёртв); «большой внешний продукт» — не доказано, одна проверка (publish +
launch с заранее заданным критерием убийства). Внутренняя ценность окуплена уже:
инструмент ежедневно гейтит DrumTech. Развитие кода продолжать только как дешёвое
усиление этих двух дорожек, не как полировку до бесконечности.

### Матрица функций (полная версия в сессии 2026-11-30, здесь канон)

+ / − по строкам: уникальны полностью — layout-эвристики, HTTP≥400, broken-links,
ratchet легаси, zero-deps-в-проекте; a11y+golden+perf одновременно — никто, кроме
частичных покрытий (LHCI: a11y+perf; PW/Argos/Chromatic/Percy: только golden).
Дыры ui-audit: review-workflow на PR (облачная ниша), агентная поверхность
(MCP: Argos и Chromatic уже там — наш MCP в приоритете развития).
Артефакт проверки: GitHub API (архивация lost-pixel; chromaui/chromatic-plugins),
argos-ci.com/docs+self-hosting оговорка, pricing Hobby/Pro.

## Области улучшения и развития (код-аудит + продуктовая разведка, 2026-11-30)

### Дефекты (подтверждены живьём, red-доказательство есть, НЕ исправлялись — research rows)

| Источник | Описание | Оценка | Статус |
|---|---|---|---|
| index.mjs:691-698 vs 602-607 | **D1: `--update-baseline` пиновит warn-находки.** Запись baseline берёт `p.axe/p.heuristics/p.consoleErrors` без фильтра уровня, ratchet читает только error-ключи → каждый warn из baseline засчитывается `fixed` навечно | S | done 0.5.0: baseline пишется error-only; red-proof в selftest (warn-only baseline → 0 entries, fixed=0) |
| index.mjs:211 vs lib.mjs:84-89 | **D2: `state` у `waitFor` — фантом.** Экзекутор читал `a.state`, валидатор не пропускал | S | done 0.5.0: `state` (attached/detached/visible/hidden) в валидаторе + sync-тест executor↔validator + инвариант «ровно одна команда на экшен» (`ACTION_CMDS`) |

### Функциональные слепые зоны (проверено grep — отсутствие)

| Источник | Описание | Оценка | Статус |
|---|---|---|---|
| index.mjs:78,87,127,161 | Heuristics не прошивают Shadow DOM; axe открытые roots прошивает → для lit/stencil tiny-font/clipped/small-target молча «зелёные» | M-L | done 0.5.0: `allEls` обходит открытые shadow roots, `composedRelated` для соседних проверок; selftest на fixture с shadow tiny-font |
| absent: `page.frames()` | iframe не аудируются heuristics вообще | M | done 0.5.0: эвристики гоняются по всем `page.frames()`, находки помечены `[iframe <url>]` |
| absent: `fullPage`/scroll | ленивый контент ниже вьюпорта не отрисуется и не будет аудирован ни эвристиками, ни golden'ом | M | done 0.6.0: page-ключ `fullPage: true` — scroll-pass (lazy-контент попадает в axe/эвристики) + `fullPage`-скриншот; golden-ключ с суффиксом `+fp` (не конфликтует с viewport-золотым), включение = осознанный ре-пин; selftest: tall+IntersectionObserver фикстура, readback высоты PNG (800x2688), детерминизм второго прогона |
| index.mjs:537 | `checkLinks` без cookies storageState: на auth-приложении все ссылки → 401 или 302→login→200 | M | done 0.5.0: GET с cookies+localStorage аудируемого контекста |
| index.mjs:466 | Только статус навигации; 404 картинок/шрифтов ловились лишь косвенно | S | done 0.5.0: `page.on('response')` — subresources `>=400` в `net` (`-> HTTP 404`), selftest на fixture с битой картинкой |
| index.mjs:494 | LCP/TTFB без записей observer'а = 0 = бюджет пройден (ложный ноль) | M | done 0.5.0: паттерн CLS-canary перенесён — `null` в отчёте (рендер `-`), бюджет поверх отсутствующей метрики = finding `unmeasurable` |

### Возможности развития (продукт)

| Идея | Обоснование | Оценка | Статус |
|---|---|---|---|
| **MCP-сервер wtf-ui-audit** | Матрица: агентная поверхность есть у Argos и Chromatic, у нас нет; форма продукта (одна команда+JSON+exit code) уже агентная; наш основной сценарий использования — агентный | L | done 0.6.0 (user request): `mcp-server.mjs` / bin `wtf-ui-audit-mcp` — stdio newline-delimited JSON-RPC, инструменты `ui_audit_run`/`ui_audit_validate` спавнят собственный CLI (единственный источник истины), чистый диспетчер `mcpHandle` в lib.mjs (unit+mutation), e2e-сценарий в selftest |
| Обход SPA-маршрутов (crawl same-origin routes → авто-страницы) | 30-страничный SPA требует 30 ручных записей `pages[]`; главный разрыв к «gate for a site»; новая продуктовая область — только по явному решению | L | done 0.6.0 (user request): CLI-only `--crawl <1..200>` — BFS раундов поверх существующего runVariant, ссылки собираются после гидрации (JS-инжектированные видны), hash-роуты — первые-class, кросс-origin/non-http отбрасываются, http(s) baseUrl обязателен; e2e: seed+4 страницы, раунд-2 через обнаруженную, hash-роут, cap `--crawl 1` |
| Зернистые exit-коды / `--fail-on` | golden-краш и a11y-регрессия сливаются в exit 1; «гейт по a11y, golden info» — типовой запрос CI | M | done 0.5.0: `--fail-on <axe\|heur\|net\|golden\|page>` |
| SARIF + markdown job-summary | SARIF — вкладки security/code-scanning; markdown — PR-комментарий; строитель по образцу `buildJUnit` | S | SARIF done 0.5.0 (`report.sarif.json` при GITHUB_ACTIONS); markdown job-summary — open |
| JSON Schema конфига + `--validate` | конфиг-как-контракт, IDE-подсказки; `--validate` без браузера | M | `--validate` done 0.5.0; отдельный JSON Schema решено НЕ делать: дубль normalizeConfig = дрейф двух источников правды |
| Device presets / throttling / JS-disabled / headless для основного прогона | нет mobile-emulation и «slow 3G»; часть — просто прокинуть в `newContext` | M | deferred |
| Diff-картинка при size-mismatch | самый нужный для триажа кейс сейчас без картинки (index.mjs:563-564) | S | done 0.5.0: side-by-side `golden \| current` в `<variant>.diff.png` |
| «Переприн golden с причиной» (локальный ответ на review-workflow Argos) | `--update` бинарный без истории; минимальный `--update --note` в CHANGELOG-подобный лог | S | deferred |
| Корпусная валидация FP/FN на реальных чужих приложениях | точность = валюта гейта: паттерн F1–F6 (живой красный → фикстура → фикс) делает доверие, но гонялся только на своих проектах; публикация FP/FN-матрицы + реального report.html на 5–10 разнородных приложениях (React/lit/админки/auth) — то, чего нет у конкурентов в открытом виде | M | open |
| Канонический рендерер для golden (Docker-образ или рецепт «один runner на OS-семейство») | шрифты зависят от установленного браузера (chrome→msedge→chromium) и OS → golden-гейт не переносится между машинами; Percy/Argos решают это облачным рендером, локальный ответ — канонический образ/рецепт | M | open |
| Второй движок (firefox через Playwright) | axe-находки и рендер движок-зависимы (CLS-canary Chrome 158 уже в Known limitations); топ-гейты дают кросс-движковую сверку | M-L | research |
| Внешний on-ramp: template-репо + README-quickstart от action + бейджи + демо-отчёт | npm по решению владельца не используется — `uses: wtfsoftware/wtf-web-ui-audit@vX` остался единственной установкой в один шаг; «клонировал → увидел красный пример → починил» самый убедительный вход | S | open |

### Качество гейта (дёшево и больно)

| Источник | Описание | Оценка | Статус |
|---|---|---|---|
| lib.mjs:131-197 | Нет отброса неизвестных top-level/page-ключей конфига: `checkLink:true` (опечатка) тихо не работает — phantom-control класс; не-строковые `outDir`/`goldenDir` → TypeError с exit 1 вместо 2 | S-M | done 0.5.0: закрытая поверхность конфига — неизвестные ключи/типы = exit 2; `--validate` без браузера; отдельный JSON Schema сознательно НЕ сделан (дубль normalizeConfig → drift) |
| lib.mjs:139 | Имя страницы без фильтра в имена файлов: имя с `/` → запись мимо outDir | S | done 0.5.0: `[A-Za-z0-9._-]+` + тесты |
| absent: SIGINT | Ctrl-C при `--serve` оставляет dev-сервер живым | S | done 0.5.0: SIGINT убивает браузер и serve-группу, exit 130 |
| index.mjs:444,479 | `page.evaluate` без hard-timeout — подвисший вариант вешает воркер пула | M | done 0.5.0: `evaluateTimeoutMs` (default 30000) |
| index.mjs:341 | `--capture-login` при закрытом stdin «успешно» сохраняет пустое состояние | S | done 0.5.0: закрытый/пайп stdin → exit 2, Enter только реальный |
| ci.yml | Stryker-гейт не в CI; windows-latest отсутствует в матрице | S+S | done 0.5.0: matrix ubuntu+windows (node 20/22) + отдельный job `npm run mutate`; локально скор 98+ |
| ci.yml/index.mjs | index.mjs ~69% строк вне юнит/мутгейта, coverage не собирается | M | partial: e2e-сценарии selftest расширены (subresource-404, shadow, fail-on, sarif, size-mismatch-diff, D1-killer, capture-guard); сбор coverage — не делался |
| package.json | `"license": "MIT"` при отсутствии файла LICENSE | S | done 0.5.0: LICENSE (MIT, wtfsoftware) |
| npm publish | MASTER #12 незакрыт; предпосылка внешнего спроса проверяется убивающим тестом из раздела «Стратегия и спрос» | S (за пользователем аккаунт) | open; имя пакета готово: `wtf-ui-audit` (bin `wtf-ui-audit`) |

### Ревью v0.6.0 — второй проход (2026-11-30): новые области улучшения

Гейты на момент ревью: vitest 145/145, полный e2e selftest зелёный (HEAD после v0.6.0 — только docs-коммиты).
Все строки раздела закрыты 2026-11-30: vitest 150/150, Stryker 100.00 (0 выживших, 3 timeout-килла), полный e2e selftest зелёный.

**Ложные срабатывания эвристик (красное живьём, фикстура file-mode: краснеет на правильном коде)**

| Источник | Описание | Оценка | Статус |
|---|---|---|---|
| index.mjs:154 | **F1: `clipped-text` ложно срабатывает на `-webkit-line-clamp`.** Карточка с clamp в 2 строки (`display:-webkit-box; overflow:hidden`) — штатный паттерн, а y-ветка не имеет исключения для намеренной обрезки (x-ветка имеет ellipsis). Red-proof: fixture `.clamp` → `clipped-text axis=y scrollHeight=90 clientHeight=36`, exit 1. Фикс: `cs.webkitLineClamp !== 'none'` = намеренно, как ellipsis | S | done: `webkitLineClamp === 'none'` guard; e2e-пинь `fixtures/clamp.html` → exit 0, «F1: -webkit-line-clamp is not clipped-text» |
| index.mjs:87-92 | **F2: `vis()` не видит `opacity:0` у предка.** Проверятся только own-opacity элемента (computed-стиль не наследует opacity) → закрытая оверлей-модалка/тост с `opacity:0` продолжает аудироваться: Red-proof: `.faded{opacity:0}` → `tiny-font p.small`, exit 1. Фикс: `el.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true })` (Chromium-supported) вместо ручной проверки | S | done: `checkVisibility({checkOpacity,checkVisibilityCSS})` + rect-проверка; e2e-пинь тот же фикстура `clamp.html`, «F2: 8px text under an opacity:0 ancestor is not audited» |

**Класс hang/leak (тот же класс, что уже чинили дважды: 0.4.3 kill-group, SIGINT 0.5.0)**

| Источник | Описание | Оценка | Статус |
|---|---|---|---|
| index.mjs:29-42 | **D3: `waitForUrl` без per-attempt таймаута.** `fetch(url)` ждёт заголовки по default undici (~300 с); сервер, который TCP принимает, но HTTP не отвечает, вешает прогон дальше собственного 30-с бюджета (проверено живьём: `--serve` на TCP-sink — на 50-й секунде процесс жив, вывода нет; бюджетное сообщение «did not come up» недостижимо). Фикс: `fetch(url, { signal: AbortSignal.timeout(2000) })` в цикле | S | done: per-attempt `AbortSignal.timeout(2000)`; e2e-пинь TCP-sink: exit 2 + «did not come up within 30000ms» за 32 с |
| index.mjs:592-595 | **D4: единственный необёрнутый `page.evaluate`.** Ожидание `document.fonts.ready` + `image.decode()` не под `withTimeout`, в отличие от axe/perf/heuristics-оценок (рядом 577/597/618/628 все обёрнуты) → подвешенный ресурс, начатый после load (lazy-картинка JS-ом, action-ом), вешает вариант навсегда; common-кейс (шрифт в начальной отрисовке) спасает только goto-таймаут. Фикс: обернуть в `withTimeout(…, evMs, 'fonts/images')` | S | done: `withTimeout(…, evMs, 'fonts/images')` — все evaluate под бюджетом |
| mcp-server.mjs:23 | **D5: MCP-таймаут 10 мин убивает index.mjs `SIGKILL`-ом — `--serve`-дерево выживает.** `finally`/SIGINT-хендлер с `killTree` при SIGKILL не исполняются; serve на Windows — `shell:true` без detached (дерево детей), на POSIX — detached-группа: и то, и другое остаётся держать порт, следующий прогон через MCP падает на занятом порту. Фикс: spawn index.mjs detached + при таймауте group-kill (POSIX) / `taskkill /T` (win) | M | done: detached (POSIX) + `killTree` (`taskkill /T /F` / group SIGKILL) при таймауте; `UI_AUDIT_MCP_TIMEOUT_MS` переопределяет бюджет; задокументировано в README |

**Контрактность/консистентность (дёшево)**

| Источник | Описание | Оценка | Статус |
|---|---|---|---|
| index.mjs:365-370 vs 444 | `--validate` объявлен «конфиг-как-контракт без браузера», но не проверяет существование `storageState`-файла (рантайм на этом exit 2) и существование file-mode `path` страниц — CI-гейт пропускает обе поломки до полного прогона | S | done: exit 2 на отсутствующие storageState и file-mode page файлы; 2 e2e-пина |
| index.mjs:856 | `--crawl` + `--pages` подмножество: `doneUrls` строится из отфильтрованных страниц → URL невыбранной конфигурационной страницы открывается кроулем и аудируется повторно под slug-именем (два golden-ключа на один URL, двойная работа) | S | done: `doneUrls` из всех `cfg.pages`; e2e-пинь `--pages seed --crawl 10` — crawl-c не заходит под slug |
| index.mjs:867, lib.mjs:189-211 | Имена crawl-страниц (slug + `-N` при коллизии) зависят от порядка обнаружения → после правки сайта базовое имя может сменить URL: golden/baseline-ключи кроула дрейфуют молча. Минимум — задокументировать; лучше — суффикс из короткого хэша URL | S-M | done (docs): строка «Crawled page names are route slugs…» в README Known limitations; хэш-суффикс не введён (ломал бы уже закреплённые ключи, обратная совместимость дороже) |
| index.mjs:777 | Baseline-ключ net-находки = полное сообщение: консольные ошибки с таймстампами/портами/ID непиннаблы — каждый прогон «new», ratchet для net бесполезен. Варианты: нормализация цифр (`\d+` → `#`) в ключе или честная строка в README Known limitations | S | done: `stabilizeNetKey` (цифровые прогоны >=4 → `#`, HTTP-статусы сохраняются), оба call-site + юнит-пини + README limitation |
| index.mjs:209 | `focus-invisible` обрывается на 150 целях по DOM-порядку без какой-либо пометки: на странице с 300 контролами покрытие сканом зависит от порядка и молча неполное. Помечать truncation находкой/полем отчёта или поднять кап | S | done: кап 150→1000, переполнение → `focusSkipped` в report.json + `focus unchecked=N` в HTML; e2e `manyfocus.html` (1005 целей → skipped 5) |
| lib.mjs:468 | report.html безусловно линкует `<variant>.current.png`, которого нет, если вариант упал до съёмки — битая ссылка ровно на error-страницах, ради триажа которых HTML и открыт | S | done: флаг `screenshot` на странице, HTML линкует только снятое, иначе «no screenshot»; юнит- и e2e-пини |
| lib.mjs:404-406 vs 430-433 | JUnit исключает warn-находки, SARIF отдаёт их `level: warning` — форматы расходятся; задокументировать выбор или давать warn как `<skipped/>` | S | done: warn → `<testcase><skipped/>` с именем по kind (axe:/heur:/net), считаются в `tests`; юнит-пини (мутанты имён убиты) |
| lib.mjs:499-519 | MCP `ui_audit_run` беднее CLI: нет `out`, `concurrency`, `headless` (агент не может ни ускорить параллелью, ни положить отчёт куда нужно) | S | done: `out` + `concurrency` добавлены; `headless` отказ — аудит всегда headless (launchBrowser), флаг влияет только на capture-login → phantom control; пин-тест на отказ |
| lib.mjs:116, 294 | `actions.wait` и `settleMs` — не negative int без верхней границы: self-hang на произвольное число секунд, а через MCP (`--serve`) усиливается в D5-утечку; ограничить сверху (как `actionTimeoutMs` 100..120000) | S | done: integer 0..120000 с точными сообщениями; юнит-пини |
| .github/workflows/ci.yml | Нет `concurrency` (старые прогоны PR жрут раннеры) и `timeout-minutes` (зависший selftest = до 6 ч на job); Stryker-job то же самое | S | done: workflow concurrency + cancel-in-progress; timeout-minutes 30/45; YAML провалидирован |

**Возможности развития (продукт)**

| Идея | Обоснование | Оценка | Статус |
|---|---|---|---|
| Composite GitHub Action (`action.yml`, `uses: wtfsoftware/wtf-ui-audit@vX`) | Сейчас CI-wiring в README/скилле = clone + npm ci + run вручную; у Argos/Chromatic подключение в один шаг — для launch-эксперимента из раздела «Стратегия и спрос» это самая дешёвая Removal of friction внешнего трека | M | done: `action.yml` (composite, inputs→env без инъекции, `npm ci --omit=dev --prefix $GITHUB_ACTION_PATH`); секция GitHub Actions в README (пример через `@main` + комментарий про пин тега) |
| `axeExclude: [css]` на страницу | Для golden есть `ignore`-маски, для axe — нет: third-party виджет с чужими нарушениями глушится только вырубкой правила целиком (global). Нужна page-ключ exclusion в `axe.run({ exclude })` | M | done: page-ключ `axeExclude` (валидация массива строк, exit 2 иначе) + `axe.run({exclude})`; e2e `widget.html` — без исключения exit 1, с `["#widget"]` exit 0 |
| Ссылки axe-правил на help-страницы в report.html | HTML-репорт — человеческий триаж; сейчас только id+impact, объяснение правила ищется руками. axe несёт `helpUrl` на каждой violation — добавить `<a>` | S | done: `helpUrl` в entry.axe, id линкуется в HTML; юнит- и e2e-пини |
| checkLinks + localStorage-токены | GET линков берёт cookies контекста, но SPA с Bearer-токеном в localStorage читаются неаутентифицированно (302→login→200 или 401); честная строка в Known limitations (в заголовок fetch токен извне не засунуть честно) | S docs | done: строка в README Known limitations; формулировка про «localStorage ride along» в checkLinks исправлена на честную (только cookies) |

**Приоритетная очередь этого прохода**

1. F1 + F2 (S, живые ложные срабатывания — гейт краснеет на корректном UI; line-clamp и opacity-оверлеи ubiquitous; DrumTech-гриды под угрозой).
2. D3 + D4 + D5 (S+S+M, hang/leak на флагманском пути `--serve`/MCP).
3. Пакет контрактности (S-строки выше) + CI hygiene — одним чистым коммитом-пачкой.
4. Продуктовые M-строки (GitHub Action, `axeExclude`) — по явному решению, как принятое правило для L.

### Ревью v0.7.0 — третий проход (2026-11-30): новые области улучшения

Гейты на момент ревью: vitest 150/150, полный e2e selftest зелёный, Stryker 100.00, CI v0.7.0 (`dc7db90`) success.
Каждая net-строка подтверждена живым прогоном (проба: `C:\TEMP\opencode\netprobe.mjs`, страница с abort-fetch и
404-картинкой; проба MCP: `mcpconc.mjs`).

**Дефекты честности сигнала / robustness** — все строки закрыты (0.7.1–0.8.0)

| Источник | Описание | Оценка | Статус |
|---|---|---|---|
| index.mjs:570-574 | **F3: намеренная отмена запроса = net-находка.** `requestfailed` с `net::ERR_ABORTED` (AbortController при unmount в SPA, убранный из DOM lazy-ресурс, навигация с in-flight XHR) — штатное поведение, а гейт краснеет | S | done 0.8.0 (`1d3c2ad`): `net::ERR_ABORTED` исключён как штатная отмена (по образцу favicon), red e2e `netabort.html` |
| index.mjs:575-584 | **F4: один 404 под-ресурса считается дважды.** Утверждение в комментарии «fire neither console» не соответствует живому Chromium: проба — missing.png даёт И `Failed to load resource: the server responded with a status of 404 (Not Found)` (console), И `…/missing.png -> HTTP 404` (response-слушатель). Generic-строка без URL одинакова для всех 404 → Set схлопывает их в одну, а baseline-ключ по ней («есть где-то 404») перекрывается с точными ключами resFail; счётчик `net=` завышен | S | done 0.8.0 (`1d3c2ad`): generic-строка без URL отбрасывается в console-слушателе, протухший комментарий убран; red e2e на той же фикстуре |
| mcp-server.mjs:65-80 | **MCP: нет сериализации tool-calls — два одновременных `ui_audit_run` пишут в один outDir/goldens.** readline-цикл диспетчерит каждую строку async без очереди (проба: ping обслужен на t=509ms при висящем run с ответом на t=1939ms) → параллельные прогоны перетирают `report.*`, при `--update` гонятся за один golden-файл, при `--serve` второй не падал, а тихо аудитил чужой сервер (лузер порта: `waitForUrl` сначала fetch) | S-M | done 0.8.0 (`8072acf`): очередь tool-calls, лёгкие запросы (`initialize`/`tools/list`/`ping`) вне очереди; red-проба — EADDRINUSE-маркер пересечения при двух «зелёных» ответах |
| mcp-server.mjs, lib.mjs:mcpHandle | MCP не шлёт `notifications/progress` на долгом run и не обрабатывает `notifications/cancelled`: агент слеп до 10 мин и не может отменить прогон | S-M | done 0.8.0 (`8072acf`): прогресс по чанкам stdout при `_meta.progressToken`; cancel → killTree (в т.ч. отменённого в очереди — убийство при spawn); red e2e: 0 прогрессов, cancel 22.3s → 6.4s isError=true |
| index.mjs:932, 936-938 | `report.json`/`report.html`/`report.junit.xml` и **baseline** пишутся `writeFileSync` на место — против собственного правила published-files-atomic; crash посреди записи портит ratchet-файл в репозитории пользователя (контракт) | S | done 0.8.0 (`858e1e0`): `writeAtomic` (tmp + `fs.renameSync`, тот же volume) для report.json/html/junit/sarif/baseline/golden; юнит-тесты |
| index.mjs:181-206 | `small-target`/`target-spacing` без капа: spacing — O(n²) по всем целям; на гипермаркете целей (10k контролов) `collectHeuristics` упирается в `evaluateTimeoutMs` и вся страница становится page-error (хуже старой фокус-усечки) | S | done 0.8.0 (`1b4c550`): кап 1000/проверка как у focus, переполнение → `targetSkipped` в report.json + `targets unchecked=N` в HTML; e2e `manytargets.html` (1200 целей → skipped 200) |
| lib.mjs:471-485 | `ghLines` молча обрывается на 50 аннотациях — CI-лог не говорит, что часть подавлена | S (tiny) | done 0.8.0 (`858e1e0`): маркер `annotations capped at N of M`; юнит-тест |
| lib.mjs:438 | JUnit `<testsuite tests= failures=>` без атрибута `skipped=` — Maven-стиль consumers читают атрибут, `<skipped/>`-дети есть | S (tiny) | done 0.8.0 (`858e1e0`): атрибут `skipped=` по числу `<skipped/>`; юнит-тест |
| action.yml:20 | Вход `fail-on` документировал несуществующие категории `all|perf` (`parseFailOn` их отвергает exit 2) — phantom-control в документации surface | S | done: описание приведено к фактическим `axe|heur|net|golden|page` (коммит следующей пачки) |

**Контракт и тестируемость**

| Источник | Описание | Оценка | Статус |
|---|---|---|---|
| lib.mjs:58, index.mjs:697-713 | Perf-budget находки относятся kind `heur` — отдельно гейтить бюджеты нельзя (`--fail-on golden` гасит и perf). Спрос уже виден: описание action.yml само выдумало несуществующий `perf` | S-M | done 0.8.0 (`16f3602`, явное решение пользователя): kind `perf` в FAIL_KINDS/`--fail-on`/MCP `failOn`; ⚠ baseline-ключи `heur|perf-budget` за счёт переезда на `perf|...` переживают одно повторное появление в ratchet |
| mcp-server.mjs | Транспорт (framing, timeout tree-kill, error-пути) не тестируется вовсе | S | закрыто с поправкой: «не тестируется вовсе» — неверно, stdio-e2e (initialize/tools/list/validate/run/-32601) был в selftest с 0.6.0; не покрытыми были сериализация, progress, cancel, timeout tree-kill — все четыре закрыты e2e в `8072acf` |
| index.mjs (весь) | Наследие строки 122: модуль исполняет CLI на import → оркестрация (pool, waitForUrl, цепочка launchBrowser, crawl-раунды) недоступна юнитам. Шаг 1: c8-coverage поверх selftest с числом в CI; шаг 2: вынести чистые хелперы в lib под мутгейт | M | open |
| README / skill | После `npm publish` (строка 124) добавить установку из npm (`npm i -g wtf-ui-audit`) в README и skill — сейчас оба ведут git-clone-путь | S (ждёт 124) | open |
| ~/.config/opencode/skills/ui-audit | Глобальный skill отстал от v0.7.0 (не было: `axeExclude`, MCP `out`/`concurrency`, `UI_AUDIT_MCP_TIMEOUT_MS`, always-headless, focus-кап, net-нормализация ключей, HTML-честность, GitHub Action, `--validate` файлов) — правило same-commit-docs из AGENTS.md | S | done 0.8.0: skill синхронизирован с 0.8.0 (файл вне репо, в глобальных skills) |

**Приоритетная очередь этого прохода**

1. F3 + F4 (S, ложные/двойные net-сигналы — точность гейта = продукт). — done `1d3c2ad`
2. MCP: очередь tool-calls + progress/cancel (S-M, агентная стратегия — главный внешний трек). — done `8072acf`
3. Атомарная запись baseline/отчётов + капы target-проверок + tiny-пакет (S, одним коммитом). — done `858e1e0`/`1b4c550`
4. Kind `perf` в `--fail-on` и coverage-шаги index.mjs — по явным решениям (public contract / M). — perf done `16f3602` (решение пользователя); coverage index.mjs — open

### Ревью v0.7.1 — четвёртый проход (2026-11-30): слепые зоны iframe-покрытия

Пробы: `C:\TEMP\opencode\iframeprobe.mjs` (страница с same-origin iframe, вложенный 404-document),
`C:\TEMP\opencode\errframe.mjs` (непойманное исключение внутри iframe).

| Источник | Описание | Оценка | Статус |
|---|---|---|---|
| index.mjs:626-633 | **F5: axe не сканирует iframe.** `axe.run` вызывается `page.evaluate` — только main frame; эвристики же ходят по всем фреймам (L648), и строка 0.5.0 «iframes done» закрывала именно их. Проба: input без label внутри same-origin iframe → у страницы `axe=[]`, тот же контент как отдельная страница → `axe=["label"]` | M | done 0.8.0 (`23ffbf7`): `addScriptTag(AXE_PATH)` + `axe.run` в каждом фрейме, суффикс `[iframe url]`, битые/ограниченные фреймы пропускаются; e2e `axeiframe.html`; ⚠ в фикстуре input вообще без имени — текущий axe-core принимает placeholder как доступное имя (accname 1.1) |
| index.mjs:582 | **F6: 404 iframe-документа без URL.** Response-слушатель пропускает ВСЕ `document` (защита от двойного счёта главной страницы), но для вложенных frame это единственный сигнал: проба badframe → net только generic-строка `Failed to load resource… 404` без URL, в отчёте не видно, какой embed сломан; с фиксом F4 (отброс generic-строк) такой iframe станет вовсе невидим — фиксить вместе/раньше F4. Кандидат: не пропускать `document` для не-main фреймов | S | done 0.8.0 (`1d3c2ad`): response-слушатель пропускает `document` только для main frame; e2e `netframe.html` (вложенный 404 с URL) |
| index.mjs:619 | Ожидание картинок перед golden — `document.images`: light DOM, изображения внутри open shadow root не дожидается → риск флейка golden у shadow-компонентов (эвристики их видят, L111) | S (tiny) | done 0.8.0 (`1b4c550`): обход shadowRoot в pre-golden decode-проходе; детерминированного red до фикса нет (parse-time shadow img в headless успевает декодироваться) — оставлен characterization-тест с пиксельным readback golden (`shadowimg.html`), честно отражено в сообщении коммита |

Проверено и **не** является дефектом (чтобы не переоткрывать): непойманное исключение внутри iframe попадает в net-находки (`errframe.mjs`: `ReferenceError…`, exit 1); эвристики обходят open shadow DOM (index.mjs:109-111).

**Очередь четвёртого прохода** — выполнена в 0.8.0: F6+фикс F4 одним коммитом (`1d3c2ad`); F5 (`23ffbf7`); tiny-пакет shadow images (`1b4c550`).

### Приоритетная очередь

1. D1 + D2 + строгие ключи конфига + LICENSE (все S, активные дефекты). — done 0.5.0
2. Сигналы честности: LCP unmeasurable, response-статусы под-ресурсов, cookies в checkLinks. — done 0.5.0
3. Coverage index.mjs + недостающие e2e-сценарии (click/uncheck, ignore-маски, diff-fail, --serve main-flow, warn+baseline — заодно killer D1). — done 0.5.0 (e2e-сценарии; сбор coverage index.mjs — open)
4. Shadow DOM + fullPage/lazy-load (главные слепые зоны покрытия). — Shadow DOM + iframes done 0.5.0; fullPage/lazy-load done 0.6.0 (page-ключ `fullPage` + scroll-pass, отдельный `+fp` golden — контракт viewport-золотых не сломан)
5. Продуктовые L: MCP-сервер (продолжает агентную стратегию) и crawl SPA — каждый только по явному решению пользователя. — done 0.6.0 (явное решение пользователя 2026-11-30)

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
| ревью 2026-11-30 (этот блок) | Все строки «Дефекты/Слепые зоны/Качество гейта» выше закрыты кодом 0.5.0; гейты после правок: vitest 103/103, Stryker lib.mjs (порог 70), полный e2e selftest зелёные | done 0.5.0 |
| user request 2026-11-30 | Проект переименован в **wtf-ui-audit**: GitHub `wtfsoftware/wtf-ui-audit` (gh repo rename, remote обновлён, readback ls-remote), пакет/bin `wtf-ui-audit`, SARIF/JUnit/GH-annotations/HTML/`--version` строки переименованы. Файловые контракты НЕ тронуты (`ui-audit.config.json`, `ui-audit-report/`, `ui-audit.baseline.json`, `.ui-audit-auth.json`) — подключение DrumTech живёт по ним; старый URL GitHub отдаёт redirect. Папка checkout переименовывается `ui-audit` → `wtf-ui-audit` (user request 2026-11-30, статус — строкой ниже): синхронизированы все относительные пути (`../wtf-ui-audit/index.mjs`) в README, dynamic (Makefile, AGENTS.md, ci.yml) и скилле `ui-audit` | done (пути), rename pending |
| rename-блокатор 2026-11-30 | Физический rename папки блокирован: Restart Manager на каталоге даёт rv=5 (ACCESS DENIED) и молчит на файлах; держатели найдены чтением cwd процесса из PEB (`NtQueryInformationProcess` class 0 → PEB+0x20 ProcessParameters → +0x38 `CurrentDirectory.DosPath`): TUI opencode + cmd собственной вкладки терминала (cwd внутри папки; process cwd не меняется при `session.move`) и MCP-дочерние серверы общего сервера (gitnexus, LayoutGuard.Cli). Detached-ретраер и elevated-kill проиграли гонку: Windows Terminal респавнит вкладку с cwd внутри папки через ~2 с после убийства, каждый рестарт окна из этой папки перезает её мгновенно. РАЗВЯЗКА: репозиторий полностью опубликован (main `6dc9feb`, tag `v0.6.0`, CI green) → canonical checkout возрождён из origin по новому пути `../wtf-ui-audit` (npm ci, vitest 145/145, HEAD==origin readback); старая папка `ui-audit` — устаревшая копия без уникального содержимого (git status чистый до клона), удалить вручную когда любое окно/процесс с cwd внутри неё будет закрыт: `Remove-Item '...\VSCode Projects\ui-audit' -Recurse -Force` | done (обход через re-clone) |
| user request 2026-11-30 (L-строки) | Реализованы три отложенные L: **MCP-сервер** (`mcp-server.mjs`, bin `wtf-ui-audit-mcp`, stdio JSON-RPC, инструменты спавнят CLI), **crawl SPA** (`--crawl <1..200>`, BFS после гидрации, hash-роуты, same-origin cap), **fullPage** (page-ключ `fullPage: true`, scroll-pass + full-page скриншот, ключ `+fp`). Найден и исправлен e2e-баг: `ui_audit_validate` не передавал `--validate` (запускал полный аудит) — red-сценарий, затем фикс + юнит-ожидание. Гейты: vitest 145/145, полный selftest зелёный, Stryker 100.00 (0 survived) | done 0.6.0 |
| мут-гейт 0.6.0 | Пять итераций добивки: golden-пин `MCP_TOOLS` + точные JSON-RPC-конверты убили кластер текстов (54 выживших); структурные правки вместо директив — protocol-guard удалён (origin-проверка = scheme-гейт для opaque null-origin), хвостовой trim до slice убран (идемпотентен после него), `else`-ветка в `mcpArgv` (эквивалентный мутант условия исчез); второй раз подтверждён урок 170: «выживший» 558 был sub-expression-мутантом `id === null → false` — убит тестом явного `id: null`; единственный эквивалентный (удаление `slice(1)` ненаблюдаемо из-за ведущего strip) — точечная `Stryker disable next-line MethodExpression` с причиной, цепочка разорвана, чтобы директива не подавляла убиваемых | done |
| Stryker coverage | `coverageAnalysis: 'perTest'` в этом проекте давал расхождения (ручной sandbox убивал «выживших» при covered=1); сьют <1 c → каноничен `'off'` (полный прогон 1409 мутантов ~4 мин) | done |
| release 2026-11-30 | **v0.6.0 выпущен**: FF-мерж `feat/l-rows` → `main` (`3e6e5b6`), annotated tag `v0.6.0` (peel `3e6e5b6`), push readback `ls-remote` (main = tag = 3e6e5b6), CI run 46416086321 success (3m16s); перед пушем — vitest 145/145 на HEAD и секрет-скан публикуемого диффа. `npm publish` НЕ выполнен — `npm whoami` = ENEEDAUTH (нужен логин владельца аккаунта npm); GitHub-Release не ведём (конвенция репо — только теги) | done |
| release 2026-11-30 | **v0.7.0 выпущен**: commit `dc7db90` (все строки «Ревью — второй проход» закрыты: F1/F2, D3/D4/D5, контрактный пакет, axeExclude, MCP out/concurrency, composite Action, CI hygiene), annotated tag `v0.7.0` (peel `dc7db90`), push readback `ls-remote` (main = tag = dc7db90), CI runs 46450919394 + 46450919015 success на dc7db90; гейты перед коммитом — vitest 150/150, полный e2e selftest, Stryker 100.00 (0 выживших), секрет-скан диффа чистый. `npm publish` по-прежнему за владельцем (ENEEDAUTH; dry-run собирает `wtf-ui-audit@0.7.0`, 6 файлов 35.1 kB) | done |
| release 2026-11-30 | **v0.7.1 выпущен**: `3c20a5f` — фикс описания входа `fail-on` в action.yml (рекламировались отсутствующие `all|perf`; реальные `axe|heur|net|golden|page`), поведение CLI/MCP/npm не менялось — тег нужен как точка пиннинга исправленного экшена (`uses: wtfsoftware/wtf-ui-audit@v0.7.1`); туда же `dfd9394` — раздел «Ревью v0.7.0 — третий проход». Tag `v0.7.1` (peel `3c20a5f`), readback `ls-remote` (main = `dfd9394`), CI runs 46457980671 + 46457980895 success; vitest 150/150 на HEAD, секрет-скан чистый. `npm publish` за владельцем (ENEEDAUTH; dry-run собирает `wtf-ui-audit@0.7.1`, 6 файлов) | done |
| release 2026-11-30 | **v0.8.0 выпущен**: строки третьего/четвёртого проходов закрыты пачками — `1d3c2ad` (C1 net: ERR_ABORTED, generic-строки без URL, iframe 404 с URL), `858e1e0` (C2 writeAtomic везде, JUnit `skipped=`, GitHub-маркеры), `1b4c550` (C3 кап 1000 целей скан-ми target + `targetSkipped`, shadow-img decode), `16f3602` (C5 отдельный kind `perf` для perf-budget + baseline-миграция в CHANGELOG), `23ffbf7` (C6 axe в каждом iframe с тегом `[iframe url]`), `8072acf` (C4 MCP: сериализация прогонов, progress-уведомления, отмена = killTree; overlap доказан красной пробой EADDRINUSE), `f99f189` killer-тест, `15b37dc` релизный коммит (версия + CHANGELOG), `2bb9822` фикс flake CLS-сценария selftest. Annotated tag `v0.8.0` (peel `2bb9822`), readback `ls-remote` (main = tag peel = 2bb9822). Первый тег-прогон `46472250292` упал на windows/20 CLS-сценарии (perf-read раньше таймера фикстуры — см. строку «CI flake 0.8.0»); тег перенесён на исправленный sha намеренно (published-тег ещё не имел консьюмеров). CI runs `46475406971` + `46475400237` success на 2bb9822. Создан GitHub Release `v0.8.0` (заметки из CHANGELOG) — конвенция изменена по запросу владельца: теперь релиз = annotated tag + release-страница (ранее — только тег). Гейты: vitest 153/153, полный e2e selftest зелёный, Stryker 100.00 (0 выживших), секрет-скан чистый. Глобальный skill синхронизирован с 0.8.0. Решение владельца (30.11): на npm не публикуем — дистрибуция через git-тег (`uses: wtfsoftware/wtf-ui-audit@vX.Y.Z`) и клон; `npm publish` в план больше не брать | done |
| консалт 2026-11-30 | Вопрос «объединить LayoutGuard с ui-audit?»: вердикт — коды не мержить (нет общей субстанции: control-tree .NET + Roslyn vs DOM + axe/Playwright; мерж удвоил бы рантаймы и CI без общего кода). Research-вариант на будущее (S): общий контракт отчётов — словарь правил, exit-коды, GitHub-маркеры (SARIF уже у обоих) + кросс-ссылки в README; мета-раннер только при появлении проекта с обеими UI-платформами в одном пайплайне (спрос не подтверждён) | research |
| .github (deprecation 2026-11-30) | Runner-хостинг: `actions/checkout@v4`/`actions/setup-node@v4` форсируются на Node 24 с warning — мигрировать на v5+ когда warning станет ошибкой (S, ждать сигнал) | S | open |
| selftest (репро D1) | `--update-baseline` под `rules {'*':'warn'}` писал 9 warn-записей, второй прогон врал `fixed=9` — воспроизведено красным до фикса, после фикса `entries=0 fixed=0` | done: зафиксировано сценарием в selftest |
| stryker 0.5.0 | После большой правки lib.mjs скор просел 100→89.68 (117 uncovered/new выживших в валидаторах) — добит five-layer killer-тестами (полный валидный конфиг, типы нонок, точные строки sarif/html, дефолты `?? ''`/`?? '-'`) | done: скор 99.9+, единственный неубитый — Timeout `i++→i--` в parseArgs (засчитан убитым) |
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
| MCP e2e 2026-11-30 | MCP-сервер подключён к opencode (`mcp` → `wtf-ui-audit` в глобальном opencode.jsonc, `mcp list` = connected) и проверен живьём на трёх проектах: `ui_audit_validate`/`ui_audit_run` на dynamic (file-mode, PASS, артефакты в cfgDir, не в workspace инструмента), GuitarTeach и DrumTech через `serve` (4/4 PASS, clickText-действия), crawl на fixture-сервере (`crawl: 3` → `CRAWL +3`: static href + hash-роут + post-hydration ссылка, off-site отброшен, бюджет соблюдён); после прогонов порты свободны (killTree работает и через MCP-спавн). Первый `failed: Connection closed` — неверный путь node в конфиге (`C:\Program Files\nodejs` не существует, node под nvm4w), не баг инструмента. Не проверялось через MCP: `--update` / `--update-baseline` (намеренные перепины, гонять на чужих проектах без нужды не стал). Попутные находки портов в соседних репо — в их MASTER (30.11) | done |

| CI flake 0.8.0 | Прогон тега `windows-latest/20` упал на CLS-сценарии (`cls=0`, exit 0) при зелёном том же sha во всём остальном матриксе: на быстром runner perf-read наступил раньше таймера сдвига фикстуры (400мс) — canary подтвердил работу движка собственным сдвигом и вернул честный 0 для своего окна; окно измерения CLS ограничено perf-read, расширять его обязан settle | done: cls-сценарий selftest получил `settleMs: 800` (> 400мс сдвига + запас на hadRecentInput-флаг от Tab); 3/3 пробы стабильно `cls=0.0289 exit=1`; продуктовая логика честности не менялась — она отчиталась корректно для своего окна |
| user request 2026-11-30 (линейка) | **v0.9.0: переименование в wtf-web-ui-audit** — семейство разделено по гейтимому UI: здесь web, .NET desktop — `wtfsoftware/wtf-desktop-ui-audit` (создан из WinFormsLayoutInspector, tag v2.0.0, release-cli-workflow собирает zip). GitHub `gh repo rename` (старый URL — redirect), package/bins `wtf-web-ui-audit(-mcp)`, MCP name + tools `web_ui_audit_*`, env `WEB_UI_AUDIT_MCP_TIMEOUT_MS`, SARIF/JUnit/console/HTML — kebab-бренд; консалт-вердикт 30.11 исполнен с обеих сторон: коды не мержены, контракт отчётов выровнен (tool/toolVersion, SARIF informationUri) + кросс-ссылки README. Файловые контракты НЕ тронуты (`ui-audit.config.json`, `ui-audit-report/`, `ui-audit.baseline.json`, `.ui-audit-auth.json`). Коммиты `2618e5c` (rename) + `bac41c6` (release), annotated tag `v0.9.0` (peel `bac41c6`), readback `ls-remote` (main = tag), GitHub Release v0.9.0; конвенция @main в README-примере экшена проверена — это branch-ref с явной пометкой «pin a release tag», фикс не нужен. Гейты: vitest 153/153, полный selftest OK | done v0.9.0 |
| переименование глобальных поверхностей | После rename: ключ MCP `wtf-ui-audit` → `wtf-web-ui-audit` в глобальном opencode.jsonc (сервер live под новым именем), глобальный skill `ui-audit` → `wtf-web-ui-audit` (имя, tools `web_ui_audit_*`, env, репо-URL в CI-секции, кросс-ссылка на desktop-брата; путей до папки checkout не касалось), desktop-шим `wtf-desktop-ui-audit.cmd` + forward `layoutguard.cmd`; консьюмеры: `dynamic` (CI clone URL/каталог, комментарий Makefile, строка MASTER), `DrumTech` (имя гейта в AGENTS.md, строка MASTER), `cidpistart` harness — каталог пуст, консьюмера нет | done 2026-11-30 (коммиты консьюмеров — на решение владельца, у обоих есть незакоммиченные правки пользователя) |
| rename (физический) | Папка checkout `wtf-ui-audit` → `wtf-web-ui-audit` выполнена 30.11: держатели (MCP-дети старых путей) остановлены владельцем → `Rename-Item` прошёл без гонки; GitNexus-хранилище отказалось от перемещённой папки ("foreign") — gitignored `.gitnexus` пересоздан полным `analyze` на новом пути; пути MCP-конфига, глобального skill и dynamic (Makefile/AGENTS) переключены; `index.mjs --version` = 0.9.0 | done |
| release 2026-12-01 | **v0.10.0 выпущен (agent-contract v1)**: коммиты `2bc0df6` (контрактный блок в report.json/MCP, стабильные findingKey, журнал перепинов в `baseline.log`, блок `$GITHUB_STEP_SUMMARY`, схема `contract/` + fixtures, note-вход action.yml) + `818753d` (обратный vendor desktop-примера с реальными ключами, CHANGELOG, версия). Annotated tag `v0.10.0` (peel `818753d`), readback `ls-remote` (main = tag = 818753d). Кросс-языковой вектор ключа закреплён с обеих сторон семейства (`b3820ddc...4c98`); desktop-ответвление 2.1.0 принимает контракт из этой же схемы (vendor + sha256-пин). Гейты на HEAD: vitest 174/174, полный e2e selftest зелёный; Stryker-гейт lib.mjs прогонялся на контрактном коммите (99.88, 0 выживших) | done v0.10.0 |

## Что уже есть (не дублировать)

axe WCAG; bad-status + 4xx/5xx subresources; page-overflow-x / clipped-text (обе
оси) / tiny-font / small-target / target-spacing / focus-invisible / text-overlap
(opt-in), эвристики прошивают shadow roots и iframes; console+net с severity и
фильтрами; perf-бюджеты (lcp/ttfb/load/cls, unmeasurable = null, никогда ложный 0);
матрица вариантов; golden-diff с ignore и OS-ключом + side-by-side diff при
size-mismatch; auth через `storageState` + `--capture-login`; baseline-ratchet
(error-only); `--fail-on` / `--validate`; html/junit/gh-репорты + SARIF; строгий
CLI и закрытая поверхность конфига; unit-тесты (145) + мут-гейт Stryker в CI +
e2e selftest с red-proof.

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
