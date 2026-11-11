import sqlite3
import json

db_path = "delicoop101_database_AH04_backup.db"
conn = sqlite3.connect(db_path)
conn.row_factory = sqlite3.Row
cursor = conn.cursor()

print("=== ALL RECORDS FOR M03673 (BHIMJI.MKARA) ===")
cursor.execute("SELECT * FROM sync_records WHERE payload LIKE '%M03673%' ORDER BY id ASC;")
rows = cursor.fetchall()
for r in rows:
    d = dict(r)
    p = json.loads(d['payload'])
    print(f"ID: {d['id']} | Ref: {d['reference_no']} | Date: {p.get('transdate')} | Session: {p.get('session')} | Weight: {p.get('weight')} | Synced: {d['is_synced']} | BackendID: {d['backend_id']} | UploadRefNo: {p.get('uploadrefno')}")

print("\n=== UNLYNCED RECORDS TOTAL ===")
cursor.execute("SELECT COUNT(*) FROM sync_records WHERE is_synced = 0;")
print(cursor.fetchone()[0])

conn.close()
