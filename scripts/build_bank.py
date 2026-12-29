#!/usr/bin/env python3
"""Strict question bank validator and index builder for all 5 Claude Certifications.

Checks:
- Schema integrity (every required field present and well-typed)
- Exact domain names matching data/certs.json
- Exact option count & optionRationales length alignment
- Correct/Incorrect rationale prefixes
- Bounds & uniqueness of correctIndices, matching selectCount & type
- Option-length balance check (correct vs incorrect average lengths)
- Answer letter distribution balance check
- Exact AND near-duplicate prompt detection (token Jaccard similarity) within each cert
- Full-mock domain weighting check against official cert mockCount blueprint
- Builds data/questions/index.json summarizing every cert and set
"""

from __future__ import annotations

import argparse
import json
import re
import sys
from collections import Counter, defaultdict
from pathlib import Path
from typing import Any

ROOT = Path(__file__).resolve().parent.parent
DATA_DIR = ROOT / "data"
CERTS_PATH = DATA_DIR / "certs.json"
QUESTIONS_DIR = DATA_DIR / "questions"
INDEX_PATH = QUESTIONS_DIR / "index.json"

REQUIRED_FIELDS = [
    "id",
    "cert",
    "week",
    "day",
    "slot",
    "setNumber",
    "difficulty",
    "domain",
    "topics",
    "type",
    "selectCount",
    "prompt",
    "options",
    "correctIndices",
    "concept",
    "missingCheck",
    "optionRationales",
    "keyPoints",
]

LETTERS = ["A", "B", "C", "D", "E", "F"]
VALID_SLOTS = {"morning", "afternoon", "evening", "full_mock"}
VALID_DIFFICULTIES = {"beginner", "intermediate", "advanced", "mixed"}

STOPWORDS = {
    "a", "an", "the", "is", "are", "was", "were", "be", "been", "being",
    "in", "on", "at", "to", "for", "of", "with", "by", "from", "as", "into",
    "that", "which", "this", "these", "those", "it", "its", "and", "or",
    "but", "if", "then", "so", "than", "when", "where", "how", "what", "who",
    "you", "your", "team", "company", "organization", "claude", "should",
    "would", "could", "can", "will", "must", "most", "best", "approach",
    "choose", "select", "two", "three", "following", "use", "using", "based",
}


def tokenize(text: str) -> set[str]:
    words = re.findall(r"[a-z0-9_]+", text.lower())
    return {w for w in words if len(w) > 2 and w not in STOPWORDS}


def jaccard(a: set[str], b: set[str]) -> float:
    if not a or not b:
        return 0.0
    return len(a & b) / len(a | b)


