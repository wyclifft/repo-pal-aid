import sqlite3
import json

unified_path = "delicoop101_database_unified.db"
conn = sqlite3.connect(unified_path)
conn.row_factory = sqlite3.Row
cur = conn.cursor()

cur.execute("SELECT * FROM sync_records WHERE payload LIKE '%M03673%';")
rows = cur.fetchall()
print(f"Total records for M03673 in Unified DB: {len(rows)}")

sessions = set()
for r in rows:
    p = json.loads(r['payload'])
    sessions.add(p.get('session'))
    print(f"Date: {p.get('transdate')} | Session: {p.get('session')} | Weight: {p.get('weight')} | Ref: {r['reference_no']}")

print("Unique sessions for M03673:", sessions)
conn.close()
