---
name: claude-prep-lab
description: Maintain, extend, validate, and enhance the offline Pearson VUE-style Claude Certifications Exam Prep Lab web app (CCAO-F, CCDV-F, CCAR-P, CCDV-P) at <project-root>. Use when adding or editing question sets/mocks, changing UI/UX, updating exam dates or the 58-day study plan, tuning Excel/Word exports, configuring Windows Task Scheduler/email reminders, or fixing start.bat/server issues.
---

# Claude Prep Lab — Project Maintenance & Enhancement Skill

Use this runbook whenever enhancing or troubleshooting the offline **Claude Certifications Exam Prep Lab** at:
`<project-root>`

## 1. Non-Negotiable Project Constraints
- **100% Offline, Zero External CDNs:** Vanilla HTML/CSS/JS only, Python stdlib `ThreadingHTTPServer`, `.venv` with `openpyxl` and `python-docx`. Never add CDN `<script>`, `<link>`, or remote font URLs.
- **Dedicated Port `8766`:** Always default to `http://127.0.0.1:8766`. **Never use `8765`** — the user reserves `8765` for their AWS exam prep web app.
- **No Leaked Exam Dumps:** Author 100% original scenario-based questions aligned to official/publicly published Anthropic exam guides (including post–Dec 7, 2026 v1.1 blueprint updates).
- **No `+30m ESL (150m)`:** Keep standard **`120 min` active question timer** (`135 min` total Pearson VUE seat time = 120m active + ~15m NDA, tutorial, and post-exam survey). Do not re-add `eslMinutes` or ESL toggles unless the user explicitly asks.
- **Never Clobber Progress:** Treat `data/progress.json` carefully (atomic writes + rolling backups in `data/backups/`). Never wipe `data/progress.json` unless explicitly asked to reset.
- **Respect `start.bat` Launch Preference:** When asked to fix `start.bat` without launching, do not start the server.

## 2. Current Active Architecture & Tracks

```text
<project-root>\
├── start.bat                        # One-click launcher (port 8766; uses .venv)
├── server.py                        # ThreadingHTTPServer (default --port 8766)
├── .env.example                     # Optional Gmail SMTP fallback config
├── README.md
├── data/
│   ├── certs.json                   # 4 active certs, domain weights, Skilljar URLs, 2026 model/cloud specs
│   ├── config.json                  # Editable examDates, examTimeSlots, examBookingStatus, notification times
│   ├── study_plan.json              # 58-day Learn -> Build -> Drill -> Lock plan (2027-01-01 -> 2027-02-27)
│   ├── progress.json                # Atomic disk state (+ dailyPlanProgress, pausedSession, review pools)
│   ├── backups/                     # Rolling timestamped progress backups
│   ├── archive/CCAR-F/              # Archived 150 CCAR-F Qs (removed from dashboard; not a prereq for CCAR-P)
│   └── questions/
│       ├── index.json               # Generated ONLY by scripts/build_bank.py
│       └── {CCAO-F,CCDV-F,CCAR-P,CCDV-P}/
│           ├── set_01_morning_1.json      # 15 Qs beginner (12 single, 3 multi)
│           ├── set_02_morning_2.json      # 15 Qs beginner (12 single, 3 multi)
│           ├── set_03_afternoon_1.json    # 15 Qs intermediate (11 single, 4 multi)
│           ├── set_04_afternoon_2.json    # 15 Qs intermediate (11 single, 4 multi)
│           ├── set_05_evening_1.json      # 15 Qs advanced (11 single, 4 multi)
│           ├── set_06_evening_2.json      # 15 Qs advanced (11 single, 4 multi)
│           ├── set_07_full_mock.json      # 70 Qs Official Full Mock #1 (54 single, 16 multi)
│           ├── set_08_full_mock_2.json    # 70 Qs Official Full Mock #2 — v1.1 Dec 2026 Focus
│           └── set_09_full_mock_3.json    # 70 Qs Official Full Mock #3 — Capstone Synthesis
├── static/
│   ├── index.html                   # SPA shell (offline, 4-cert switcher, schedule table, daily plan, modals)
│   ├── styles.css                   # Responsive 4-cert switcher + 3-col sets grid + Pearson VUE exam UI
│   └── app.js                       # Dashboard, exam engine, Study Mode, Mistake Drill, Daily Email, Settings
├── scripts/
│   ├── build_bank.py                # Strict validator + data/questions/index.json builder
│   ├── sync_exports.py              # Regenerates Excel (7 tabs, 2 charts) & Word (6 tables)
│   ├── notify.py                    # Windows Toast (+ BalloonTip fallback) + Gmail SMTP + --daily-summary
│   ├── setup_scheduler.ps1          # Registers 5 daily Task Scheduler jobs from data/config.json
│   └── remove_scheduler.ps1         # Removes all 5 Task Scheduler jobs
└── output/
    ├── Claude_Certs_Progress_Tracker.xlsx
    ├── Claude_Certs_Cheat_Sheet.docx
    ├── last_daily_progress_email.html
    └── last_daily_progress_email.txt
```

