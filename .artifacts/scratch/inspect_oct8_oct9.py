import sqlite3
import json

db_ah04 = "delicoop101_database_AH04_backup.db"

conn = sqlite3.connect(db_ah04)
conn.row_factory = sqlite3.Row
cur = conn.cursor()

print("--- Last 10 records of Oct 8 ---")
cur.execute("SELECT * FROM sync_records WHERE payload LIKE '%2026-10-08%';")
rows_oct8 = cur.fetchall()
print(f"Total Oct 8 records: {len(rows_oct8)}")
for r in rows_oct8[-5:]:
    d = dict(r)
    p = json.loads(d['payload'])
    print(f"ID: {d['id']} | Ref: {d['reference_no']} | Date: {p.get('transdate')} | Session: {p.get('session')} | Farmer: {p.get('farmer_id')} ({p.get('farmer_name')}) | Weight: {p.get('weight')}")

print("\n--- First 10 records of Oct 9 ---")
cur.execute("SELECT * FROM sync_records WHERE payload LIKE '%2026-10-09%';")
rows_oct9 = cur.fetchall()
print(f"Total Oct 9 records: {len(rows_oct9)}")
for r in rows_oct9[:5]:
    d = dict(r)
    p = json.loads(d['payload'])
    print(f"ID: {d['id']} | Ref: {d['reference_no']} | Date: {p.get('transdate')} | Session: {p.get('session')} | Farmer: {p.get('farmer_id')} ({p.get('farmer_name')}) | Weight: {p.get('weight')}")

print("\n--- Check records between ID of last Oct 8 and first Oct 9 ---")
last_oct8_id = rows_oct8[-1]['id']
first_oct9_id = rows_oct9[0]['id']
print(f"Last Oct 8 ID: {last_oct8_id}, First Oct 9 ID: {first_oct9_id}")

cur.execute("SELECT * FROM sync_records WHERE id BETWEEN ? AND ?;", (last_oct8_id, first_oct9_id))
for r in cur.fetchall():
    d = dict(r)
    p = json.loads(d['payload'])
    print(f"ID: {d['id']} | Ref: {d['reference_no']} | Date: {p.get('transdate')} | Session: {p.get('session')} | Farmer: {p.get('farmer_id')} ({p.get('farmer_name')})")

conn.close()
