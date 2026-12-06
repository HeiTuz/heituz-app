"""무료 시트 3건, 유료 재생성, 확정 시트 스타일 1건을 새 로컬 시험 DB에서 대조한다."""
import argparse
import hashlib
import json
from pathlib import Path
import re
import sqlite3


def verify(database, documents, evidence):
    before, = json.loads((evidence / "before-restart.json").read_text())
    after_id = (evidence / "after-label.txt").read_text().strip().split()[-1]
    with sqlite3.connect(database.resolve().as_uri() + "?mode=ro", uri=True) as db:
        def rows(scope):
            return [json.loads(row[0]) for row in db.execute(
                "SELECT value FROM cloud_records WHERE scope=? ORDER BY rowid", (scope,))]
        jobs = rows("job")
        quotes = {q["quoteId"]: q for q in rows("quote")}
        ledger = rows("wallet-entry")
        bucket, = rows("bucket")
        allowance, = rows("enrollment-allowance")
        sheets = {s["id"]: s for s in rows("enrollment-sheet")}
        assert not rows("enrollment-sheet-bytes"), "다운로드 확인 뒤 시트 본문이 남았습니다."
        assert len(rows("job-attempt")) == len(jobs) == 5
    assert before["state"] == "accepted"
    assert before["id"] == after_id == jobs[0]["id"]
    assert before["attempt"] == jobs[0]["clientAttemptId"]
    assert len({j["clientAttemptId"] for j in jobs}) == 5
    assert len(sheets) == 4 and allowance["enrollmentAttemptsUsed"] == 3
    assert allowance["enrollmentSheetsUsed"] == 4
    assert [j["enrollment"]["kind"] for j in jobs] == ["face_sheet"] * 4 + ["style_with_sheet"]
    owner = jobs[0]["accountId"]
    directory = documents / ("cloud-face-" + owner)
    journal = json.loads(sorted(directory.glob("job-*.json"))[-1].read_text())
    confirmed = journal["confirmed"]
    assert not journal["pending"] and not journal["ackId"] and not journal["reviewing"]
    assert confirmed["id"] == jobs[3]["id"] == jobs[4]["enrollment"]["sheetId"]
    local_hash = hashlib.sha256((directory / Path(confirmed["path"]).name).read_bytes()).hexdigest()
    assert local_hash == sheets[confirmed["id"]]["resultHash"] == jobs[3]["resultHash"]
    assert jobs[4]["moderation"]["input"]["imageHashes"] == [local_hash]
    assert all(j["moderation"]["input"]["imageHashes"] == jobs[0]["moderation"]["input"]["imageHashes"] for j in jobs[:4])
    assert all(s["downloadedAt"] is not None for s in sheets.values())
    balance = bucket["amount"]
    checks = []
    for index, job in enumerate(jobs):
        quote = quotes[job["quoteId"]]
        amount = job["chargedCredits"]
        assert job["accountId"] == owner and quote["usedBy"] == job["id"] and job["state"] == "succeeded"
        assert (amount == 0) == (index < 3)
        assert quote["chargeCredits"] == amount == job["chargeCredits"]
        entries = [(e["kind"], e["amount"]) for e in ledger if e["requestId"] == job["id"]]
        assert entries == ([("reserve", amount), ("commit", amount)] if amount else [])
        balance -= amount
        checks.append({"jobId": job["id"], "quoteId": job["quoteId"], "kind": job["enrollment"]["kind"],
                       "quoted": quote["chargeCredits"], "charged": amount, "balance": balance})
    quote_screens = ["01-free-quote", "05-second-quote", "06-third-quote", "07-paid-quote"]
    for index, screen in enumerate(quote_screens):
        text = (evidence / (screen + ".txt")).read_text()
        free = re.search(r"서버 무료 지원 (\d+)회 남음", text)
        amount = re.search(r"(?:이번 차감|서버 시험 차감) (\d+) · 시험 잔액 (\d+)", text)
        assert free and amount
        assert int(free[1]) == 3 - index
        assert int(amount[1]) == checks[index]["charged"]
        assert int(amount[2]) == checks[index]["balance"] + checks[index]["charged"]
        checks[index]["freeBefore"] = int(free[1])
    style_screen = (evidence / "10-style-result.txt").read_text()
    assert (f"실제 차감 {checks[4]['charged']} · 잔액 {balance}" in style_screen or
            f"시험 차감 {checks[4]['charged']} · 시험 잔액 {balance}" in style_screen)
    assert balance == bucket["remaining"] and bucket["held"] == 0
    assert confirmed["after"] == checks[3]["balance"] and confirmed["charge"] == checks[3]["charged"]
    work = json.loads((documents / "edits/work.json").read_text())
    item, = [i for i in work if i.get("receipt", {}).get("jobId") == jobs[-1]["id"]]
    assert item["receipt"]["balanceAfter"] == balance and item["receipt"]["chargedCredits"] == checks[4]["charged"]
    assert hashlib.sha256((documents / "edits" / Path(item["path"]).name).read_bytes()).hexdigest() == jobs[4]["resultHash"]
    return {"resumedJobId": after_id, "confirmedSheetId": confirmed["id"], "confirmedReferenceSha256": local_hash,
            "sameCaptureInputs": True, "jobs": checks, "balance": balance, "spent": bucket["spent"], "held": bucket["held"]}


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    for arg in ["database", "documents", "evidence"]:
        parser.add_argument(arg, type=Path)
    print(json.dumps(verify(**vars(parser.parse_args())), ensure_ascii=False, indent=2))