def validate_bank(strict: bool = False, jaccard_threshold: float = 0.68) -> tuple[list[str], list[str], dict[str, Any]]:
    errors: list[str] = []
    warnings: list[str] = []

    certs_meta = json.loads(CERTS_PATH.read_text(encoding="utf-8"))
    certs_by_id = {c["id"]: c for c in certs_meta["certs"]}

    global_ids: set[str] = set()
    index_data: dict[str, Any] = {
        "generatedBy": "scripts/build_bank.py",
        "totalQuestions": 0,
        "totalSets": 0,
        "certs": {},
    }

    for cert_id, cmeta in certs_by_id.items():
        cert_dir = QUESTIONS_DIR / cert_id
        if not cert_dir.is_dir():
            errors.append(f"[{cert_id}] Missing directory: {cert_dir}")
            continue

        valid_domains = {d["name"] for d in cmeta["domains"]}
        expected_mock = {d["name"]: d["mockCount"] for d in cmeta["domains"]}

        set_files = sorted(cert_dir.glob("*.json"))
        if not set_files:
            errors.append(f"[{cert_id}] No question JSON files found")
            continue

        cert_questions: list[dict[str, Any]] = []
        cert_sets_meta: list[dict[str, Any]] = []
        prompt_tokens: list[tuple[str, str, set[str]]] = []
        exact_prompts: dict[str, str] = {}
        letter_counter: Counter[str] = Counter()
        single_count = 0
        multi_count = 0
        correct_lens: list[int] = []
        incorrect_lens: list[int] = []
        domain_counter: Counter[str] = Counter()

        for sf in set_files:
            try:
                raw = json.loads(sf.read_text(encoding="utf-8"))
            except Exception as exc:
                errors.append(f"[{cert_id}/{sf.name}] Invalid JSON: {exc}")
                continue

            if not isinstance(raw, dict) or not isinstance(raw.get("questions"), list):
                errors.append(f"[{cert_id}/{sf.name}] Root must be an object with 'questions' array")
                continue

            qs = raw["questions"]
            if not qs:
                errors.append(f"[{cert_id}/{sf.name}] Empty questions list")
                continue

            set_domain_counts: Counter[str] = Counter()
            set_multi = 0
            set_single = 0

            for qi, q in enumerate(qs):
                loc = f"[{cert_id}/{sf.name}#{qi+1}]"
                if not isinstance(q, dict):
                    errors.append(f"{loc} Question must be an object")
                    continue

                for field in REQUIRED_FIELDS:
                    if field not in q:
                        errors.append(f"{loc} Missing required field '{field}'")

                qid = str(q.get("id", "")).strip()
                if not qid:
                    errors.append(f"{loc} Empty id")
                elif qid in global_ids:
                    errors.append(f"{loc} Duplicate id '{qid}'")
                else:
                    global_ids.add(qid)

                if q.get("cert") != cert_id:
                    errors.append(f"{loc} cert='{q.get('cert')}' != '{cert_id}'")
                if q.get("slot") not in VALID_SLOTS:
                    errors.append(f"{loc} Invalid slot '{q.get('slot')}'")
                if q.get("difficulty") not in VALID_DIFFICULTIES:
                    errors.append(f"{loc} Invalid difficulty '{q.get('difficulty')}'")

                domain = q.get("domain", "")
                if domain not in valid_domains:
                    errors.append(f"{loc} Invalid domain '{domain}' (expected one of {sorted(valid_domains)})")
                else:
                    domain_counter[domain] += 1
                    set_domain_counts[domain] += 1

                qtype = q.get("type")
                select_count = q.get("selectCount")
                options = q.get("options")
                correct_indices = q.get("correctIndices")
                rationales = q.get("optionRationales")

                if qtype not in ("single", "multi"):
                    errors.append(f"{loc} Invalid type '{qtype}'")
                if not isinstance(options, list) or not isinstance(rationales, list):
                    errors.append(f"{loc} options and optionRationales must be lists")
                    continue

                if len(options) != len(rationales):
                    errors.append(f"{loc} len(options)={len(options)} != len(optionRationales)={len(rationales)}")

                if qtype == "single":
                    single_count += 1
                    set_single += 1
                    if len(options) != 4:
                        errors.append(f"{loc} Single-select must have 4 options (got {len(options)})")
                    if select_count != 1:
                        errors.append(f"{loc} Single-select must have selectCount=1 (got {select_count})")
                elif qtype == "multi":
                    multi_count += 1
                    set_multi += 1
                    if len(options) not in (5, 6):
                        errors.append(f"{loc} Multi-response must have 5 or 6 options (got {len(options)})")
                    if select_count not in (2, 3):
                        errors.append(f"{loc} Multi-response must have selectCount in (2,3) (got {select_count})")

                if not isinstance(correct_indices, list) or len(correct_indices) != select_count:
                    errors.append(f"{loc} len(correctIndices) must equal selectCount={select_count}")
                else:
                    if len(set(correct_indices)) != len(correct_indices):
                        errors.append(f"{loc} Duplicate values in correctIndices")
                    for idx in correct_indices:
                        if not isinstance(idx, int) or idx < 0 or idx >= len(options):
                            errors.append(f"{loc} Out-of-bounds correctIndex {idx} for {len(options)} options")
                        else:
                            letter_counter[LETTERS[idx]] += 1

                    # Rationale alignment check
                    for oi, rat in enumerate(rationales):
                        if not isinstance(rat, str) or len(rat.strip()) < 10:
                            errors.append(f"{loc} optionRationales[{oi}] is too short or empty")
                            continue
                        stripped = rat.strip()
                        if oi in correct_indices and not stripped.startswith("Correct:"):
                            errors.append(f"{loc} optionRationales[{oi}] must start with 'Correct:'")
                        if oi not in correct_indices and not stripped.startswith("Incorrect:"):
                            errors.append(f"{loc} optionRationales[{oi}] must start with 'Incorrect:'")

                    # Option length stats
                    for oi, opt in enumerate(options):
                        if not isinstance(opt, str) or len(opt.strip()) < 5:
                            errors.append(f"{loc} options[{oi}] is too short or empty")
                            continue
                        if oi in correct_indices:
                            correct_lens.append(len(opt.strip()))
                        else:
                            incorrect_lens.append(len(opt.strip()))

                for text_field in ("prompt", "concept", "missingCheck"):
                    val = q.get(text_field, "")
                    if not isinstance(val, str) or len(val.strip()) < 25:
                        errors.append(f"{loc} '{text_field}' must be at least 25 chars")

                for list_field in ("topics", "keyPoints"):
                    val = q.get(list_field)
                    if not isinstance(val, list) or len(val) < 1:
                        errors.append(f"{loc} '{list_field}' must be a non-empty list")

                # Duplicate & Jaccard checks
                prompt_norm = re.sub(r"\s+", " ", str(q.get("prompt", "")).strip().lower())
                if prompt_norm in exact_prompts:
                    errors.append(f"{loc} Exact duplicate prompt of {exact_prompts[prompt_norm]}")
                else:
                    exact_prompts[prompt_norm] = qid
                toks = tokenize(prompt_norm)
                for prev_id, _, prev_toks in prompt_tokens:
                    sim = jaccard(toks, prev_toks)
                    if sim >= jaccard_threshold:
                        msg = f"{loc} Near-duplicate prompt ({sim:.2f} Jaccard) with {prev_id}"
                        if strict:
                            errors.append(msg)
                        else:
                            warnings.append(msg)
                prompt_tokens.append((qid, prompt_norm, toks))
                cert_questions.append(q)

            # Check full mock exact domain weights
            is_mock = raw.get("slot") == "full_mock" or "full_mock" in sf.stem
            if is_mock:
                if len(qs) != cmeta["officialQuestionCount"]:
                    errors.append(
                        f"[{cert_id}/{sf.name}] Full mock has {len(qs)} Qs, expected {cmeta['officialQuestionCount']}"
                    )
                for dname, exp_cnt in expected_mock.items():
                    got_cnt = set_domain_counts.get(dname, 0)
                    if got_cnt != exp_cnt:
                        errors.append(
                            f"[{cert_id}/{sf.name}] Domain '{dname}' has {got_cnt} Qs, expected {exp_cnt}"
                        )

            cert_sets_meta.append({
                "setFile": sf.stem,
                "setNumber": raw.get("setNumber", 0),
                "title": raw.get("title", sf.stem),
                "slot": raw.get("slot", "morning"),
                "day": raw.get("day", 1),
                "difficulty": raw.get("difficulty", "beginner"),
                "recommendedMinutes": raw.get("recommendedMinutes", 25 if not is_mock else cmeta["durationMinutes"]),
                "questionCount": len(qs),
                "singleCount": set_single,
                "multiCount": set_multi,
                "domainCounts": dict(set_domain_counts),
            })

        # Cert-level balance checks
        avg_c = sum(correct_lens) / len(correct_lens) if correct_lens else 0.0
        avg_i = sum(incorrect_lens) / len(incorrect_lens) if incorrect_lens else 0.0
        len_ratio = (avg_c / avg_i) if avg_i else 0.0
        if len_ratio < 0.85 or len_ratio > 1.18:
            msg = (
                f"[{cert_id}] Option length imbalance: avg correct={avg_c:.1f} vs "
                f"avg incorrect={avg_i:.1f} (ratio={len_ratio:.2f}, target 0.85-1.18)"
            )
            if strict:
                errors.append(msg)
            else:
                warnings.append(msg)

        # Single-select A/B/C/D balance check
        abcd_counts = [letter_counter.get(l, 0) for l in ("A", "B", "C", "D")]
        total_abcd = sum(abcd_counts)
        if total_abcd >= 40:
            max_share = max(abcd_counts) / total_abcd
            min_share = min(abcd_counts) / total_abcd
            if max_share > 0.34 or min_share < 0.16:
                warnings.append(
                    f"[{cert_id}] Answer letter skew across A-D: {dict(zip('ABCD', abcd_counts))}"
                )

        total_cert_qs = len(cert_questions)
        multi_pct = (multi_count / total_cert_qs * 100) if total_cert_qs else 0.0

        index_data["totalQuestions"] += total_cert_qs
        index_data["totalSets"] += len(cert_sets_meta)
        index_data["certs"][cert_id] = {
            "totalQuestions": total_cert_qs,
            "singleCount": single_count,
            "multiCount": multi_count,
            "multiPct": round(multi_pct, 1),
            "avgCorrectLen": round(avg_c, 1),
            "avgIncorrectLen": round(avg_i, 1),
            "lengthRatio": round(len_ratio, 3),
            "letterDistribution": {l: letter_counter.get(l, 0) for l in LETTERS},
            "domainCounts": dict(domain_counter),
            "sets": cert_sets_meta,
        }

    return errors, warnings, index_data


