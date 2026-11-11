import sqlite3
import json

db_path = "delicoop101_database_AH04_backup.db"
conn = sqlite3.connect(db_path)
conn.row_factory = sqlite3.Row
cursor = conn.cursor()

print("--- sync_records for M03673 ---")
cursor.execute("SELECT * FROM sync_records WHERE payload LIKE '%M03673%';")
for row in cursor.fetchall():
    d = dict(row)
    payload = json.loads(d['payload'])
    print(f"ID: {d['id']}, Ref: {d['reference_no']}, Date: {payload.get('transdate')}, Session: {payload.get('session')}, Weight: {payload.get('weight')}, Farmer: {payload.get('farmer_id')} ({payload.get('farmer_name')}), is_synced: {d['is_synced']}, backend_id: {d['backend_id']}")

print("\n--- em_transaction for M03673 ---")
cursor.execute("SELECT * FROM em_transaction WHERE memberno = 'M03673' OR cowname LIKE '%M03673%' OR transrefno LIKE '%M03673%';")
rows = cursor.fetchall()
if rows:
    for row in rows:
        print(dict(row))
else:
    print("No rows found in em_transaction directly by memberno. Let's check all em_transactions:")
    cursor.execute("SELECT memberno, session, weight, transdate, uploaded, processed FROM em_transaction;")
    for r in cursor.fetchall():
        print(dict(r))

conn.close()
