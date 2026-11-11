import sqlite3
import json

db_ah04 = "delicoop101_database_AH04_backup.db"

conn = sqlite3.connect(db_ah04)
conn.row_factory = sqlite3.Row
cur = conn.cursor()

cur.execute("SELECT * FROM sync_records ORDER BY id ASC LIMIT 5;")
for r in cur.fetchall():
    d = dict(r)
    p = json.loads(d['payload'])
    print(f"ID: {d['id']} | Ref: {d['reference_no']} | Date: {p.get('transdate')} | Session: {p.get('session')} | Farmer: {p.get('farmer_id')} ({p.get('farmer_name')})")

conn.close()
