import sqlite3
import json

db_ah04 = "delicoop101_database_AH04_backup.db"
db_aa06 = r"C:\Users\wycli\OneDrive\Documents\delicoop101_database_AA06.db"

def search_oct9(path, name):
    print(f"\n--- Searching M03673 in {name} ---")
    conn = sqlite3.connect(path)
    conn.row_factory = sqlite3.Row
    cur = conn.cursor()

    cur.execute("SELECT * FROM sync_records WHERE payload LIKE '%M03673%';")
    for r in cur.fetchall():
        d = dict(r)
        p = json.loads(d['payload'])
        if '2026-10-09' in p.get('transdate', ''):
            print(f"FOUND OCT 9: ID: {d['id']} | Ref: {d['reference_no']} | Date: {p.get('transdate')} | Session: {p.get('session')} | Weight: {p.get('weight')} | Synced: {d['is_synced']} | BackendID: {d['backend_id']}")
    conn.close()

search_oct9(db_ah04, "AH04 Backup")
search_oct9(db_aa06, "AA06 DB")
