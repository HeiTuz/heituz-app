"""로컬 체형·삭제 시뮬레이터 증거와 재가입 뒤 서버 원장을 읽기 전용으로 대조한다."""
import argparse
import json
from pathlib import Path
import sqlite3


def verify(database, documents, evidence):
    def saved(name):
        return json.loads((evidence / name).read_text())
    body = saved('body-ledger.json')
    paid = saved('paid-body-ledger.json')
    deleted = saved('account-deleted.json')
    rejoined = saved('rejoined-ledger.json')
    restored = '\n'.join(item['AXLabel'] for item in saved('09-captures-cleared-restored.txt'))
    files = saved('capture-clear-files.json')
    assert '촬영 컷 0장 · 확정 얼굴 있음 · 확정 체형 있음' in restored
    assert len([name for name in files if name.startswith('sheet-') and name.endswith('.png')]) == 2
    failed = saved('deletion-failed-intent.json')
    assert failed['kind'] == 'enrollment' and not failed['done']
    assert saved('selection-no-generation.json')['jobs'] == 1
    assert body['styleUsesConfirmedBody'] and body['confirmedBuild'] == 'narrow'
    assert body['resumedBodyJobId'] == saved('body-before-restart.json')['id']
    assert [job['charge'] for job in body['jobs']] == [0, 0, 11]
    assert body['balance'] == 89
    assert paid['sameFaceReconfirmationPreservedBody'] and paid['balance'] == 78
    assert paid['quotedAndCharged'] == 11 and paid['jobsCount'] == 5
    assert not deleted['ownerFolderExists'] and not deleted['loginMarkerExists']
    assert saved('enrollment-deleted.json')['allowance']['enrollmentSheetsUsed'] == 2
    assert deleted['tombstoneUsage'] == [{'sheetsUsed': 4, 'attemptsUsed': 3}]
    assert rejoined['balance'] == 0 and rejoined['registeredSheets'] == 0
    with sqlite3.connect(database.resolve().as_uri() + '?mode=ro', uri=True) as db:
        def rows(scope):
            return [json.loads(row[0]) for row in db.execute('SELECT value FROM cloud_records WHERE scope=?', (scope,))]
        owner, = rows('identity')
        assert owner != body['owner']
        allowance, = rows('enrollment-allowance')
        assert allowance['accountId'] == owner and allowance['enrollmentSheetsUsed'] == 4
        assert allowance['enrollmentAttemptsUsed'] == 3
        for scope in ['bucket', 'wallet-entry', 'enrollment-sheet', 'enrollment-sheet-bytes', 'job']:
            assert not rows(scope), scope
    assert not (documents / ('cloud-face-' + body['owner'])).exists()
    assert not (documents / 'local-delete-intent.json').exists()
    return {'resumedSameBodyJob': True, 'styleUsesConfirmedBodyHash': True, 'captureOnlyDeletionPreservesSheets': True,
            'offlineDeletionResumed': True, 'sameFacePreservesBody': True, 'accountPurged': True,
            'rejoinGrantRepeated': False, 'remainingFreeSheets': 0, 'actualPaymentWon': 0}


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    for name in ['database', 'documents', 'evidence']:
        parser.add_argument(name, type=Path)
    print(json.dumps(verify(**vars(parser.parse_args())), ensure_ascii=False, indent=2))
