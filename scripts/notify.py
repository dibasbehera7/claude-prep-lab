#!/usr/bin/env python3
"""Desktop (Windows Toast + BalloonTip fallback) & Gmail SMTP reminder + daily progress digest.

Features:
- Existing 4 daily reminders (`morning`, `afternoon`, `evening`, `night`) automatically enriched
  with today's exact Learn/Build/Drill/Lock task from `data/study_plan.json`.
- `--daily-summary` generates a full HTML + plain-text Daily Progress Report from `data/progress.json`
  and `data/study_plan.json`, saves snapshots to `output/last_daily_progress_email.{html,txt}`,
  optionally sends via `.env` Gmail SMTP, and displays a desktop summary notification.

Usage:
  python scripts/notify.py --slot morning
  python scripts/notify.py --daily-summary
  python scripts/notify.py --daily-summary --email --date 2027-01-04
  python scripts/notify.py --daily-summary --preview-only
"""

from __future__ import annotations

import argparse
import html as html_lib
import json
import os
import smtplib
import ssl
import subprocess
import sys
import xml.sax.saxutils as saxutils
from datetime import date, datetime
from email.message import EmailMessage
from pathlib import Path
from typing import Any

ROOT = Path(__file__).resolve().parent.parent
DATA_DIR = ROOT / "data"
OUTPUT_DIR = ROOT / "output"
CONFIG_PATH = DATA_DIR / "config.json"
CERTS_PATH = DATA_DIR / "certs.json"
PROGRESS_PATH = DATA_DIR / "progress.json"
PLAN_PATH = DATA_DIR / "study_plan.json"
ENV_PATH = ROOT / ".env"

SLOT_TO_PHASE = {
    "morning": "learn",
    "afternoon": "build",
    "evening": "drill",
    "night": "lock",
}


def load_dotenv(path: Path) -> None:
    if not path.exists():
        return
    for line in path.read_text(encoding="utf-8").splitlines():
        line = line.strip()
        if not line or line.startswith("#") or "=" not in line:
            continue
        k, v = line.split("=", 1)
        os.environ.setdefault(k.strip(), v.strip().strip('"').strip("'"))


def read_json(path: Path, default: Any = None) -> Any:
    if not path.exists():
        return default
    return json.loads(path.read_text(encoding="utf-8"))


def find_plan_day(plan: dict[str, Any], target_date: str | None = None) -> tuple[dict[str, Any] | None, dict[str, Any] | None]:
    days = plan.get("days", [])
    if not days:
        return None, None
    lookup = target_date or date.today().isoformat()
    for idx, d in enumerate(days):
        if d.get("date") == lookup:
            nxt = days[idx + 1] if idx + 1 < len(days) else None
            return d, nxt
    # If before plan start, return Day 1; if after end, return last day
    if lookup < days[0]["date"]:
        return days[0], days[1] if len(days) > 1 else None
    return days[-1], None


