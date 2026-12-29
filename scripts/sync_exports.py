#!/usr/bin/env python3
"""Generate synced Excel Progress Tracker (.xlsx) and Word Cheat Sheet (.docx).

Outputs:
  output/Claude_Certs_Progress_Tracker.xlsx
  output/Claude_Certs_Cheat_Sheet.docx
"""

from __future__ import annotations

import json
import sys
from collections import defaultdict
from datetime import datetime
from pathlib import Path
from typing import Any

from openpyxl import Workbook
from openpyxl.chart import BarChart, Reference
from openpyxl.styles import Alignment, Border, Font, PatternFill, Side
from openpyxl.utils import get_column_letter

from docx import Document
from docx.enum.table import WD_TABLE_ALIGNMENT
from docx.enum.text import WD_ALIGN_PARAGRAPH
from docx.oxml import OxmlElement, parse_xml
from docx.oxml.ns import nsdecls, qn
from docx.shared import Inches, Pt, RGBColor

ROOT = Path(__file__).resolve().parent.parent
DATA_DIR = ROOT / "data"
OUTPUT_DIR = ROOT / "output"
CERTS_PATH = DATA_DIR / "certs.json"
CONFIG_PATH = DATA_DIR / "config.json"
PROGRESS_PATH = DATA_DIR / "progress.json"
PLAN_PATH = DATA_DIR / "study_plan.json"
QUESTIONS_DIR = DATA_DIR / "questions"

XLSX_PATH = OUTPUT_DIR / "Claude_Certs_Progress_Tracker.xlsx"
DOCX_PATH = OUTPUT_DIR / "Claude_Certs_Cheat_Sheet.docx"

LETTERS = ["A", "B", "C", "D", "E", "F"]

# Theme palette (Slate + Anthropic Terracotta)
HEX_DARK = "1E293B"
HEX_HEADER = "0F172A"
HEX_ACCENT = "D97757"
HEX_SUB = "334155"
HEX_ZEBRA = "F8FAFC"
HEX_BORDER = "CBD5E1"
HEX_GREEN_BG = "DCFCE7"
HEX_GREEN_FG = "166534"
HEX_AMBER_BG = "FEF3C7"
HEX_AMBER_FG = "92400E"
HEX_RED_BG = "FEE2E2"
HEX_RED_FG = "991B1B"


def read_json(path: Path, default: Any = None) -> Any:
    if not path.exists():
        return default
    return json.loads(path.read_text(encoding="utf-8"))


def load_all_questions(certs_meta: dict[str, Any]) -> list[dict[str, Any]]:
    all_qs: list[dict[str, Any]] = []
    for c in certs_meta.get("certs", []):
        cdir = QUESTIONS_DIR / c["id"]
        if not cdir.is_dir():
            continue
        for p in sorted(cdir.glob("*.json")):
            data = read_json(p, {})
            if isinstance(data, dict) and isinstance(data.get("questions"), list):
                for q in data["questions"]:
                    q_copy = dict(q)
                    q_copy.setdefault("setFile", p.stem)
                    q_copy.setdefault("setTitle", data.get("title", p.stem))
                    all_qs.append(q_copy)
    return all_qs


def _thin_border() -> Border:
    side = Side(style="thin", color=HEX_BORDER)
    return Border(left=side, right=side, top=side, bottom=side)


def _style_header_row(ws: Any, row_idx: int, col_count: int, fill_hex: str = HEX_HEADER) -> None:
    fill = PatternFill("solid", fgColor=fill_hex)
    font = Font(name="Calibri", size=10, bold=True, color="FFFFFF")
    border = _thin_border()
    for col in range(1, col_count + 1):
        cell = ws.cell(row=row_idx, column=col)
        cell.fill = fill
        cell.font = font
        cell.border = border
        cell.alignment = Alignment(horizontal="left", vertical="center", wrap_text=True)
    ws.row_dimensions[row_idx].height = 24


def _autofit_columns(ws: Any, min_w: int = 10, max_w: int = 52) -> None:
    for col_cells in ws.columns:
        col_idx = col_cells[0].column
        max_len = 0
        for cell in col_cells:
            val = cell.value
            if val is None:
                continue
            s = str(val)
            longest_line = max((len(line) for line in s.splitlines()), default=0)
            if longest_line > max_len:
                max_len = longest_line
        ws.column_dimensions[get_column_letter(col_idx)].width = max(min_w, min(max_w, max_len + 3))


