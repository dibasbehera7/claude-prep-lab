# Claude Prep Lab Plugin

Packages the **`claude-prep-lab`** skill for maintaining and enhancing the offline **Claude Certifications Exam Prep Lab** (`<project-root>`).

## Included Skill
- **`claude-prep-lab`**: Full architecture map, 4-exam blueprints & schedule, question JSON schema & quality invariants, safe Windows `start.bat`/PowerShell/UI edit rules, Excel/Word sync runbooks, notification/digest workflows, and strict verification checklist.

## Key Defaults
- **Port:** `http://127.0.0.1:8766` (keeps `8765` free for the AWS exam prep app)
- **Active Tracks:** `CCAO-F`, `CCDV-F`, `CCAR-P`, `CCDV-P` (`CCAR-F` archived at `data/archive/CCAR-F/`)
- **Bank Size:** 36 sets / 1,200 original questions (300 unique Qs per cert: 6 section sets + 3 unique Official Full Mocks)
