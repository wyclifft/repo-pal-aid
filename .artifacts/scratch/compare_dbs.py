import sqlite3
import os
import json

db_ah04 = "delicoop101_database_AH04_backup.db"
db_aa06 = r"C:\Users\wycli\OneDrive\Documents\delicoop101_database_AA06.db"

print(f"Checking AA06 DB at: {db_aa06}")
if not os.path.exists(db_aa06):
    print("AA06 DB not found at specified path.")
else:
    conn_aa06 = sqlite3.connect(db_aa06)
    conn_aa06.row_factory = sqlite3.Row
    cur_aa06 = conn_aa06.cursor()

    print("--- Tables in AA06 DB ---")
    cur_aa06.execute("SELECT name FROM sqlite_master WHERE type='table';")
    tables_aa06 = [row[0] for row in cur_aa06.fetchall()]
    print(tables_aa06)

    print("\n--- M03673 in AA06 DB sync_records ---")
    try:
        cur_aa06.execute("SELECT * FROM sync_records WHERE payload LIKE '%M03673%';")
        for r in cur_aa06.fetchall():
            d = dict(r)
            p = json.loads(d['payload'])
            print(f"ID: {d['id']} | Ref: {d['reference_no']} | Date: {p.get('transdate')} | Session: {p.get('session')} | Weight: {p.get('weight')} | Synced: {d['is_synced']} | BackendID: {d['backend_id']}")
    except Exception as e:
        print(f"Error querying sync_records in AA06: {e}")

    print("\n--- Unsynced records in AA06 DB ---")
    try:
        cur_aa06.execute("SELECT COUNT(*) FROM sync_records WHERE is_synced = 0;")
        print(f"Unsynced count in AA06: {cur_aa06.fetchone()[0]}")
        cur_aa06.execute("SELECT * FROM sync_records WHERE is_synced = 0;")
        for r in cur_aa06.fetchall():
            d = dict(r)
            p = json.loads(d['payload'])
            print(f"ID: {d['id']} | Ref: {d['reference_no']} | Date: {p.get('transdate')} | Farmer: {p.get('farmer_id')} ({p.get('farmer_name')}) | Session: {p.get('session')} | Weight: {p.get('weight')}")
    except Exception as e:
        print(f"Error querying unsynced in AA06: {e}")

    conn_aa06.close()