def build_daily_report(target_date: str | None = None) -> dict[str, Any]:
    plan = read_json(PLAN_PATH, {"days": []})
    progress = read_json(PROGRESS_PATH, {"certs": {}, "dailyPlanProgress": {}})
    certs_meta = read_json(CERTS_PATH, {"certs": []})
    cfg = read_json(CONFIG_PATH, {})

    day_obj, next_day = find_plan_day(plan, target_date)
    report_date = target_date or date.today().isoformat()
    daily_prog = progress.get("dailyPlanProgress", {})

    # Overall 8-week phase completion
    total_phases = len(plan.get("days", [])) * 4
    done_phases = 0
    days_touched = 0
    for d in plan.get("days", []):
        dp = daily_prog.get(d["date"], {})
        cnt = sum(1 for k in ("learn", "build", "drill", "lock") if dp.get(k))
        done_phases += cnt
        if cnt > 0:
            days_touched += 1
    overall_pct = round((done_phases / total_phases) * 100, 1) if total_phases else 0.0

    # Active day checklist
    active_date_key = day_obj["date"] if day_obj else report_date
    active_dp = daily_prog.get(active_date_key, {})
    phase_lines = []
    if day_obj:
        for pk in ("learn", "build", "drill", "lock"):
            pinfo = day_obj.get("phases", {}).get(pk, {})
            checked = bool(active_dp.get(pk))
            phase_lines.append({
                "key": pk,
                "label": pinfo.get("label", pk.title()),
                "task": pinfo.get("task", ""),
                "done": checked,
            })
    day_done_count = sum(1 for p in phase_lines if p["done"])

    # Today's quiz attempts across certs
    today_attempts = []
    cert_summaries = []
    certs_passed = 0
    total_wrong = 0
    total_unsure = 0
    total_flagged = 0
    exam_dates = cfg.get("examDates", {})

    for c in certs_meta.get("certs", []):
        cid = c["id"]
        cs = progress.get("certs", {}).get(cid, {})
        best = int(cs.get("bestScaledScore", 0) or 0)
        if best >= c.get("passingScore", 720):
            certs_passed += 1
        w = len(cs.get("wrongIds", []))
        u = len(cs.get("unsureIds", []))
        f = len(cs.get("flaggedIds", []))
        total_wrong += w
        total_unsure += u
        total_flagged += f
        cert_summaries.append({
            "id": cid,
            "week": c.get("week"),
            "examDate": exam_dates.get(cid, c.get("examDate", "")),
            "best": best,
            "attempts": len(cs.get("attempts", [])),
            "reviewPool": len(set(cs.get("wrongIds", [])) | set(cs.get("unsureIds", [])) | set(cs.get("flaggedIds", []))),
        })
        for att in cs.get("attempts", []):
            if str(att.get("completedAt", "")).startswith(report_date):
                today_attempts.append({"cert": cid, **att})

    streak = int(progress.get("overallStreakDays", 0) or 0)
    subject = (
        f"Claude Prep Daily Digest ({active_date_key}) — "
        f"{day_obj['cert'] if day_obj else 'All'} | {day_done_count}/4 Phases Done | {overall_pct}% Plan"
    )

    # Plain-text version
    lines = [
        f"CLAUDE CERTIFICATIONS — 8-WEEK DEPTH + MASTERY DAILY PROGRESS",
        f"Date: {report_date} (Plan Day: {day_obj['dayNumber'] if day_obj else '-'} / {len(plan.get('days', []))} · {active_date_key})",
        f"Track: {day_obj['cert'] if day_obj else '—'} | Focus: {day_obj['topicFocus'] if day_obj else '—'}",
        "",
        f"TODAY'S LEARN -> BUILD -> DRILL -> LOCK CHECKLIST ({day_done_count}/4):",
    ]
    for p in phase_lines:
        mark = "[DONE]" if p["done"] else "[TODO]"
        lines.append(f"  {mark} {p['label']}: {p['task']}")

    lines.extend([
        "",
        f"TODAY'S PRACTICE ATTEMPTS: {len(today_attempts)}",
    ])
    for att in today_attempts:
        lines.append(
            f"  - {att['cert']} | {att.get('setTitle', att.get('setId'))}: "
            f"{att.get('correctCount')}/{att.get('totalCount')} ({att.get('rawPct')}%) -> Scaled {att.get('scaledScore')}"
        )
    if not today_attempts:
        lines.append("  - No scored sets logged yet today.")

    lines.extend([
        "",
        f"OVERALL 8-WEEK PLAN SNAPSHOT:",
        f"  - Plan Completion: {done_phases}/{total_phases} phases ({overall_pct}%) across {days_touched} active day(s)",
        f"  - Certs >= 720: {certs_passed} / {len(cert_summaries)} | Study Streak: {streak} day(s)",
        f"  - Review Pool: Wrong={total_wrong}, Unsure/Guesses={total_unsure}, Flagged={total_flagged}",
        "",
        "PER-CERT STATUS:",
    ])
    for cs in cert_summaries:
        lines.append(
            f"  - {cs['id']} (Exam {cs['examDate']}): Best {cs['best'] or '-'}/1000 | Attempts: {cs['attempts']} | Review Pool: {cs['reviewPool']}"
        )

    if next_day:
        lines.extend([
            "",
            f"UP NEXT ({next_day['date']} · Day {next_day['dayNumber']} · {next_day['cert']}): {next_day['topicFocus']}",
            f"  Morning Learn: {next_day['phases']['learn']['task']}",
        ])

    lines.extend(["", "Local App: http://127.0.0.1:8766  (via start.bat)"])
    text_body = "\n".join(lines)

    # Clean HTML version (zero external resources)
    phase_rows_html = "".join(
        f"""<tr>
            <td style="padding:8px 10px;border-bottom:1px solid #e2e8f0;font-weight:700;color:{'#166534' if p['done'] else '#9a3412'};white-space:nowrap;">
              {'&#10003; DONE' if p['done'] else '&#9744; TODO'}
            </td>
            <td style="padding:8px 10px;border-bottom:1px solid #e2e8f0;font-weight:600;white-space:nowrap;">{html_lib.escape(p['label'])}</td>
            <td style="padding:8px 10px;border-bottom:1px solid #e2e8f0;color:#334155;">{html_lib.escape(p['task'])}</td>
        </tr>"""
        for p in phase_lines
    )

    cert_rows_html = "".join(
        f"""<tr>
            <td style="padding:6px 10px;border-bottom:1px solid #e2e8f0;font-weight:700;">{html_lib.escape(cs['id'])}</td>
            <td style="padding:6px 10px;border-bottom:1px solid #e2e8f0;">{html_lib.escape(cs['examDate'])}</td>
            <td style="padding:6px 10px;border-bottom:1px solid #e2e8f0;font-weight:700;color:{'#166534' if cs['best']>=720 else '#334155'};">{cs['best'] or '&mdash;'}</td>
            <td style="padding:6px 10px;border-bottom:1px solid #e2e8f0;">{cs['attempts']}</td>
            <td style="padding:6px 10px;border-bottom:1px solid #e2e8f0;">{cs['reviewPool']}</td>
        </tr>"""
        for cs in cert_summaries
    )

    attempts_html = "".join(
        f"<li><strong>{html_lib.escape(att['cert'])}</strong> — {html_lib.escape(str(att.get('setTitle', att.get('setId'))))}: "
        f"{att.get('correctCount')}/{att.get('totalCount')} ({att.get('rawPct')}%) · Scaled <strong>{att.get('scaledScore')}</strong></li>"
        for att in today_attempts
    ) or "<li>No scored practice sets logged yet today.</li>"

    next_html = (
        f"""<div style="margin-top:16px;padding:12px 14px;background:#f8fafc;border-left:4px solid #3b82f6;border-radius:6px;">
          <strong>Up Next — {html_lib.escape(next_day['date'])} (Day {next_day['dayNumber']} · {html_lib.escape(next_day['cert'])}):</strong>
          {html_lib.escape(next_day['topicFocus'])}<br/>
          <span style="color:#475569;font-size:13px;">Morning Learn: {html_lib.escape(next_day['phases']['learn']['task'])}</span>
        </div>"""
        if next_day else ""
    )

    html_body = f"""<!DOCTYPE html>
<html><body style="margin:0;padding:18px;font-family:'Segoe UI',Arial,sans-serif;background:#f4f6f9;color:#0f172a;">
  <div style="max-width:680px;margin:0 auto;background:#ffffff;border:1px solid #d8dee6;border-radius:10px;overflow:hidden;">
    <div style="background:#0f172a;color:#ffffff;padding:16px 20px;">
      <div style="font-size:12px;color:#fdba74;font-weight:700;text-transform:uppercase;letter-spacing:0.05em;">8-Week Depth + Mastery Plan · Daily Progress Digest</div>
      <div style="font-size:20px;font-weight:700;margin-top:4px;">{html_lib.escape(day_obj['cert'] if day_obj else 'Claude Certs')} — {html_lib.escape(day_obj['topicFocus'] if day_obj else 'Study Progress')}</div>
      <div style="font-size:12px;color:#cbd5e1;margin-top:3px;">Plan Day {day_obj['dayNumber'] if day_obj else '-'} / {len(plan.get('days', []))} ({html_lib.escape(active_date_key)}) · Streak: {streak} day(s)</div>
    </div>
    <div style="padding:18px 20px;">
      <table style="width:100%;border-collapse:collapse;margin-bottom:14px;background:#f8fafc;border-radius:8px;">
        <tr>
          <td style="padding:10px;text-align:center;"><div style="font-size:11px;color:#64748b;">TODAY</div><div style="font-size:18px;font-weight:800;">{day_done_count} / 4</div></td>
          <td style="padding:10px;text-align:center;"><div style="font-size:11px;color:#64748b;">8-WK PLAN</div><div style="font-size:18px;font-weight:800;">{overall_pct}%</div></td>
          <td style="padding:10px;text-align:center;"><div style="font-size:11px;color:#64748b;">CERTS &ge; 720</div><div style="font-size:18px;font-weight:800;">{certs_passed} / {len(cert_summaries)}</div></td>
          <td style="padding:10px;text-align:center;"><div style="font-size:11px;color:#64748b;">REVIEW POOL</div><div style="font-size:18px;font-weight:800;">W:{total_wrong} U:{total_unsure} F:{total_flagged}</div></td>
        </tr>
      </table>

      <h3 style="margin:14px 0 6px;font-size:14px;">Today's Learn &rarr; Build &rarr; Drill &rarr; Lock Checklist</h3>
      <table style="width:100%;border-collapse:collapse;font-size:13px;">{phase_rows_html}</table>

      <h3 style="margin:16px 0 6px;font-size:14px;">Today's Practice Attempts</h3>
      <ul style="margin:0;padding-left:18px;font-size:13px;color:#334155;">{attempts_html}</ul>

      <h3 style="margin:16px 0 6px;font-size:14px;">All 5 Certifications Snapshot</h3>
      <table style="width:100%;border-collapse:collapse;font-size:13px;">
        <tr style="background:#f1f5f9;">
          <th style="padding:6px 10px;text-align:left;">Cert</th>
          <th style="padding:6px 10px;text-align:left;">Exam Date</th>
          <th style="padding:6px 10px;text-align:left;">Best Scaled</th>
          <th style="padding:6px 10px;text-align:left;">Attempts</th>
          <th style="padding:6px 10px;text-align:left;">Review Pool</th>
        </tr>
        {cert_rows_html}
      </table>

      {next_html}
      <p style="font-size:12px;color:#64748b;margin-top:16px;">Open your offline prep studio via <code>start.bat</code> (<code>http://127.0.0.1:8766</code>) to log phases and sync Excel &amp; Word.</p>
    </div>
  </div>
</body></html>"""

    OUTPUT_DIR.mkdir(parents=True, exist_ok=True)
    html_path = OUTPUT_DIR / "last_daily_progress_email.html"
    txt_path = OUTPUT_DIR / "last_daily_progress_email.txt"
    html_path.write_text(html_body, encoding="utf-8")
    txt_path.write_text(text_body, encoding="utf-8")

    return {
        "subject": subject,
        "reportDate": report_date,
        "planDate": active_date_key,
        "dayNumber": day_obj["dayNumber"] if day_obj else None,
        "cert": day_obj["cert"] if day_obj else None,
        "topicFocus": day_obj["topicFocus"] if day_obj else None,
        "dayDoneCount": day_done_count,
        "overallPct": overall_pct,
        "donePhases": done_phases,
        "totalPhases": total_phases,
        "todayAttemptsCount": len(today_attempts),
        "textBody": text_body,
        "htmlBody": html_body,
        "htmlPath": str(html_path),
        "txtPath": str(txt_path),
    }