### Active 4-Certification Schedule (All Booked, `15:15 IST` Check-in · `15:45 – 18:00 IST`)
| Order | Code | Exam Date | Blueprint | Prep Qs |
| :---: | :--- | :---: | :--- | :---: |
| 1 | `CCAO-F` | `2027-01-16` (Sat) | v1.1 (6 domains, 70 Qs) | 300 |
| 2 | `CCDV-F` | `2027-01-30` (Sat) | v1.1 (8 domains, 70 Qs) | 300 |
| 3 | `CCAR-P` | `2027-02-13` (Sat) | v1.1 (7 domains, 70 Qs) | 300 |
| 4 | `CCDV-P` | `2027-02-27` (Sat) | v1.0 (8 domains, 70 Qs) | 300 |

Target readiness benchmark: **800+ / 1,000 scaled** (`~55/70` raw; passing line is `720 / 1,000`).

### API Endpoints (`server.py`)
- `GET /api/health`, `GET /api/bootstrap`
- `GET /api/questions/<cert_id>?set=<setFile>`
- `GET /api/questions/mistake-pool/<cert_id|ALL>`
- `POST /api/progress`, `POST /api/config`, `POST /api/sync`
- `POST /api/daily-report/preview`, `POST /api/daily-report/send`, `POST /api/notify/test`
- `GET /api/download/<allowed_filename>` (`.xlsx`, `.docx`, `last_daily_progress_email.{html,txt}`)

## 3. Question Bank Schema & Quality Invariants
**File wrapper** (NO `eslMinutes`):
```json
{
  "cert": "CCDV-F",
  "setNumber": 10,
  "title": "Short Clear Title (70 Qs)",
  "slot": "full_mock",
  "day": 6,
  "difficulty": "mixed",
  "recommendedMinutes": 120,
  "questions": []
}
```
**Every question MUST contain all 18 fields:**
`id`, `cert`, `week`, `day`, `slot` (`morning|afternoon|evening|full_mock`), `setNumber`, `difficulty` (`beginner|intermediate|advanced`), `domain` (exact string from `data/certs.json`), `topics[]` (2–3 items), `type` (`single|multi`), `selectCount` (`1` for single; `2` or `3` for multi), `prompt` (≥100 chars recommended, ≥25 hard min), `options[]` (`4` for single; `5–6` for multi), `correctIndices[]` (sorted unique 0-based ints), `concept` (≥40 chars), `missingCheck` (≥35 chars), `optionRationales[]` (exact same length as `options`; starts with `"Correct: "` or `"Incorrect: "`), `keyPoints[]` (2–4 clue words).

**Hard quality checks:**
- **Never escape `$` as `\$`** inside JSON strings (`$18`, not `\$18`).
- **Even answer-letter distribution** across A/B/C/D (and E/F for multi). If rebalancing existing files, shuffle `options[]` and `optionRationales[]` in lockstep, remap `correctIndices[]`, and skip any item whose options reference letter positions (`Option A`, `Both A and B`, `All of the above`).
- **Length parity:** keep `avg correct / avg incorrect` length ratio inside **`0.92–1.08`** (validator hard range `0.85–1.18`).
- **Zero overlap:** target prompt token Jaccard **`< 0.45`** across every set inside the same certification (`scripts/build_bank.py --strict --jaccard 0.45`).
- **Exact full-mock domain counts** must match `mockCount` in `data/certs.json`.
- **Late-2026 coverage:** tier-level framing + API model IDs (`claude-haiku-5-5`, `claude-sonnet-5-6`, `claude-opus-5-6`, `claude-fable-5-2`), Adaptive Thinking (`effort`) & Extended Thinking (`budget_tokens`), Prompt Caching (`cache_control` TTL), Batch API, Structured Outputs, Citations & `"not found"` grounding, Code Execution, Computer Use, MCP, Claude Code (hooks, plugins, settings precedence, headless `-p`), Agent SDK `PreToolUse`/`PostToolUse` hooks, Bedrock / Vertex AI / Microsoft Foundry.

