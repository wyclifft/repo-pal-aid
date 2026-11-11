import sqlite3
import json

db_ah04 = "delicoop101_database_AH04_backup.db"
db_aa06 = r"C:\Users\wycli\OneDrive\Documents\delicoop101_database_AA06.db"

def list_date(path, name):
    print(f"\n--- Records on 2026-10-09 in {name} ---")
    conn = sqlite3.connect(path)
    conn.row_factory = sqlite3.Row
    cur = conn.cursor()

    cur.execute("SELECT * FROM sync_records WHERE payload LIKE '%2026-10-09%';")
    rows = cur.fetchall()
    print(f"Total records found for Oct 9: {len(rows)}")
    for r in rows[:10]: # print first 10
        d = dict(r)
        p = json.loads(d['payload'])
        print(f"Ref: {d['reference_no']} | Date: {p.get('transdate')} | Farmer: {p.get('farmer_id')} ({p.get('farmer_name')}) | Weight: {p.get('weight')} | Session: {p.get('session')}")
    conn.close()

list_date(db_ah04, "AH04 Backup")
list_date(db_aa06, "AA06 DB")