def build_xlsx(
    certs_meta: dict[str, Any],
    config: dict[str, Any],
    progress: dict[str, Any],
    all_qs: list[dict[str, Any]],
    study_plan: dict[str, Any] | None = None,
) -> dict[str, Any]:
    wb = Workbook()
    now_str = datetime.now().strftime("%Y-%m-%d %H:%M IST")
    certs_list = certs_meta.get("certs", [])
    qmap = {q["id"]: q for q in all_qs}
    exam_dates = config.get("examDates", {})

    qs_by_cert: dict[str, list[dict[str, Any]]] = defaultdict(list)
    for q in all_qs:
        qs_by_cert[q["cert"]].append(q)

    # ── TAB 1: Master Dashboard ───────────────────────────────────────
    ws1 = wb.active
    ws1.title = "Master Dashboard"
    ws1.views.sheetView[0].showGridLines = True

    ws1.merge_cells("A1:K1")
    tcell = ws1["A1"]
    tcell.value = "Claude Certifications Exam Prep Lab — Master Progress Tracker"
    tcell.font = Font(name="Calibri", size=16, bold=True, color="FFFFFF")
    tcell.fill = PatternFill("solid", fgColor=HEX_HEADER)
    tcell.alignment = Alignment(horizontal="left", vertical="center", indent=1)
    ws1.row_dimensions[1].height = 34

    ws1.merge_cells("A2:K2")
    scell = ws1["A2"]
    scell.value = f"Last Synced: {now_str}  |  All 5 Late-2026 Blueprints  |  Passing Scaled Score: 720 / 1,000  |  Retakes: 14d / 30d / 90d (max 4/yr)"
    scell.font = Font(name="Calibri", size=10, italic=True, color="E2E8F0")
    scell.fill = PatternFill("solid", fgColor=HEX_SUB)
    scell.alignment = Alignment(horizontal="left", vertical="center", indent=1)
    ws1.row_dimensions[2].height = 20

    # Summary KPI row
    total_bank = len(all_qs)
    total_attempts = sum(len(progress.get("certs", {}).get(c["id"], {}).get("attempts", [])) for c in certs_list)
    total_wrong = sum(len(progress.get("certs", {}).get(c["id"], {}).get("wrongIds", [])) for c in certs_list)
    total_unsure = sum(len(progress.get("certs", {}).get(c["id"], {}).get("unsureIds", [])) for c in certs_list)
    total_flagged = sum(len(progress.get("certs", {}).get(c["id"], {}).get("flaggedIds", [])) for c in certs_list)
    passed_certs = sum(
        1 for c in certs_list
        if progress.get("certs", {}).get(c["id"], {}).get("bestScaledScore", 0) >= c.get("passingScore", 720)
    )

    kpis = [
        ("Total Bank Qs", total_bank),
        ("Total Attempts", total_attempts),
        ("Certs ≥ 720", f"{passed_certs} / {len(certs_list)}"),
        ("Wrong Pool", total_wrong),
        ("Unsure Pool", total_unsure),
        ("Flagged Pool", total_flagged),
    ]
    for idx, (label, val) in enumerate(kpis):
        col = idx * 2 + 1 if idx < 5 else 11
        if idx < 5:
            ws1.merge_cells(start_row=4, start_column=col, end_row=4, end_column=col + 1)
            ws1.merge_cells(start_row=5, start_column=col, end_row=5, end_column=col + 1)
        lcell = ws1.cell(row=4, column=col, value=label)
        lcell.font = Font(name="Calibri", size=9, bold=True, color="475569")
        lcell.fill = PatternFill("solid", fgColor="F1F5F9")
        lcell.alignment = Alignment(horizontal="center", vertical="center")
        vcell = ws1.cell(row=5, column=col, value=val)
        vcell.font = Font(name="Calibri", size=14, bold=True, color=HEX_HEADER)
        vcell.fill = PatternFill("solid", fgColor="FFFFFF")
        vcell.alignment = Alignment(horizontal="center", vertical="center")
        vcell.border = _thin_border()
    ws1.row_dimensions[4].height = 18
    ws1.row_dimensions[5].height = 26

    headers1 = [
        "Week", "Code", "Certification", "Blueprint", "Exam Date",
        "Bank Qs", "Attempts", "Best Scaled", "Pass Target", "Status", "Fee (USD)"
    ]
    for col, h in enumerate(headers1, start=1):
        ws1.cell(row=7, column=col, value=h)
    _style_header_row(ws1, 7, len(headers1), fill_hex=HEX_HEADER)

    border = _thin_border()
    for i, c in enumerate(certs_list):
        r = 8 + i
        cid = c["id"]
        cstate = progress.get("certs", {}).get(cid, {})
        best = int(cstate.get("bestScaledScore", 0) or 0)
        attempts_n = len(cstate.get("attempts", []))
        target = int(c.get("passingScore", 720))
        if best >= target:
            status_txt, bg, fg = "PASS READY", HEX_GREEN_BG, HEX_GREEN_FG
        elif best >= 620:
            status_txt, bg, fg = "IN PROGRESS", HEX_AMBER_BG, HEX_AMBER_FG
        elif attempts_n > 0:
            status_txt, bg, fg = "NEEDS DRILL", HEX_RED_BG, HEX_RED_FG
        else:
            status_txt, bg, fg = "NOT STARTED", "F1F5F9", "475569"

        row_vals = [
            f"Week {c['week']}",
            cid,
            c["name"],
            c.get("blueprintVersion", ""),
            exam_dates.get(cid, c.get("examDate", "")),
            len(qs_by_cert.get(cid, [])),
            attempts_n,
            best,
            target,
            status_txt,
            c.get("feeUsd", 0),
        ]
        for col, v in enumerate(row_vals, start=1):
            cell = ws1.cell(row=r, column=col, value=v)
            cell.border = border
            cell.font = Font(name="Calibri", size=10, bold=(col == 2))
            cell.alignment = Alignment(horizontal="center" if col in (1, 2, 5, 6, 7, 8, 9, 10, 11) else "left", vertical="center")
            if i % 2 == 1:
                cell.fill = PatternFill("solid", fgColor=HEX_ZEBRA)
            if col == 10:
                cell.fill = PatternFill("solid", fgColor=bg)
                cell.font = Font(name="Calibri", size=9, bold=True, color=fg)
            if col == 11:
                cell.number_format = "$#,##0"
        ws1.row_dimensions[r].height = 22

    # Charts (2 charts)
    chart1 = BarChart()
    chart1.type = "col"
    chart1.style = 10
    chart1.title = "Best Scaled Score vs. 720 Passing Target"
    chart1.y_axis.title = "Scaled Score (100-1000)"
    chart1.y_axis.scaling.min = 0
    chart1.y_axis.scaling.max = 1000
    data_ref1 = Reference(ws1, min_col=8, max_col=9, min_row=7, max_row=7 + len(certs_list))
    cats_ref1 = Reference(ws1, min_col=2, min_row=8, max_row=7 + len(certs_list))
    chart1.add_data(data_ref1, titles_from_data=True)
    chart1.set_categories(cats_ref1)
    chart1.series[0].graphicalProperties.solidFill = HEX_ACCENT
    chart1.series[1].graphicalProperties.solidFill = "64748B"
    chart1.width = 16
    chart1.height = 9
    ws1.add_chart(chart1, "A15")

    chart2 = BarChart()
    chart2.type = "col"
    chart2.style = 11
    chart2.title = "Question Bank Volume per Certification"
    chart2.y_axis.title = "Questions"
    data_ref2 = Reference(ws1, min_col=6, max_col=6, min_row=7, max_row=7 + len(certs_list))
    chart2.add_data(data_ref2, titles_from_data=True)
    chart2.set_categories(cats_ref1)
    chart2.series[0].graphicalProperties.solidFill = "0EA5E9"
    chart2.legend = None
    chart2.width = 13
    chart2.height = 9
    ws1.add_chart(chart2, "G15")
    charts_count = 2

    # ── TAB 2: Per-Cert Schedule & Scores ─────────────────────────────
    ws2 = wb.create_sheet("Schedule & Score Log")
    headers2 = [
        "Order", "Cert", "Study Start", "Exam Date", "Time Slot (IST)", "Booking", "Attempt Date",
        "Set / Mode", "Correct", "Total", "Raw %", "Scaled Score", "Pass/Fail", "Unsure", "Flagged"
    ]
    for col, h in enumerate(headers2, start=1):
        ws2.cell(row=1, column=col, value=h)
    _style_header_row(ws2, 1, len(headers2))

    row2 = 2
    booking_map = config.get("examBookingStatus", {})
    slot_map = config.get("examTimeSlots", {})
    for c in certs_list:
        cid = c["id"]
        cstate = progress.get("certs", {}).get(cid, {})
        attempts = cstate.get("attempts", [])
        bstatus = booking_map.get(cid, "unbooked").upper()
        tslot = f"Check-in {slot_map.get(cid, {}).get('checkIn', c.get('examCheckIn', '15:15 IST'))} | {slot_map.get(cid, {}).get('window', c.get('examTimeSlot', '15:45 - 18:00 IST'))}"
        if not attempts:
            vals = [
                c.get("order", c["week"]), cid, c.get("studyStart", ""), exam_dates.get(cid, c.get("examDate", "")),
                tslot, bstatus, "—", "Scheduled (Not yet attempted)", 0, 0, 0.0, 0, "PENDING", 0, 0
            ]
            for col, v in enumerate(vals, start=1):
                cell = ws2.cell(row=row2, column=col, value=v)
                cell.border = border
                cell.font = Font(name="Calibri", size=10, color="475569")
                if col == 6 and v == "BOOKED":
                    cell.fill = PatternFill("solid", fgColor=HEX_GREEN_BG)
                    cell.font = Font(name="Calibri", size=9, bold=True, color=HEX_GREEN_FG)
            row2 += 1
        else:
            for att in attempts:
                scaled = int(att.get("scaledScore", 0))
                raw_pct = float(att.get("rawPct", 0)) / 100.0
                vals = [
                    c.get("order", c["week"]), cid, c.get("studyStart", ""), exam_dates.get(cid, c.get("examDate", "")),
                    tslot, bstatus,
                    att.get("completedAt", "")[:16].replace("T", " "),
                    att.get("setTitle", att.get("setId", "")),
                    att.get("correctCount", 0),
                    att.get("totalCount", 0),
                    raw_pct,
                    scaled,
                    "PASS" if scaled >= c.get("passingScore", 720) else "FAIL",
                    att.get("unsureCount", 0),
                    att.get("flaggedCount", 0),
                ]
                for col, v in enumerate(vals, start=1):
                    cell = ws2.cell(row=row2, column=col, value=v)
                    cell.border = border
                    cell.font = Font(name="Calibri", size=10)
                    if col == 11:
                        cell.number_format = "0.0%"
                    if col == 13:
                        cell.fill = PatternFill("solid", fgColor=HEX_GREEN_BG if v == "PASS" else HEX_RED_BG)
                        cell.font = Font(name="Calibri", size=9, bold=True, color=HEX_GREEN_FG if v == "PASS" else HEX_RED_FG)
                row2 += 1

    # Add daily cadence reference block below
    row2 += 1
    ws2.cell(row=row2, column=1, value="Daily Study Cadence (Editable in App Settings)").font = Font(name="Calibri", size=11, bold=True, color=HEX_HEADER)
    row2 += 1
    for col, h in enumerate(["Slot", "Time (IST)", "Difficulty / Focus", "Reminder Guidance"], start=1):
        ws2.cell(row=row2, column=col, value=h)
    _style_header_row(ws2, row2, 4, fill_hex=HEX_SUB)
    row2 += 1
    slots_cfg = config.get("notifications", {}).get("slots", {})
    for skey in ("morning", "afternoon", "evening", "night"):
        sc = slots_cfg.get(skey, {})
        for col, v in enumerate([skey.title(), sc.get("time", ""), sc.get("label", ""), sc.get("message", "")], start=1):
            cell = ws2.cell(row=row2, column=col, value=v)
            cell.border = border
            cell.font = Font(name="Calibri", size=10)
        row2 += 1

    # ── TAB 3: Domain Accuracy ────────────────────────────────────────
    ws3 = wb.create_sheet("Domain Accuracy")
    headers3 = ["Cert", "Domain ID", "Domain Name", "Official Weight %", "Bank Qs", "Answered", "Correct", "Accuracy %", "Status"]
    for col, h in enumerate(headers3, start=1):
        ws3.cell(row=1, column=col, value=h)
    _style_header_row(ws3, 1, len(headers3))

    row3 = 2
    for c in certs_list:
        cid = c["id"]
        cstate = progress.get("certs", {}).get(cid, {})
        qstats = cstate.get("questionStats", {})
        c_qs = qs_by_cert.get(cid, [])
        for d in c["domains"]:
            dname = d["name"]
            d_qs = [q for q in c_qs if q["domain"] == dname]
            answered = 0
            correct = 0
            for q in d_qs:
                st = qstats.get(q["id"])
                if st:
                    answered += int(st.get("attempts", 0))
                    correct += int(st.get("correct", 0))
            acc = (correct / answered) if answered else 0.0
            if answered == 0:
                status, bg, fg = "NOT STARTED", "F1F5F9", "475569"
            elif acc >= 0.80:
                status, bg, fg = "STRONG", HEX_GREEN_BG, HEX_GREEN_FG
            elif acc >= 0.72:
                status, bg, fg = "READY", HEX_AMBER_BG, HEX_AMBER_FG
            else:
                status, bg, fg = "NEEDS WORK", HEX_RED_BG, HEX_RED_FG
            vals = [cid, d["id"], dname, d["weight"] / 100.0, len(d_qs), answered, correct, acc, status]
            for col, v in enumerate(vals, start=1):
                cell = ws3.cell(row=row3, column=col, value=v)
                cell.border = border
                cell.font = Font(name="Calibri", size=10)
                if col == 4 or col == 8:
                    cell.number_format = "0.0%"
                if col == 9:
                    cell.fill = PatternFill("solid", fgColor=bg)
                    cell.font = Font(name="Calibri", size=9, bold=True, color=fg)
            row3 += 1

    # ── TAB 4: Weak Topics ────────────────────────────────────────────
    ws4 = wb.create_sheet("Weak Topics")
    headers4 = ["Cert", "Topic", "Bank Qs", "Answered", "Correct", "Accuracy %", "Priority"]
    for col, h in enumerate(headers4, start=1):
        ws4.cell(row=1, column=col, value=h)
    _style_header_row(ws4, 1, len(headers4))

    topic_rows = []
    for c in certs_list:
        cid = c["id"]
        qstats = progress.get("certs", {}).get(cid, {}).get("questionStats", {})
        t_bank: dict[str, int] = defaultdict(int)
        t_ans: dict[str, int] = defaultdict(int)
        t_cor: dict[str, int] = defaultdict(int)
        for q in qs_by_cert.get(cid, []):
            st = qstats.get(q["id"])
            for t in q.get("topics", []):
                t_bank[t] += 1
                if st:
                    t_ans[t] += int(st.get("attempts", 0))
                    t_cor[t] += int(st.get("correct", 0))
        for t, bcnt in t_bank.items():
            ans = t_ans[t]
            cor = t_cor[t]
            acc = (cor / ans) if ans else -1.0
            prio = "HIGH" if (ans > 0 and acc < 0.65) else ("MEDIUM" if (ans > 0 and acc < 0.80) else ("LOW" if ans > 0 else "UNSEEN"))
            topic_rows.append((0 if prio == "HIGH" else (1 if prio == "MEDIUM" else (2 if prio == "UNSEEN" else 3)), acc, cid, t, bcnt, ans, cor, max(acc, 0.0), prio))

    topic_rows.sort(key=lambda x: (x[0], x[1], -x[4]))
    row4 = 2
    for tr in topic_rows[:250]:
        _, _, cid, topic, bcnt, ans, cor, acc, prio = tr
        vals = [cid, topic, bcnt, ans, cor, acc if ans else 0.0, prio]
        for col, v in enumerate(vals, start=1):
            cell = ws4.cell(row=row4, column=col, value=v)
            cell.border = border
            cell.font = Font(name="Calibri", size=10)
            if col == 6:
                cell.number_format = "0.0%"
            if col == 7:
                if prio == "HIGH":
                    cell.fill = PatternFill("solid", fgColor=HEX_RED_BG)
                    cell.font = Font(name="Calibri", size=9, bold=True, color=HEX_RED_FG)
                elif prio == "MEDIUM":
                    cell.fill = PatternFill("solid", fgColor=HEX_AMBER_BG)
                    cell.font = Font(name="Calibri", size=9, bold=True, color=HEX_AMBER_FG)
        row4 += 1

    # ── TAB 5: Question Log ───────────────────────────────────────────
    ws5 = wb.create_sheet("Question Log")
    headers5 = ["ID", "Cert", "Set", "Slot", "Difficulty", "Domain", "Type", "Correct", "Topics", "Attempts", "Wins", "Status"]
    for col, h in enumerate(headers5, start=1):
        ws5.cell(row=1, column=col, value=h)
    _style_header_row(ws5, 1, len(headers5))

    row5 = 2
    for q in all_qs:
        cid = q["cert"]
        cstate = progress.get("certs", {}).get(cid, {})
        st = cstate.get("questionStats", {}).get(q["id"], {})
        att = int(st.get("attempts", 0))
        cor = int(st.get("correct", 0))
        tags = []
        if q["id"] in cstate.get("wrongIds", []):
            tags.append("WRONG")
        if q["id"] in cstate.get("unsureIds", []):
            tags.append("UNSURE")
        if q["id"] in cstate.get("flaggedIds", []):
            tags.append("FLAGGED")
        if not tags:
            tags.append("MASTERED" if cor > 0 else "UNSEEN")
        corr_letters = "".join(LETTERS[i] for i in sorted(q.get("correctIndices", [])))
        vals = [
            q["id"], cid, q.get("setFile", ""), q.get("slot", ""), q.get("difficulty", ""),
            q.get("domain", ""), f"{q.get('type')} ({q.get('selectCount')})", corr_letters,
            ", ".join(q.get("topics", [])), att, cor, " / ".join(tags)
        ]
        for col, v in enumerate(vals, start=1):
            cell = ws5.cell(row=row5, column=col, value=v)
            cell.border = border
            cell.font = Font(name="Calibri", size=9)
        row5 += 1

    # ── TAB 6: Mistake & Guess Review ─────────────────────────────────
    ws6 = wb.create_sheet("Mistake & Guess Review")
    headers6 = ["Cert", "ID", "Reasons", "Domain", "Correct", "Concept (Plain English)", "Missing Check / Trap", "Key Clue Words"]
    for col, h in enumerate(headers6, start=1):
        ws6.cell(row=1, column=col, value=h)
    _style_header_row(ws6, 1, len(headers6), fill_hex=HEX_ACCENT)

    row6 = 2
    mistake_count = 0
    for c in certs_list:
        cid = c["id"]
        cstate = progress.get("certs", {}).get(cid, {})
        pool_ids = []
        seen = set()
        for key in ("wrongIds", "unsureIds", "flaggedIds"):
            for qid in cstate.get(key, []):
                if qid not in seen and qid in qmap:
                    seen.add(qid)
                    pool_ids.append(qid)
        for qid in pool_ids:
            q = qmap[qid]
            reasons = []
            if qid in cstate.get("wrongIds", []):
                reasons.append("Wrong")
            if qid in cstate.get("unsureIds", []):
                reasons.append("Unsure")
            if qid in cstate.get("flaggedIds", []):
                reasons.append("Flagged")
            corr_letters = "".join(LETTERS[i] for i in sorted(q.get("correctIndices", [])))
            vals = [
                cid, qid, ", ".join(reasons), q.get("domain", ""), corr_letters,
                q.get("concept", ""), q.get("missingCheck", ""), "; ".join(q.get("keyPoints", []))
            ]
            for col, v in enumerate(vals, start=1):
                cell = ws6.cell(row=row6, column=col, value=v)
                cell.border = border
                cell.font = Font(name="Calibri", size=9)
                cell.alignment = Alignment(vertical="top", wrap_text=True)
            ws6.row_dimensions[row6].height = 46
            row6 += 1
            mistake_count += 1

    if mistake_count == 0:
        ws6.merge_cells("A2:H2")
        c0 = ws6.cell(row=2, column=1, value="No missed, unsure, or flagged questions yet. Complete a practice set and tag guesses with U — they will appear here automatically after Sync.")
        c0.font = Font(name="Calibri", size=10, italic=True, color="475569")
        c0.alignment = Alignment(horizontal="center", vertical="center")
        ws6.row_dimensions[2].height = 28

    # ── TAB 7: Full Study Plan ────────────────────────────────────────
    ws7 = wb.create_sheet("Study Plan (58 Days)")
    headers7 = ["Day", "Week", "Date", "Cert", "Topic Focus", "Exam Day", "Learn (40%)", "Build (30%)", "Drill (20%)", "Lock (10%)", "Progress %"]
    for col, h in enumerate(headers7, start=1):
        ws7.cell(row=1, column=col, value=h)
    _style_header_row(ws7, 1, len(headers7), fill_hex=HEX_SUB)

    dp_map = progress.get("dailyPlanProgress", {})
    plan_days = (study_plan or {}).get("days", [])
    row7 = 2
    for d in plan_days:
        dp = dp_map.get(d["date"], {})
        l_done = bool(dp.get("learn"))
        b_done = bool(dp.get("build"))
        dr_done = bool(dp.get("drill"))
        lo_done = bool(dp.get("lock"))
        pct = sum((l_done, b_done, dr_done, lo_done)) / 4.0
        vals = [
            d.get("dayNumber"), f"W{d.get('week')}", d.get("date"), d.get("cert"),
            d.get("topicFocus"), "EXAM DAY" if d.get("isExamDay") else "",
            "DONE" if l_done else "TODO", "DONE" if b_done else "TODO",
            "DONE" if dr_done else "TODO", "DONE" if lo_done else "TODO", pct,
        ]
        for col, v in enumerate(vals, start=1):
            cell = ws7.cell(row=row7, column=col, value=v)
            cell.border = border
            cell.font = Font(name="Calibri", size=9, bold=(col in (3, 4) or (col == 6 and v == "EXAM DAY")))
            if col == 11:
                cell.number_format = "0%"
            if col in (7, 8, 9, 10) and v == "DONE":
                cell.fill = PatternFill("solid", fgColor=HEX_GREEN_BG)
                cell.font = Font(name="Calibri", size=9, bold=True, color=HEX_GREEN_FG)
            elif col == 6 and v == "EXAM DAY":
                cell.fill = PatternFill("solid", fgColor=HEX_AMBER_BG)
                cell.font = Font(name="Calibri", size=9, bold=True, color=HEX_AMBER_FG)
        row7 += 1

    for ws in (ws1, ws2, ws3, ws4, ws5, ws6, ws7):
        ws.freeze_panes = "A2" if ws is not ws1 else "A8"
        _autofit_columns(ws)
    ws6.column_dimensions["F"].width = 44
    ws6.column_dimensions["G"].width = 40
    ws6.column_dimensions["H"].width = 32
    ws7.column_dimensions["E"].width = 44

    OUTPUT_DIR.mkdir(parents=True, exist_ok=True)
    wb.save(XLSX_PATH)

    return {
        "path": str(XLSX_PATH),
        "sheets": wb.sheetnames,
        "sheetCount": len(wb.sheetnames),
        "chartCount": charts_count,
        "questionLogRows": len(all_qs),
        "mistakeRows": mistake_count,
        "domainRows": row3 - 2,
        "dailyPlanRows": len(plan_days),
    }


