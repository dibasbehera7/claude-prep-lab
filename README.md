# Claude Certifications Exam Prep Lab (Offline Pearson VUE Studio)

A **100% offline, zero-external-CDN** exam-prep web studio covering your **4 active Anthropic Claude Certifications** (`CCAR-F` archived under `data/archive/CCAR-F/` since it is not a prerequisite for `CCAR-P`) using the **8-Week Full-Lecture + Mock Mastery Plan** (`2027-01-01` → `2027-02-27`, **14-day Saturday cadence**, **120 min active exam timer / 135 min Pearson VUE seat time**):

| Order | Code | Certificate Name | Exam Length | Prep Window | Exam Date | Time Slot (IST) |
| :---: | :--- | :--- | :---: | :---: | :---: | :---: |
| 1 | **`CCAO-F`** | Claude Certified Associate - Foundations | **120m active** *(135m seat)* | Jan 1 – Jan 15 (15d) | **Sat `2027-01-16`** | Check-in `15:15` · Exam **`15:45 – 18:00`** |
| 2 | **`CCDV-F`** | Claude Certified Developer - Foundations | **120m active** *(135m seat)* | Jan 17 – Jan 29 (13d) | **Sat `2027-01-30`** | Check-in `15:15` · Exam **`15:45 – 18:00`** |
| 3 | **`CCAR-P`** | Claude Certified Architect - Professional | **120m active** *(135m seat)* | Jan 31 – Feb 12 (13d) | **Sat `2027-02-13`** | Check-in `15:15` · Exam **`15:45 – 18:00`** |
| 4 | **`CCDV-P`** | Claude Certified Developer - Professional | **120m active** *(135m seat)* | Feb 14 – Feb 26 (13d) | **Sat `2027-02-27`** | Check-in `15:15` · Exam **`15:45 – 18:00`** |

*(**1,200 active, original, strictly validated questions** across **36 sets** — **300 unique Qs per cert**: 6 separate section sets [90 Qs] + **3 completely unique Official Full Mocks [210 Qs]**; zero repeated questions. 150 `CCAR-F` Qs safely archived in `data/archive/CCAR-F/`. Why `135 min`? Pearson VUE allocates **120 min active question timer** + **~15 min** for NDA, tutorial & post-exam survey.)*

## Daily Structure ("Learn → Build → Drill → Lock")
Tracked interactively inside **`data/study_plan.json`** (58 days) + **`data/progress.json`**:
- **Morning · Learn (40%, `08:00` IST):** Complete official Skilljar / `academy.claude.com` lectures & docs.
- **Afternoon · Build (30%, `13:30` IST):** Mini hands-on lab/check + Study Mode practice.
- **Evening · Drill (20%, `18:30` IST):** Timed Exam Mode set or Full Mock (tag lucky guesses with `U`).
- **Night · Lock (10%, `21:30` IST, No Exam):** Mistake Drill + 1-page Cheat Sheet.
- **Daily Progress Email Digest (`22:00` IST):** HTML + TXT progress digest (`output/last_daily_progress_email.{html,txt}`).

## One-Click Launch
Double-click **`start.bat`** (`http://127.0.0.1:8766`, keeping `8765` free for your AWS exam prep app).

## Exports & Sync
- `output/Claude_Certs_Progress_Tracker.xlsx` (**7 tabs**, 2 charts, **1,200 Question Log rows**, **58-day Study Plan**)
- `output/Claude_Certs_Cheat_Sheet.docx` (Live Snapshot for 4 Tracks, 1-Page Rapid Review, 2026 Reference Tables, Dynamic Missed/Unsure Log)

## Validation & Reminders
```powershell
.venv\Scripts\python.exe scripts\build_bank.py --strict
.\scripts\setup_scheduler.ps1
```

## Reusable Antigravity Plugin (`plugins/claude-prep-lab`)
Copy `plugins/claude-prep-lab/` into:
- **Global:** `~/.gemini/config/plugins/claude-prep-lab/`
- **Workspace:** `<project-root>/.agents/plugins/claude-prep-lab/`

Maintainer: [dibasbehera](https://github.com/dibasbehera7) · License: MIT

## Disclaimer
All **1,200 questions** are 100% original scenario-based study questions modeled on publicly published Anthropic exam blueprints (including late-2026 v1.1 updates). Not affiliated with Anthropic or Pearson VUE.