def send_windows_notification(title: str, message: str) -> tuple[bool, str]:
    if sys.platform != "win32":
        print(f"[NOTIFY] {title} :: {message}")
        return True, "non-windows stdout"

    safe_title = saxutils.escape(title)
    safe_message = saxutils.escape(message)
    ps_title = title.replace("'", "''")
    ps_msg = message.replace("'", "''")

    ps_script = f"""
$ErrorActionPreference = 'Stop'
try {{
    [Windows.UI.Notifications.ToastNotificationManager, Windows.UI.Notifications, ContentType = WindowsRuntime] | Out-Null
    [Windows.Data.Xml.Dom.XmlDocument, Windows.Data.Xml.Dom.XmlDocument, ContentType = WindowsRuntime] | Out-Null
    $template = @"
<toast>
    <visual>
        <binding template="ToastGeneric">
            <text>{safe_title}</text>
            <text>{safe_message}</text>
        </binding>
    </visual>
    <audio src="ms-winsoundevent:Notification.Default" />
</toast>
"@
    $xml = New-Object Windows.Data.Xml.Dom.XmlDocument
    $xml.LoadXml($template)
    $toast = New-Object Windows.UI.Notifications.ToastNotification $xml
    $appId = '{{1AC14E77-02E7-4E5D-B744-2EB1AE5198B7}}\\WindowsPowerShell\\v1.0\\powershell.exe'
    [Windows.UI.Notifications.ToastNotificationManager]::CreateToastNotifier($appId).Show($toast)
    Write-Output 'TOAST_OK'
}} catch {{
    try {{
        Add-Type -AssemblyName System.Windows.Forms
        Add-Type -AssemblyName System.Drawing
        $notify = New-Object System.Windows.Forms.NotifyIcon
        $notify.Icon = [System.Drawing.SystemIcons]::Information
        $notify.Visible = $true
        $notify.ShowBalloonTip(7000, '{ps_title}', '{ps_msg}', [System.Windows.Forms.ToolTipIcon]::Info)
        Start-Sleep -Milliseconds 900
        $notify.Dispose()
        Write-Output 'BALLOON_OK'
    }} catch {{
        Write-Error $_.Exception.Message
        exit 1
    }}
}}
"""
    proc = subprocess.run(
        ["powershell", "-NoProfile", "-ExecutionPolicy", "Bypass", "-Command", ps_script],
        capture_output=True,
        text=True,
        timeout=15,
    )
    if proc.returncode == 0:
        return True, proc.stdout.strip() or "OK"
    return False, (proc.stderr or proc.stdout).strip()


