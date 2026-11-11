import sqlite3
import json

db_path = "delicoop101_database_AH04_backup.db"
conn = sqlite3.connect(db_path)
conn.row_factory = sqlite3.Row
cursor = conn.cursor()

print("--- Searching for weight 18.6 or close in sync_records ---")
cursor.execute("SELECT * FROM sync_records WHERE payload LIKE '%18.6%';")
for row in cursor.fetchall():
    d = dict(row)
    payload = json.loads(d['payload'])
    print(f"ID: {d['id']}, Ref: {d['reference_no']}, Date: {payload.get('transdate')}, Session: {payload.get('session')}, Weight: {payload.get('weight')}, Farmer: {payload.get('farmer_id')} ({payload.get('farmer_name')}), is_synced: {d['is_synced']}, backend_id: {d['backend_id']}")

print("\n--- Listing all sync_records for M03673 (Bhimji Mkara) ---")
cursor.execute("SELECT * FROM sync_records WHERE payload LIKE '%M03673%';")
for row in cursor.fetchall():
    d = dict(row)
    payload = json.loads(d['payload'])
    print(f"ID: {d['id']}, Ref: {d['reference_no']}, Date: {payload.get('transdate')}, Session: {payload.get('session')}, Weight: {payload.get('weight')}, is_synced: {d['is_synced']}, backend_id: {d['backend_id']}")

conn.close()