def _set_cell_bg(cell: Any, hex_color: str) -> None:
    shading = parse_xml(f'<w:shd {nsdecls("w")} w:fill="{hex_color}"/>')
    cell._tc.get_or_add_tcPr().append(shading)


def _set_cell_margins(cell: Any, top: int = 80, bottom: int = 80, left: int = 110, right: int = 110) -> None:
    tcPr = cell._tc.get_or_add_tcPr()
    tcMar = OxmlElement("w:tcMar")
    for m, val in (("top", top), ("bottom", bottom), ("left", left), ("right", right)):
        node = OxmlElement(f"w:{m}")
        node.set(qn("w:w"), str(val))
        node.set(qn("w:type"), "dxa")
        tcMar.append(node)
    tcPr.append(tcMar)


def _styled_table(doc: Document, headers: list[str], rows: list[list[str]], header_hex: str = HEX_HEADER, font_size: float = 8.5) -> Any:
    tbl = doc.add_table(rows=1 + len(rows), cols=len(headers))
    tbl.alignment = WD_TABLE_ALIGNMENT.CENTER
    tbl.style = "Table Grid"
    for ci, h in enumerate(headers):
        cell = tbl.rows[0].cells[ci]
        _set_cell_bg(cell, header_hex)
        _set_cell_margins(cell, 70, 70, 90, 90)
        p = cell.paragraphs[0]
        r = p.add_run(h)
        r.bold = True
        r.font.name = "Calibri"
        r.font.size = Pt(font_size)
        r.font.color.rgb = RGBColor(0xFF, 0xFF, 0xFF)
    for ri, rdata in enumerate(rows):
        row_obj = tbl.rows[ri + 1]
        bg = HEX_ZEBRA if ri % 2 == 1 else "FFFFFF"
        for ci, val in enumerate(rdata):
            cell = row_obj.cells[ci]
            if bg != "FFFFFF":
                _set_cell_bg(cell, bg)
            _set_cell_margins(cell, 55, 55, 85, 85)
            p = cell.paragraphs[0]
            r = p.add_run(str(val))
            r.font.name = "Calibri"
            r.font.size = Pt(font_size)
            r.font.color.rgb = RGBColor(0x1E, 0x29, 0x3B)
    return tbl