## 4. Enhancement Runbooks

### A. Add or Modify Question Sets / Mocks
1. Check `data/certs.json` for exact `domain` names and `mockCount` weights.
2. Skim existing prompts/topics under `data/questions/<CERT>/` to avoid overlapping scenarios.
3. For large batches (e.g., multiple 70-Q mocks), run **at most 2 parallel subagents at a time** to avoid HTTP 429 rate limits.
4. Keep helper scripts in scratch directories, not inside the repo.
5. Rebuild index & validate strictly:
   ```powershell
   .venv\Scripts\python.exe scripts\build_bank.py --strict --jaccard 0.45
   ```
6. Regenerate exports so `Question Log` row counts match the new bank total:
   ```powershell
   .venv\Scripts\python.exe scripts\sync_exports.py
   ```
7. Update `README.md` / `static/index.html` counts if total sets or Qs per cert changed.

### B. Edit `start.bat` Safely (Windows `cmd.exe` Pitfalls)
- Always escape literal pipes in `echo` as `^|`.
- Always escape literal `(` and `)` inside `if (...)` blocks as `^(` and `^)`.
- Keep port **`8766`** aligned across `start.bat`, `server.py`, `scripts/notify.py`, and `README.md`.

### C. Edit Frontend (`static/index.html`, `styles.css`, `app.js`)
- Keep `sets-grid` aligned to `repeat(3, minmax(0, 1fr))` when showing 6 section sets + 3 full mocks + 1 full-width Night Revision banner.
- Keep `cert-switcher` aligned to the exact number of active certs (`repeat(4, minmax(0, 1fr))`).
- Never reference loop variables before `.map((s) => ...)` (prevents runtime `ReferenceError` blanking dashboard panels).
- Run `node --check static\app.js` after every JS edit.

### D. Update Study Plan, Exam Dates, or Notifications
- Edit `data/config.json` (dates, time slots, IST reminder times, Gmail recipient) and `data/study_plan.json` (daily `learn` / `build` / `drill` / `lock` entries + `setHint` pointing to valid `setFile` stems).
- Test enriched reminders & digest without firing real emails:
  ```powershell
  .venv\Scripts\python.exe scripts\notify.py --slot morning --dry-run --date 2027-01-01
  .venv\Scripts\python.exe scripts\notify.py --daily-summary --preview-only --date 2027-01-01
  ```
- Note: Gmail SMTP requires `.env` (copied from `.env.example` with a Google App Password). The user also has the Gmail plugin connected if agent-sent emails are requested.

### E. Adding / Restoring a Certification (e.g., `CCAR-F`)
- To restore `CCAR-F`: move `data/archive/CCAR-F` back to `data/questions/CCAR-F`, re-add its entry to `data/certs.json` & `data/config.json`, adjust `cert-switcher` grid columns, update `study_plan.json` / `sync_exports.py` / `static/app.js` Cheat Sheet rows, then run `build_bank.py --strict` and `sync_exports.py`.

## 5. Standard Verification Checklist (Run Before Finishing Any Change)
Run from `<project-root>`:
```powershell
.venv\Scripts\python.exe -m py_compile server.py scripts\build_bank.py scripts\sync_exports.py scripts\notify.py
node --check static\app.js
.venv\Scripts\python.exe scripts\build_bank.py --strict --jaccard 0.45
.venv\Scripts\python.exe scripts\sync_exports.py
```
If PowerShell scheduler scripts changed, also verify AST parse (`ParseFile` → `0` errors).
If `server.py` changed, probe `/api/health`, `/api/bootstrap`, `/api/sync`, and `/api/download/...` on a temporary port (bypassing any `HTTP_PROXY` via `ProxyHandler({})` in Python probes) and restart the server only when requested.
