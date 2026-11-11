import sqlite3
from sqlcipher3 import dbapi2 as sqlcipher
import json
import os

db1_path = "delicoop101_database_AH04_backup.db"
db2_path = r"C:\Users\wycli\OneDrive\Documents\delicoop101_database_AA06.db"
db3_path = r"C:\Users\wycli\OneDrive\Documents\KATHERI_AA06\delicoop101_database.db"
db3_pass = "78968fcdd3ec36b78cfc6c69b8a7839c831938cb09b3bd2704f151f5480d53ed"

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

    records = []
    for r in rows:
        d = dict(zip(cols, r))
        records.append(d)
    conn.close()
    return records

recs1 = get_records(db1_path)
recs2 = get_records(db2_path)
recs3 = get_records(db3_path, is_encrypted=True, password=db3_pass)

print(f"DB1 (AH04 Backup): {len(recs1)} records")
print(f"DB2 (AA06 OneDrive): {len(recs2)} records")
print(f"DB3 (KATHERI Encrypted): {len(recs3)} records")

# Combine and deduplicate by reference_no
all_records = {}
for r in recs3 + recs1 + recs2: # recs3 first (September to Oct 9 AM), then recs1/recs2 (Oct 9 PM to Oct 22)
    ref = r['reference_no']
    all_records[ref] = r

print(f"Total unique combined records: {len(all_records)}")

# Find date range
dates = []
for r in all_records.values():
    try:
        p = json.loads(r['payload'])
        if 'transdate' in p:
            dates.append(p['transdate'])
    except:
        pass

if dates:
    print(f"Date range: {min(dates)} to {max(dates)}")

# Generate SQL insert template
sql_template = """
INSERT INTO sync_records (reference_no, record_type, payload, created_at, updated_at, is_synced, synced_at, sync_attempts, last_error, backend_id, user_id, device_fingerprint)
SELECT '{reference_no}', '{record_type}', '{payload}', {created_at}, {updated_at}, {is_synced}, {synced_at}, {sync_attempts}, {last_error}, {backend_id}, '{user_id}', '{device_fingerprint}'
WHERE NOT EXISTS (
    SELECT 1 FROM sync_records
    WHERE reference_no = '{reference_no}'
);
"""

print("\n--- Summary ---")
print("DB3 covers: Sep 24, 2026 to Oct 9, 2026 (AM Session, up to Ref AA06100125123)")
print("DB1/DB2 cover: Oct 9, 2026 (PM Session, from Ref AA06100125172) to Oct 22, 2026")
print("Gap: Oct 9 AM session between Ref AA06100125124 and AA06100125171 (including your 18.6 KGS receipt AA06100125152) was not captured in these database snapshots.")