def build_docx(
    certs_meta: dict[str, Any],
    config: dict[str, Any],
    progress: dict[str, Any],
    all_qs: list[dict[str, Any]],
    study_plan: dict[str, Any] | None = None,
) -> dict[str, Any]:
    doc = Document()
    for sec in doc.sections:
        sec.top_margin = Inches(0.55)
        sec.bottom_margin = Inches(0.55)
        sec.left_margin = Inches(0.55)
        sec.right_margin = Inches(0.55)

    certs_list = certs_meta.get("certs", [])
    qmap = {q["id"]: q for q in all_qs}
    exam_dates = config.get("examDates", {})
    now_str = datetime.now().strftime("%Y-%m-%d %H:%M IST")

    # Title Banner
    p_title = doc.add_paragraph()
    p_title.alignment = WD_ALIGN_PARAGRAPH.LEFT
    r_title = p_title.add_run("Claude Certifications — Live Cheat Sheet & Rapid Review")
    r_title.bold = True
    r_title.font.name = "Calibri"
    r_title.font.size = Pt(20)
    r_title.font.color.rgb = RGBColor(0x0F, 0x17, 0x2A)

    p_sub = doc.add_paragraph()
    dp_map = progress.get("dailyPlanProgress", {})
    plan_days = (study_plan or {}).get("days", [])
    total_ph = len(plan_days) * 4
    done_ph = sum(
        sum(1 for k in ("learn", "build", "drill", "lock") if dp_map.get(d["date"], {}).get(k))
        for d in plan_days
    )
    plan_pct = round((done_ph / total_ph) * 100, 1) if total_ph else 0.0
    r_sub = p_sub.add_run(
        f"CCAO-F  |  CCDV-F  |  CCAR-P  |  CCDV-P   •   Synced: {now_str}   •   Plan: {done_ph}/{total_ph} phases ({plan_pct}%)\n"
        f"Passing Score: 720 / 1,000   •   Exam Timer: 120 min active / 135 min seat (NDA + tutorial + survey)   •   Valid: 12 months"
    )
    r_sub.font.name = "Calibri"
    r_sub.font.size = Pt(9.5)
    r_sub.font.color.rgb = RGBColor(0x47, 0x55, 0x69)

    # 1. Live Readiness Snapshot
    h1 = doc.add_heading("1. Live Readiness Snapshot (All 4 Tracks)", level=1)
    h1.runs[0].font.color.rgb = RGBColor(0xD9, 0x77, 0x57)

    snap_rows = []
    for c in certs_list:
        cid = c["id"]
        st = progress.get("certs", {}).get(cid, {})
        best = int(st.get("bestScaledScore", 0) or 0)
        attempts = len(st.get("attempts", []))
        wrong = len(st.get("wrongIds", []))
        unsure = len(st.get("unsureIds", []))
        flag = len(st.get("flaggedIds", []))
        status = "PASS READY" if best >= 720 else ("IN PROGRESS" if attempts > 0 else "NOT STARTED")
        snap_rows.append([
            f"W{c['week']} · {cid}",
            c["shortName"],
            exam_dates.get(cid, c.get("examDate", "")),
            f"{c['officialQuestionCount']} Qs ({c['scoredCount']} scored)",
            str(attempts),
            f"{best} / 1000" if attempts else "—",
            f"W:{wrong} U:{unsure} F:{flag}",
            status,
        ])
    _styled_table(
        doc,
        ["Track", "Name", "Exam Date", "Official Format", "Attempts", "Best Scaled", "Review Pool", "Status"],
        snap_rows,
        font_size=8.2,
    )

    note = doc.add_paragraph()
    note.paragraph_format.space_before = Pt(6)
    rn = note.add_run("Exam Day Policy Reminder: ")
    rn.bold = True
    rn.font.size = Pt(8.5)
    rn2 = note.add_run(f"{certs_meta.get('retakePolicy', '')}. Seat Time: {certs_meta.get('seatTimeNote', '120 min active / 135 min total seat time.')}")
    rn2.font.size = Pt(8.5)
    rn2.font.color.rgb = RGBColor(0x33, 0x41, 0x55)

    # 2. 1-Page Last-Night Rapid Review (dedicated page)
    doc.add_page_break()
    h2 = doc.add_heading("2. One-Page Last-Night Rapid Review — Clue-Word Triggers", level=1)
    h2.runs[0].font.color.rgb = RGBColor(0x0F, 0x17, 0x2A)

    trigger_rows = [
        ["CCAO-F\n(Associate)", "Verify facts / hallucination / high-stakes deliverable", "Run source-grounded verification, ask Claude to quote exact passages & flag uncertainty, apply human sign-off."],
        ["CCAO-F\n(Associate)", "Confidential / PII / regulated client data", "Anonymize or redact PII first, verify enterprise zero-training workspace policy, follow data governance."],
        ["CCAO-F\n(Associate)", "Repeated team context / SOPs / brand voice", "Use Claude Projects with curated knowledge base + custom instructions rather than pasting ad-hoc."],
        ["CCDV-F\n(Developer-F)", "Large static prefix / repeated system prompt", "Add cache_control Prompt Caching breakpoints (up to 90% input savings, lower TTFT); keep dynamic text last."],
        ["CCDV-F\n(Developer-F)", "Non-urgent bulk processing (24h SLA)", "Use Message Batches (Batch API) for discounted asynchronous throughput rather than concurrent live loops."],
        ["CCDV-F\n(Developer-F)", "Complex multi-step reasoning depth", "Use Adaptive Thinking with effort ('low'/'medium'/'high'/'max'); legacy models use Extended Thinking budget_tokens."],
        ["CCDV-F\n(Developer-F)", "Deterministic safety check before tool executes", "Implement Agent SDK PreToolUse hooks in code — never rely solely on system prompt instructions."],
        ["CCAR-P\n(Architect-P)", "Enterprise compliance / AWS/GCP/Azure commit", "Amazon Bedrock (IAM + Guardrails), Vertex AI (IAM + Model Armor), or Microsoft Foundry (Entra ID + Content Safety)."],
        ["CCAR-P\n(Architect-P)", "Poor RAG answers / ungrounded claims", "Measure retrieval recall vs generation faithfulness separately; enable Citations & chunk/metadata tuning."],
        ["CCAR-P\n(Architect-P)", "Executive handoff / SLA / architectural trade-offs", "Publish ADRs documenting latency/cost/risk trade-offs, rollback criteria, HITL gates, and operational ownership."],
        ["CCDV-P\n(Developer-P)", "Silent quality drift / agent regressions", "Instrument OpenTelemetry traces, run continuous online LLM-as-a-judge evals + golden datasets in CI."],
        ["CCDV-P\n(Developer-P)", "Multi-agent crash / duplicate side effects", "Use durable execution checkpointing, idempotency keys on mutating tools, and bounded circuit breakers."],
        ["CCDV-P\n(Developer-P)", "Token cost spike / p95 latency regression", "Route simple steps to Haiku 5.5, default Sonnet 5.6, reserve Opus 5.6/Fable 5.2; trim tool payloads & cache prefixes."],
        ["CCDV-P\n(Developer-P)", "Fleet of coding agents shipping PRs", "Isolate git worktrees/sandboxes, enforce least-privilege tool allowlists, require CI + human review gates."],
    ]
    _styled_table(
        doc,
        ["Exam", "If the Scenario Says...", "Best Answer Trigger / Pattern"],
        trigger_rows,
        header_hex=HEX_ACCENT,
        font_size=7.6,
    )

    p_tip = doc.add_paragraph()
    p_tip.paragraph_format.space_before = Pt(6)
    rt1 = p_tip.add_run("Golden Exam Elimination Rule: ")
    rt1.bold = True
    rt1.font.size = Pt(8.5)
    rt2 = p_tip.add_run(
        "Prefer deterministic enforcement (schemas, PreToolUse hooks, IAM, guardrails, citations, human approval gates) "
        "over vague prompt wording ('tell Claude to never make mistakes'). Never default every task to Opus — match model tier to latency, accuracy, and cost."
    )
    rt2.font.size = Pt(8.5)

    # 3. Late-2026 Models, Reasoning & Multi-Cloud Reference
    doc.add_page_break()
    h3 = doc.add_heading("3. Late-2026 Model, API, Cloud & Security Reference", level=1)
    h3.runs[0].font.color.rgb = RGBColor(0x0F, 0x17, 0x2A)

    doc.add_heading("3.1 Claude Model Family (Tier + Late-2026 API IDs)", level=2)
    model_rows = [
        [m["family"], m["apiId"], f"{m['inputPerMTok']} / {m['outputPerMTok']}", m["latency"], m["bestFor"]]
        for m in certs_meta.get("models2026", [])
    ]
    _styled_table(doc, ["Family", "API ID", "In / Out (MTok)", "Latency", "Primary Exam / Production Use Case"], model_rows, font_size=8.2)

    doc.add_heading("3.2 Multi-Cloud Deployment Matrix", level=2)
    cloud_rows = [
        [c["platform"], c["auth"], c["strengths"], c["guardrails"]]
        for c in certs_meta.get("cloudDeploymentComparison", [])
    ]
    _styled_table(doc, ["Platform", "Auth Model", "Key Strengths", "Guardrails / Safety Layer"], cloud_rows, font_size=8.0)

    doc.add_heading("3.3 Core Platform Features & Security Controls", level=2)
    feat_rows = [
        ["Prompt Caching", "cache_control breakpoints on static system/docs/tool prefix", "Up to ~90% input cost reduction & faster TTFT; place dynamic text after cached prefix"],
        ["Batch API", "Async message batches processed within 24 hours", "Lower cost for offline evals, backfills, classification & document extraction"],
        ["Adaptive vs Extended Thinking", "Adaptive: effort = low/medium/high/max | Legacy: budget_tokens", "Match reasoning depth to task difficulty; avoid paying max effort on trivial routing"],
        ["Structured Outputs", "Strict JSON schema / output format validation", "Eliminates fragile regex parsing; combine with bounded validation-retry loop"],
        ["Citations", "Grounded source document pointers/quotes", "Auditability & hallucination checks for legal, policy, financial, and RAG outputs"],
        ["MCP (Model Context Protocol)", "Standardized tools, resources, prompts (local/remote)", "Replaces brittle point-to-point glue; return structured isError messages"],
        ["Code Execution + Tool Use", "Run sandboxed code to filter/transform large tool results", "Prevents context-window bloat from huge raw API payloads"],
        ["Computer Use", "GUI interaction (mouse, click, keyboard, screenshot)", "Legacy apps without APIs; sandbox tightly & require HITL for irreversible actions"],
        ["Claude Code", "CLAUDE.md hierarchy, skills, slash commands, headless CI", "Team coding conventions, automated PR review, scoped tool permissions"],
        ["Agent SDK", "Python/TS loop, specialized subagents, MCP, Hooks", "PreToolUse / PostToolUse deterministic code hooks enforce hard security policies"],
    ]
    _styled_table(doc, ["Capability", "Mechanism", "Key Exam / Production Takeaway"], feat_rows, font_size=8.0)

    # 4. Official Blueprint Weights & Source URLs
    doc.add_heading("4. Official Domain Blueprints & Partner Academy Sources", level=1)
    bp_rows = []
    for c in certs_list:
        dom_str = " | ".join(f"{d['id']} {d['name']} ({d['weight']}%)" for d in c["domains"])
        bp_rows.append([c["id"], c["blueprintVersion"], dom_str, c["sourceUrl"]])
    _styled_table(doc, ["Cert", "Version", "Official Domains & Weights", "Skilljar Source URL"], bp_rows, font_size=7.4)

    # 5. Dynamic Missed / Unsure / Flagged Deep-Dive Log
    doc.add_page_break()
    h5 = doc.add_heading("5. Dynamic Missed, Unsure & Flagged Deep-Dive Log", level=1)
    h5.runs[0].font.color.rgb = RGBColor(0xD9, 0x77, 0x57)

    mistake_rows = []
    for c in certs_list:
        cid = c["id"]
        cstate = progress.get("certs", {}).get(cid, {})
        seen = set()
        for key in ("wrongIds", "unsureIds", "flaggedIds"):
            for qid in cstate.get(key, []):
                if qid in seen or qid not in qmap:
                    continue
                seen.add(qid)
                q = qmap[qid]
                reasons = []
                if qid in cstate.get("wrongIds", []):
                    reasons.append("Wrong")
                if qid in cstate.get("unsureIds", []):
                    reasons.append("Unsure")
                if qid in cstate.get("flaggedIds", []):
                    reasons.append("Flagged")
                corr = "".join(LETTERS[i] for i in sorted(q.get("correctIndices", [])))
                mistake_rows.append([
                    f"{cid}\n{qid}\n[{', '.join(reasons)}]",
                    q.get("domain", ""),
                    f"Ans: {corr}\n" + q.get("concept", ""),
                    f"Trap: {q.get('missingCheck', '')}\nClues: {'; '.join(q.get('keyPoints', []))}",
                ])

    if mistake_rows:
        _styled_table(
            doc,
            ["ID / Tags", "Domain", "Plain-English Concept", "What Candidates Miss & Clue Words"],
            mistake_rows,
            header_hex=HEX_ACCENT,
            font_size=7.6,
        )
    else:
        p_empty = doc.add_paragraph()
        re_run = p_empty.add_run(
            "No missed, unsure, or flagged items logged yet. As you complete practice sets in the app "
            "(marking lucky guesses with U and tricky items with F), click 'Sync Back to Excel & Word Anytime' "
            "to populate this deep-dive review sheet automatically."
        )
        re_run.italic = True
        re_run.font.size = Pt(9.5)
        re_run.font.color.rgb = RGBColor(0x47, 0x55, 0x69)

    OUTPUT_DIR.mkdir(parents=True, exist_ok=True)
    doc.save(DOCX_PATH)

    return {
        "path": str(DOCX_PATH),
        "tableCount": len(doc.tables),
        "mistakeEntries": len(mistake_rows),
    }


def generate_all() -> dict[str, Any]:
    certs_meta = read_json(CERTS_PATH, {"certs": []})
    config = read_json(CONFIG_PATH, {})
    progress = read_json(PROGRESS_PATH, {"certs": {}})
    study_plan = read_json(PLAN_PATH, {"days": []})
    all_qs = load_all_questions(certs_meta)

    xlsx_info = build_xlsx(certs_meta, config, progress, all_qs, study_plan)
    docx_info = build_docx(certs_meta, config, progress, all_qs, study_plan)

    return {
        "syncedAt": datetime.now().isoformat(timespec="seconds"),
        "totalQuestions": len(all_qs),
        "xlsx": xlsx_info,
        "docx": docx_info,
    }


if __name__ == "__main__":
    summary = generate_all()
    print(json.dumps(summary, indent=2))
    sys.exit(0)
