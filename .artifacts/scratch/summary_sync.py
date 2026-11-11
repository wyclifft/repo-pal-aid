import sqlite3
import json

db_path = "delicoop101_database_AH04_backup.db"
conn = sqlite3.connect(db_path)
conn.row_factory = sqlite3.Row
cursor = conn.cursor()

cursor.execute("SELECT COUNT(*) as total, SUM(CASE WHEN is_synced = 1 THEN 1 ELSE 0 END) as synced, SUM(CASE WHEN is_synced = 0 THEN 1 ELSE 0 END) as unsynced FROM sync_records;")
row = cursor.fetchone()
print(f"Total sync_records: {row['total']}, Synced: {row['synced']}, Unsynced: {row['unsynced']}")

print("\n--- Unsynced sync_records ---")
cursor.execute("SELECT * FROM sync_records WHERE is_synced = 0;")
for r in cursor.fetchall():
    d = dict(r)
    try:
        p = json.loads(d['payload'])
        print(f"ID: {d['id']}, Ref: {d['reference_no']}, Farmer: {p.get('farmer_id')} ({p.get('farmer_name')}), Session: {p.get('session')}, Weight: {p.get('weight')}, Date: {p.get('transdate')}")
    except:
        print(f"ID: {d['id']}, Ref: {d['reference_no']}, Raw: {d['payload'][:100]}")

conn.close()
