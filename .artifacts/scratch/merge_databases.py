import sqlite3
from sqlcipher3 import dbapi2 as sqlcipher
import json
import os

base_dir = r"C:/Users/wycli/StudioProjects/repo-pal-aid/.artifacts/scratch"
db1_path = os.path.join(base_dir, "delicoop101_database_AH04_backup.db")
db2_path = r"C:\Users\wycli\OneDrive\Documents\delicoop101_database_AA06.db"
db3_path = r"C:\Users\wycli\OneDrive\Documents\KATHERI_AA06\delicoop101_database.db"
db3_pass = "78968fcdd3ec36b78cfc6c69b8a7839c831938cb09b3bd2704f151f5480d53ed"

unified_path = os.path.join(base_dir, "delicoop101_database_unified.db")
if os.path.exists(unified_path):
    os.remove(unified_path)

conn_uni = sqlite3.connect(unified_path)
cur_uni = conn_uni.cursor()
cur_uni.execute("""
    CREATE TABLE IF NOT EXISTS sync_records (
        id INTEGER PRIMARY KEY AUTOINCREMENT NOT NULL,
        reference_no TEXT NOT NULL,
        record_type TEXT NOT NULL,
        payload TEXT NOT NULL,
        created_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL,
        is_synced INTEGER NOT NULL,
        synced_at INTEGER,
        sync_attempts INTEGER NOT NULL,
        last_error TEXT,
        backend_id INTEGER,
        user_id TEXT,
        device_fingerprint TEXT
    )
""")
conn_uni.commit()

def get_records(path, is_encrypted=False, password=None):
    if is_encrypted:
        conn = sqlcipher.connect(path)
        cur = conn.cursor()
        cur.execute(f"PRAGMA key='{password}';")
    else:
        conn = sqlite3.connect(path)
        conn.row_factory = sqlite3.Row
        cur = conn.cursor()

    cur.execute("SELECT * FROM sync_records;")
    rows = cur.fetchall()
    cols = [col[0] for col in cur.description]
    records = [dict(zip(cols, r)) for r in rows]
    conn.close()
    return records

recs2 = get_records(db2_path)
recs3 = get_records(db3_path, is_encrypted=True, password=db3_pass)

all_records = {}
for r in recs3 + recs2:
    ref = r['reference_no']
    if ref in all_records:
        if r['is_synced'] == 1 and all_records[ref]['is_synced'] == 0:
            all_records[ref] = r
    else:
        all_records[ref] = r

inserted_count = 0
skipped_count = 0

for r in all_records.values():
    try:
        p = json.loads(r['payload'])
        transrefno = r['reference_no']
        farmer_id = p.get('farmer_id', '')
        session = p.get('session', '')
        weight = p.get('weight', 0.0)
        transdate = p.get('transdate', '')

        cur_uni.execute("""
            SELECT 1 FROM sync_records
            WHERE reference_no = ?
            OR (json_extract(payload, '$.farmer_id') = ?
                AND json_extract(payload, '$.session') = ?
                AND json_extract(payload, '$.weight') = ?
                AND json_extract(payload, '$.transdate') = ?);
        """, (transrefno, farmer_id, session, weight, transdate))

        if cur_uni.fetchone():
            skipped_count += 1
            continue

        cur_uni.execute("""
            INSERT INTO sync_records (reference_no, record_type, payload, created_at, updated_at, is_synced, synced_at, sync_attempts, last_error, backend_id, user_id, device_fingerprint)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        """, (
            r['reference_no'], r['record_type'], r['payload'], r['created_at'], r['updated_at'],
            r['is_synced'], r['synced_at'], r['sync_attempts'], r['last_error'], r['backend_id'],
            r['user_id'], r['device_fingerprint']
        ))
        inserted_count += 1
    except Exception as e:
        print(f"Error inserting record {r.get('reference_no')}: {e}")

conn_uni.commit()
print(f"Unified Database Created Successfully at {unified_path}!")
print(f"Total inserted records: {inserted_count}")
print(f"Total skipped duplicates: {skipped_count}")
conn_uni.close()
