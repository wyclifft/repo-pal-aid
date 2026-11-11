import sqlite3
import json

db_ah04 = "delicoop101_database_AH04_backup.db"
db_aa06 = r"C:\Users\wycli\OneDrive\Documents\delicoop101_database_AA06.db"

conn1 = sqlite3.connect(db_ah04)
conn2 = sqlite3.connect(db_aa06)
conn1.row_factory = sqlite3.Row
conn2.row_factory = sqlite3.Row

cur1 = conn1.cursor()
cur2 = conn2.cursor()

cur1.execute("SELECT COUNT(*) FROM sync_records;")
c1 = cur1.fetchone()[0]
cur2.execute("SELECT COUNT(*) FROM sync_records;")
c2 = cur2.fetchone()[0]

print(f"AH04 backup record count: {c1}")
print(f"AA06 DB record count: {c2}")

cur1.execute("SELECT COUNT(*) FROM sync_records WHERE is_synced = 0;")
u1 = cur1.fetchone()[0]
cur2.execute("SELECT COUNT(*) FROM sync_records WHERE is_synced = 0;")
u2 = cur2.fetchone()[0]

print(f"AH04 unsynced count: {u1}")
print(f"AA06 unsynced count: {u2}")

# Find records in AH04 that have is_synced = 0, but in AA06 have is_synced = 1 or different backend_id
cur1.execute("SELECT id, reference_no, is_synced, backend_id, payload FROM sync_records WHERE is_synced = 0;")
ah04_unsynced = {r['reference_no']: dict(r) for r in cur1.fetchall()}

for ref, r1 in ah04_unsynced.items():
    cur2.execute("SELECT id, reference_no, is_synced, backend_id FROM sync_records WHERE reference_no = ?;", (ref,))
    r2 = cur2.fetchone()
    if r2:
        print(f"Ref {ref}: AH04 is_synced=0, AA06 is_synced={r2['is_synced']}, backend_id={r2['backend_id']}")
    else:
        print(f"Ref {ref} missing in AA06!")

conn1.close()
conn2.close()
