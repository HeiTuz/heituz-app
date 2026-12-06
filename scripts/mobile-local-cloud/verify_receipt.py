"""시뮬레이터 작업 목록과 로컬 서버 SQLite의 같은 생성 건을 읽기 전용으로 대조한다."""
import argparse
import base64
import hashlib
import json
from pathlib import Path
import sqlite3


def verify(database, work_file, job_id):
    items = json.loads(work_file.read_text())
    matches = [item for item in items if item.get("receipt", {}).get("jobId") == job_id]
    if len(matches) != 1:
        raise ValueError("같은 작업 ID의 앱 영수증이 정확히 한 장 있어야 합니다.")
    item = matches[0]
    receipt = item["receipt"]
    with sqlite3.connect(database.resolve().as_uri() + "?mode=ro", uri=True) as db:
        def record(scope, key):
            row = db.execute("SELECT value FROM cloud_records WHERE scope=? AND id=?", (scope, key)).fetchone()
            if row is None:
                raise ValueError(scope + " 기록이 없습니다.")
            return json.loads(row[0])

        job = record("job", job_id)
        quote = record("quote", job["quoteId"])
        account = job["accountId"]
        hold = record("hold", json.dumps([account, job_id], separators=(",", ":")))
        entries = [json.loads(row[0]) for row in db.execute(
            "SELECT value FROM cloud_records WHERE scope='wallet-entry' AND json_extract(value,'$.accountId')=?", (account,))]
        result = record("result", job_id)
        buckets = [json.loads(row[0]) for row in db.execute(
            "SELECT value FROM cloud_records WHERE scope='bucket' AND json_extract(value,'$.accountId')=?", (account,))]
    def total(kind):
        return sum(e["amount"] for e in entries if e["requestId"] == job_id and e["kind"] == kind)
    image_path = work_file.parent / Path(item["path"]).name
    digest = hashlib.sha256(image_path.read_bytes()).hexdigest()
    checks = {
        "sameQuote": receipt["quoteId"] == job["quoteId"] and quote["usedBy"] == job_id,
        "settled": job["state"] == "succeeded" and job["settlement"] == hold["state"] == "committed",
        "chargeMatches": 0 < quote["chargeCredits"] == receipt["quotedCredits"] == total("reserve")
            == total("commit") == hold["charged"] == job["chargedCredits"] == receipt["chargedCredits"],
        "balanceMatches": receipt["balanceBefore"] - total("commit") == receipt["balanceAfter"]
            == sum(b["remaining"] for b in buckets),
        "noOutstandingHold": all(b["held"] == 0 for b in buckets),
        "downloadMatches": digest == result["hash"] == job["resultHash"]
            == hashlib.sha256(base64.b64decode(result["b64"], validate=True)).hexdigest(),
    }
    return {"receipt": receipt, "checks": checks, "serverImageSha256": digest,
            "ledger": [{"kind": e["kind"], "amount": e["amount"]} for e in entries if e["requestId"] == job_id],
            "externalPaymentsKRW": 0}


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("database", type=Path)
    parser.add_argument("work_file", type=Path)
    parser.add_argument("job_id")
    args = parser.parse_args()
    report = verify(args.database, args.work_file, args.job_id)
    print(json.dumps(report, ensure_ascii=False, indent=2))
    raise SystemExit(0 if all(report["checks"].values()) else 1)