def send_gmail_smtp(subject: str, text_body: str, html_body: str | None = None, recipient: str | None = None) -> tuple[bool, str]:
    user = os.environ.get("GMAIL_USER", "").strip()
    app_pw = os.environ.get("GMAIL_APP_PASSWORD", "").strip()
    to_addr = (recipient or os.environ.get("NOTIFY_TO", "")).strip() or user
    host = os.environ.get("SMTP_HOST", "smtp.gmail.com").strip()
    port = int(os.environ.get("SMTP_PORT", "465").strip())

    if not user or not app_pw or not to_addr:
        return False, "Missing GMAIL_USER / GMAIL_APP_PASSWORD / NOTIFY_TO in .env"

    msg = EmailMessage()
    msg["Subject"] = subject
    msg["From"] = user
    msg["To"] = to_addr
    msg.set_content(text_body)
    if html_body:
        msg.add_alternative(html_body, subtype="html")

    context = ssl.create_default_context()
    with smtplib.SMTP_SSL(host, port, context=context, timeout=20) as smtp:
        smtp.login(user, app_pw)
        smtp.send_message(msg)
    return True, f"Sent to {to_addr}"


def main() -> int:
    load_dotenv(ENV_PATH)
    parser = argparse.ArgumentParser(description="Send Claude Cert Prep reminders & daily progress email")
    parser.add_argument("--slot", default="morning", help="morning | afternoon | evening | night")
    parser.add_argument("--title", default=None)
    parser.add_argument("--message", default=None)
    parser.add_argument("--email", action="store_true", help="Send via Gmail SMTP if configured in .env")
    parser.add_argument("--daily-summary", action="store_true", help="Build & dispatch full daily progress report")
    parser.add_argument("--date", default=None, help="ISO date override for daily summary (e.g. 2027-01-04)")
    parser.add_argument("--preview-only", action="store_true", help="Generate snapshot files without sending")
    parser.add_argument("--dry-run", action="store_true", help="Print payload without firing desktop/email")
    args = parser.parse_args()

    cfg = read_json(CONFIG_PATH, {})
    notif_cfg = cfg.get("notifications", {})
    recipient = notif_cfg.get("recipientEmail") or None

    if args.daily_summary:
        report = build_daily_report(args.date)
        if args.dry_run or args.preview_only:
            print(f"DAILY_REPORT_READY subject={report['subject']!r} html={report['htmlPath']} txt={report['txtPath']}")
            return 0

        ok_desktop, info_desktop = send_windows_notification(
            f"Daily Progress Digest ({report['dayDoneCount']}/4)",
            f"{report['cert']} — {report['topicFocus']} | 8-Week Plan: {report['overallPct']}%",
        )
        print(f"Desktop: ok={ok_desktop} detail={info_desktop}")

        should_email = args.email or bool(notif_cfg.get("gmailSmtpEnabled", False))
        ok_email = True
        if should_email:
            ok_email, info_email = send_gmail_smtp(report["subject"], report["textBody"], report["htmlBody"], recipient)
            print(f"GmailSMTP: ok={ok_email} detail={info_email}")
        else:
            print(f"Saved snapshot: {report['htmlPath']} (Enable Gmail SMTP in Settings or send via Gmail plugin)")
        return 0 if (ok_desktop and (ok_email if args.email else True)) else 1

    # Standard slot reminder (enriched with today's topic from 8-week study plan!)
    slot_cfg = notif_cfg.get("slots", {}).get(args.slot, {})
    plan = read_json(PLAN_PATH, {"days": []})
    day_obj, _ = find_plan_day(plan, args.date)
    phase_key = SLOT_TO_PHASE.get(args.slot)
    phase_task = ""
    topic_prefix = ""
    if day_obj and phase_key:
        phase_task = day_obj.get("phases", {}).get(phase_key, {}).get("task", "")
        topic_prefix = f"[{day_obj['cert']} · {day_obj['topicFocus']}] "

    title = args.title or f"Claude Cert Prep — {slot_cfg.get('label', args.slot.title())}"
    message = args.message or (
        f"{topic_prefix}{phase_task}" if phase_task else slot_cfg.get("message", "Open http://127.0.0.1:8766 for your session.")
    )

    if args.dry_run:
        print(f"DRY_RUN title={title!r} message={message!r} email={args.email or notif_cfg.get('gmailSmtpEnabled', False)}")
        return 0

    ok_desktop, info_desktop = send_windows_notification(title, message)
    print(f"Desktop: ok={ok_desktop} detail={info_desktop}")

    should_email = args.email or bool(notif_cfg.get("gmailSmtpEnabled", False))
    ok_email = True
    if should_email:
        email_body = f"{message}\n\nOpen App: http://127.0.0.1:8766 (or start.bat)"
        ok_email, info_email = send_gmail_smtp(title, email_body, None, recipient)
        print(f"GmailSMTP: ok={ok_email} detail={info_email}")

    return 0 if (ok_desktop and (ok_email if not args.email else True)) else 1


if __name__ == "__main__":
    sys.exit(main())