def main() -> int:
    parser = argparse.ArgumentParser(description="Validate & index Claude cert question banks")
    parser.add_argument("--strict", action="store_true", help="Treat near-duplicates and length skew as hard errors")
    parser.add_argument("--jaccard", type=float, default=0.68, help="Jaccard similarity threshold")
    parser.add_argument("--no-write", action="store_true", help="Do not write data/questions/index.json")
    args = parser.parse_args()

    errors, warnings, index_data = validate_bank(strict=args.strict, jaccard_threshold=args.jaccard)

    print(f"Scanned {index_data['totalSets']} sets / {index_data['totalQuestions']} total questions across {len(index_data['certs'])} certifications.")
    for cid, stats in index_data["certs"].items():
        print(
            f"  {cid}: {stats['totalQuestions']} Qs "
            f"(single={stats['singleCount']}, multi={stats['multiCount']} [{stats['multiPct']}%]) "
            f"avgLen C/I={stats['avgCorrectLen']}/{stats['avgIncorrectLen']} (ratio={stats['lengthRatio']}) "
            f"letters={stats['letterDistribution']}"
        )

    if warnings:
        print(f"\nWarnings ({len(warnings)}):")
        for w in warnings[:40]:
            print(f"  WARN: {w}")
        if len(warnings) > 40:
            print(f"  ... and {len(warnings) - 40} more warnings")

    if errors:
        print(f"\nErrors ({len(errors)}):")
        for e in errors[:60]:
            print(f"  ERROR: {e}")
        if len(errors) > 60:
            print(f"  ... and {len(errors) - 60} more errors")
        return 1

    if not args.no_write:
        INDEX_PATH.parent.mkdir(parents=True, exist_ok=True)
        INDEX_PATH.write_text(json.dumps(index_data, indent=2, ensure_ascii=False), encoding="utf-8")
        print(f"\nSUCCESS: Wrote {INDEX_PATH}")
    else:
        print("\nSUCCESS: Validation passed (0 errors).")
    return 0


if __name__ == "__main__":
    sys.exit(main())
