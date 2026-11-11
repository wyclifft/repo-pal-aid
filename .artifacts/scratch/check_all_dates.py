import sqlite3
import json

db_ah04 = "delicoop101_database_AH04_backup.db"
db_aa06 = r"C:\Users\wycli\OneDrive\Documents\delicoop101_database_AA06.db"

def inspect_db(path, name):
    print(f"\n==============================")
    print(f"Inspecting {name}")
    print(f"==============================")
    conn = sqlite3.connect(path)
    conn.row_factory = sqlite3.Row
    cur = conn.cursor()

    cur.execute("SELECT MIN(id), MAX(id), COUNT(*) FROM sync_records;")
    min_id, max_id, count = cur.fetchone()
    print(f"ID range: {min_id} to {max_id}, Total records: {count}")

    cur.execute("SELECT * FROM sync_records ORDER BY id ASC LIMIT 3;")
    print("First 3 records:")
    for r in cur.fetchall():
        d = dict(r)
        p = json.loads(d['payload'])
        print(f"ID: {d['id']} | Ref: {d['reference_no']} | Date: {p.get('transdate')} | Session: {p.get('session')} | Farmer: {p.get('farmer_id')} ({p.get('farmer_name')}) | Weight: {p.get('weight')}")

    # Search for weight 18.6 across all records
    print("\nSearching for weight 18.6:")
    cur.execute("SELECT * FROM sync_records WHERE payload LIKE '%18.6%';")
    for r in cur.fetchall():
        d = dict(r)
        p = json.loads(d['payload'])
        print(f"ID: {d['id']} | Ref: {d['reference_no']} | Date: {p.get('transdate')} | Session: {p.get('session')} | Farmer: {p.get('farmer_id')} ({p.get('farmer_name')}) | Weight: {p.get('weight')}")

    # Search for dates before Oct 9
    print("\nSearching for dates < 2026-10-09:")
    cur.execute("SELECT * FROM sync_records WHERE payload LIKE '%2026-10-07%' OR payload LIKE '%2026-10-06%' OR payload LIKE '%2026-10-05%' OR payload LIKE '%2026-10-04%' OR payload LIKE '%2026-10-03%' OR payload LIKE '%2026-10-02%' OR payload LIKE '%2026-10-01%';")
    rows = cur.fetchall()
    print(f"Records before Oct 9: {len(rows)}")
    for r in rows[:5]:
        d = dict(r)
        p = json.loads(d['payload'])
        print(f"ID: {d['id']} | Ref: {d['reference_no']} | Date: {p.get('transdate')} | Session: {p.get('session')} | Farmer: {p.get('farmer_id')} ({p.get('farmer_name')}) | Weight: {p.get('weight')}")

    conn.close()

inspect_db(db_ah04, "AH04 Backup")
inspect_db(db_aa06, "AA06 DB")
