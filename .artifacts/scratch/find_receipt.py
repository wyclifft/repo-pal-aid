import sqlite3
import json

db_ah04 = "delicoop101_database_AH04_backup.db"
db_aa06 = r"C:\Users\wycli\OneDrive\Documents\delicoop101_database_AA06.db"

def search_db(path, name):
    print(f"\n--- Searching in {name} ({path}) ---")
    conn = sqlite3.connect(path)
    conn.row_factory = sqlite3.Row
    cur = conn.cursor()

    # Search by reference_no or payload containing AA06100125152 or M03673 on 2026-10-09
    cur.execute("SELECT * FROM sync_records WHERE reference_no = 'AA06100125152' OR payload LIKE '%AA06100125152%' OR payload LIKE '%M03673%';")
    rows = cur.fetchall()
    found = False
    for r in rows:
        d = dict(r)
        p = json.loads(d['payload'])
        if p.get('transdate') == '2026-10-09' or d['reference_no'] == 'AA06100125152':
            found = True
            print(f"ID: {d['id']} | Ref: {d['reference_no']} | UploadRef: {p.get('uploadrefno')} | Date: {p.get('transdate')} | Session: {p.get('session')} | Weight: {p.get('weight')} | Farmer: {p.get('farmer_id')} ({p.get('farmer_name')}) | Synced: {d['is_synced']} | BackendID: {d['backend_id']}")
    if not found:
        print("Record AA06100125152 NOT found!")
    conn.close()

search_db(db_ah04, "AH04 Backup")
search_db(db_aa06, "AA06 DB")
