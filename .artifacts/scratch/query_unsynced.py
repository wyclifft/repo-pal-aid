import sqlite3
import json

db_path = "delicoop101_database_AH04_backup.db"
conn = sqlite3.connect(db_path)
conn.row_factory = sqlite3.Row
cursor = conn.cursor()

print("--- Unsynced records (is_synced = 0) ---")
cursor.execute("SELECT * FROM sync_records WHERE is_synced = 0;")
rows = cursor.fetchall()
if rows:
    for row in rows:
        d = dict(row)
        try:
            payload = json.loads(d['payload'])
            print(f"ID: {d['id']}, Ref: {d['reference_no']}, Date: {payload.get('transdate')}, Session: {payload.get('session')}, Weight: {payload.get('weight')}, Farmer: {payload.get('farmer_id')} ({payload.get('farmer_name')}), Last Error: {d['last_error']}")
        except Exception as e:
            print(f"ID: {d['id']}, Ref: {d['reference_no']}, Payload parse error: {e}")
else:
    print("No unsynced records found.")

conn.close()
