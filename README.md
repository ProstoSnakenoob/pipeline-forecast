# Pipeline Forecast (Jenkins · GitHub Actions)

A [BUSY Bar](https://busy.app) app that turns your **Jenkins** job or **GitHub Actions** workflow into a glanceable 72×16 status light:
the **weather** of the job's health, a **live stage bar** while a pipeline runs, a **last-5 build browser**
(turn the wheel to see which stage failed), and a hard-to-miss **alert** (frame, LED, optional sound) when the build breaks —
plus a green **"fixed!"** flash when it recovers.

Category: **Dev & Monitoring** · TypeScript · no runtime dependencies · 18 KB bundled

## Screens and controls
| Screen | Navigation / Trigger | Display & Behavior |
| :--- | :--- | :--- |
| **Main** *(general info)* | Default screen | • Animated weather icon<br>• Rotating info line every 4 s: `#142 PASS` → *job name* → `HEALTH 95%` *(health shows 2× as often in bad weather)*<br>• **Last 5 builds** as diamonds: `green` / `red` / `amber` / `grey`, `blue` = running |
| **Deploy** | Press `Start` | • Current stage + percent ↔ elapsed ↔ time left (`-0:42`)<br>• Segmented pipeline bar: `green` = done, pulsing `blue`/`yellow` = running, `red` = failed, `dark` = waiting<br>• Post-build: shows final bar (e.g., `FAIL: TEST`) |
| **History** | Press `Start` again, or turn `Wheel` | • Pipeline bar of one of the last 5 builds (e.g., `FAIL: PACKAGE`)<br>• 5 markers colored by build state (selected marker is larger) |
| **Who** *(details)* | Press `OK` *(wheel push)* | • Selected build info: `PASS 5M AGO` · `MARIA.D / MAIN / 1:23`<br>• Left strip: 5 segments colored per build (selected is wider)<br>• `Wheel` cycles through builds; `OK` returns |
| **Replay** | Build passed between two polls | • Fast-forward replay of missed stage animations → green `PASS` |
| **Failure alert** | Last build failed | • Blinking red side bars, `FAIL: TEST`, culprit name, red LED, optional sound<br>• Dismiss with `Start` or `OK` |
| **Fixed!** | Failed build turns green | • 3 s green screen flash, green LED, optional sound |
| **Setup hint** | Empty URL / repo | • Scrolls: `NOT SET UP · OPEN WEB UI > APPS > SETTINGS. PRESS START FOR DEMO`<br>• Auto-starts demo mode after 8 s |
| **Error** | No data yet / Stale data | • **No data:** Provider + fix hint (`JENKINS: CHECK USER ID AND API TOKEN`) over short code: `AUTH ERR`, `NOT FOUND`, `NO NET`, `TIMEOUT`, `RATE LIMIT`, `TOO BIG`, `BAD URL`, `BAD JSON`, `HTTP ERR`<br>• **Stale data:** Blinking amber pixel on screen |

Long texts (job names, authors, hints) scroll as a marquee by the firmware: it starts 1.5 s after the screen has settled and repeats; text that does not change is never re-sent, so the scroll is not restarted by the redraws.

Weather: 80–100 % sun · 60–79 % sun + cloud · 40–59 % cloud · 20–39 % rain · 0–19 % storm with lightning.

**Side LED:** blue while a build runs (amber if a stage is unstable, red if a stage already failed), red on a failed build, green on recovery, off otherwise.

## Back display (160×80, 16 greys)

The back panel carries a summary dashboard, so the front display stays clean and readable from afar:

```
JENKINS TEST                          #143
HEALTH          PASS 4
95%             FAIL 1
                RUN  0
IVAN.U / MAIN / 5M AGO
[▇] [▇] [▯] [▇] [▇]      last 5 builds: bar height = duration,
#139 #140 #141 ...        hollow = failed, blinking = running
```

The panel draws its own status icons (Wi-Fi, sound, USB, battery) over the right-hand ~16 px, so all content stays inside x = 4 … 140. The build you are on (wheel / OK) glows with a blinking grey halo (opaque greys, no alpha, always created first so it stays behind the bars). On a failed build the back shows `BUILD FAILED`, the stage and the author; when a failed build turns green it shows `FIXED!` together with the front flash; when a build finishes while nobody is looking it shows `NEW BUILD` + `#N PASS` + author, alternating with the dashboard every 4 s until the next button press; when the app is not set up or cannot connect it shows the longer hint that does not fit the front. The panel has no colour, so state is told by shape: solid / hollow / blinking.

## Notifications: "what changed while I was away"

* **New-build marker:** when a build finishes that the bar has not reported before, its diamond **pops** (7×7 colour ↔ 5×5 white) and the info line starts with `NEW #146 PASS`. It keeps going until **any button** is pressed, so a result is never lost even if you were away for hours.
* **Missed-build replay:** with fast tests a build can start and finish between two polls, so the stage bar never animates. When a successful build was never seen running, the bar replays its stages one by one and ends on a green `PASS`. A build you watched live is not replayed.
* **Failures** keep their alert (red frame, red LED, sound); a **recovery** keeps the `FIXED!` flash.

## Demo Mode

Turn on **Demo mode**, or leave the provider unconfigured and press **Start** on the setup hint (it also starts by itself after 8 s).
Demo content is marked: violet job name, `DEMO` next to the percent, `DEMO FAIL` in the alert, and the main screen says `DEMO: PRESS START FOR NEXT`.
**Nothing advances by itself:** the big **Start** button turns to the next scenario, which then loops its little animation. **OK** and the **wheel** work as in real use inside a scenario (browse the five builds, see who ran them); the demo plays the wheel itself in scenarios 4–5 until you touch it.

```
1 SUNNY    main screen: sun, last 5 builds
2 BUILD    #143: five stages turn green, LED blue, time and time left
3 WEATHER  sun+cloud → cloud → rain → storm
4 WHEEL    last 5 builds, stops on the failed #140 (FAIL: PACKAGE)
5 INFO     who ran each of the last five builds, state colours
6 FAIL     #144 dies in TEST → alert, DEMO FAIL, LED red
7 FIXED    #145 is green again → "FIXED!" flash, LED green
8 MISSED   #146 passed unseen → fast stage replay, then the new diamond pops
```

## Configure (no typing on the device)

Settings are edited in the BUSY Bar web UI from a computer or phone: **Apps → Pipeline Forecast → Settings**. Press **Save**, then **Restart** so the app re-reads them.

Pick the provider with the **GitHub Actions** toggle (off = Jenkins); only the fields of the chosen provider are used.

| Setting | Jenkins | GitHub Actions |
| --- | --- | --- |
| Provider toggle | off | on |
| Target | `Jenkins URL` e.g. `http://jenkins.lan:8080`<br>`Job` e.g. `my-pipeline`, `team/app`, `a, b` | `GitHub repo` as `owner/name`, several as `a/x, b/y` |
| Optional | – | `workflow file` e.g. `ci.yml`<br>`branch` e.g. `main` |
| Auth | `User` + `Jenkins API token` (read-only user) | `GitHub token`: fine-grained PAT with *Actions: read*. Needed for private repos, optional for public ones |
| Check for builds every / while a build runs | `30` s / `3` s | floors of `30` s / `5` s are enforced |

**Jenkins token:** Jenkins → your user → *Configure* → *API Token* → *Add new Token*.
**GitHub token:** GitHub → *Settings → Developer settings → Fine-grained tokens*, repository access to the watched repo, permission *Actions: Read-only*.

**What GitHub shows:** a run list of a whole repository mixes workflows, branches and events (different number series, PR and dependabot runs). Without `workflow file` / `branch` the client therefore follows what GitHub shows for the repository: the **default branch**, **push** events and the workflow of its newest run (its name is added to the title, e.g. `LANDING CI`). Set `workflow file` and `branch` to pin your own pipeline; if the filters match nothing (e.g. a PR-only workflow) it retries once without them. Note this is per workflow: GitHub's combined ✓/✗ per commit (all checks) is not what the diamonds show.

**GitHub rate limits** (60 requests/h anonymous, 5000/h with a token): the client reads `x-ratelimit-remaining/reset` and never polls faster than it can afford; when the quota is exhausted it waits for the reset and shows `RATE LIMIT`. Scrolling through old runs never spends the last 12 requests: the bar then shows one segment in the run's colour instead of its jobs. A workflow *job* is a *stage* in the bar, the run's trigger is the culprit, and the "weather" is the success rate of the last 5 finished runs.

| Other settings | |
| --- | --- |
| LED alerts | red LED on failure, blue while building, green on recovery |
| Fail / Fixed sound | optional firmware sound as a `shared/...` stock path; empty = silent |

Sounds use the firmware's stock sounds (`stock_path` of `POST /api/audio/play`); see the web UI `/docs` or the *Stock assets* guide of [busylib-py](https://busy-app.github.io/busylib-py/). A wrong name only logs a message.
The device must reach the CI server over Wi-Fi; Jenkins with a self-signed HTTPS certificate may be rejected — use HTTP on a trusted LAN or a proper certificate.

**"The BUSY Bar refused these values … version 2, the schema's is 3":** the settings page in your browser still holds the old schema. Reload the page (and restart the app) after every `app:install`.

## Install

Requires BUSY Bar firmware 1.3.1+, Node.js 24.

```bash
npm create @busy-app/app jenkins-weather
cd jenkins-weather
# copy this repo's src/ over the generated src/ (keep the template's own package.json, tsconfig and shared/)
# merge package.scripts.json into package.json, then:
npm i -D eslint typescript-eslint
npm run typecheck && npm run lint && npm test
npm run build && npm run app:install && npm run app:run
```

Keep the `id`/`api_version` that the template generated in `src/appmeta/manifest.json`; set `heap_size_kib` to 512 (GitHub responses are big, see below).

## Endpoints used

Jenkins requests use `tree=` filters (the app runs in a 256 KiB heap), Basic Auth, an 8 s timeout, one request at a time and exponential back-off (5 s → 2 min) on errors.

* `/job/<JOB>/api/json` — `healthReport`, `lastBuild`, `builds[number,result,building]{0,10}`
* `/job/<JOB>/<N>/api/json` + `/<N>/wfapi/describe` — stages of an older build, only when you scroll to it (cached)
* `/job/<JOB>/lastBuild/api/json` — `building`, `result`, `culprits`, `changeSets`
* `/job/<JOB>/lastBuild/wfapi/describe` — pipeline stages (Pipeline Stage View; freestyle jobs fall back to one pulsing segment)
* `/job/<JOB>/lastCompletedBuild/wfapi/describe` — once per build, to know how many stages are still *pending*
* GitHub: `GET /repos/{repo}/actions[/workflows/{file}]/runs?per_page=10[&branch=]` and `GET /repos/{repo}/actions/runs/{id}/jobs` (cached for finished runs)

## Troubleshooting

* **`BAD URL`** — the address is malformed (needs `http://` or `https://`) or the runtime refused it. Jenkins `tree=` filters are percent-encoded because strict URL parsers reject raw `[ ] { }`.
* **`NO NET`** — the Bar could not connect. Check that `<Jenkins URL>/job/<JOB>/api/json` opens in a browser *from the same network*. Temporary tunnels (localhost.run, ngrok free) get a new address on every start: paste the new one into the settings, Save, Restart.
* **`AUTH ERR` on Jenkins** — the console line says whether credentials were sent and who Jenkins thinks you are (`anonymous` = no/invalid credentials). `User` must be the Jenkins *user ID* (Manage Jenkins → Users), the token must belong to that user. Test: `curl -u ID:TOKEN <url>/job/<JOB>/api/json?tree=name`. Jenkins and GitHub tokens are separate fields: a Jenkins token sent to GitHub is rejected with 401 even for public repos.
* **`AUTH ERR`** — wrong user / API token (Jenkins) or token without *Actions: read* (GitHub). **`NOT FOUND`** — wrong job / repo name.

## Memory (JS heap)

`res.json()` holds the whole body and its parsed copy in the heap. A GitHub *runs* list is bulky (every run carries two repository objects: 10 runs ≈ 91 KiB, which overflowed a 256 KiB heap), so the client asks for only what it shows: `per_page=5&exclude_pull_requests=true` (≈ 45 KiB) and `jobs?per_page=20`, caches finished runs' jobs, and refuses any body above 150 KB (`Content-Length`) instead of crashing: first it retries with fewer runs (5 → 3 → 2 → 1; big repositories send ~25 KiB per run), and only if even one run is too big does it show `TOO BIG`. The manifest requests 512 KiB: a runs list of a large repository (≈ 25 KiB per run, e.g. 127 KiB for 5 runs) overflowed 384 KiB.

## Architecture

```
src/
  main.ts       lifecycle: settings, poll loop, tick, input, alerts, cleanup
  types.ts      Snapshot / Model / Settings contracts
  config.ts     screen, palette, layout, timings, settings validation
  jenkins.ts    Jenkins client -> Snapshot
  github.ts     GitHub Actions client -> Snapshot (+ rate-limit aware minDelayMs)
  mock.ts       Demo Mode scenarios -> same Snapshot shape
  events.ts     "build failed" / "build recovered" detection
  sprites.ts    procedural 16×16 weather frames -> merged rectangles
  scenes.ts     pure: Model -> frame (main / deploy / history / alert / flash / setup / error + LED)
  renderer.ts   diffing sender: one request in flight, unchanged elements never resent
  device.ts     /api/display/draw, /api/audio/play, /api/apps/settings
  util.ts       base64, timeout, ASCII transliteration (Cyrillic names)
tools/          selftest.mjs, sim.mjs, render_png.py, TS loader hooks
```

* **No leaks:** every timer is cleared on exit, request timeouts clear their own timers, the listener is removed after the Back handler returns.
* **Cheap display traffic:** frames are diffed per element id, so text scrolling runs in firmware and is never restarted; ~2 draw requests per second on average.
* **Testable:** scenes and events are pure functions; `npm test` covers utils, settings, sprites, event detection, every scene, LED rules and the Jenkins and GitHub clients against fake servers.

## Display notes (measured in the emulator)

* Rectangles get a white border unless `border_width` is `0`: every rectangle sets it explicitly, including the 1×1 "parked" ones. A vanished element is parked off-screen (72,16 / 160,80), never at (0,0), where it would show as a stray white dot.
* Elements are drawn in the order they were created, so a halo created later would cover the bars: halos are always part of the first batch of their scene.
* The `small` font has 5-row capitals with 2 empty rows above them, so two lines sit at `y=0` and `y=7`. All text is drawn in capitals: the font's 3-row lowercase is hard to read on 16 rows.
* The side LED keeps its colour until told otherwise, so every scene sends its LED colour (black = off).

## Develop without a device

```bash
npm test                                          # 54 checks
npm run sim                                       # headless 33 s demo run with a fake clock (+ sound/LED log)
python3 tools/render_png.py frames.json out.png   # contact sheet of sampled frames
```

## Authors

Nazarii Nazarenko ([@ProstoSnakenoob](https://github.com/ProstoSnakenoob))

## License

MIT, see [LICENSE](LICENSE).
