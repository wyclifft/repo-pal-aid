from sqlcipher3 import dbapi2 as sqlite3
import json

db_path = r"C:\Users\wycli\OneDrive\Documents\KATHERI_AA06\delicoop101_database.db"
password = "78968fcdd3ec36b78cfc6c69b8a7839c831938cb09b3bd2704f151f5480d53ed"

conn = sqlite3.connect(db_path)
conn.row_factory = sqlite3.Row
cur = conn.cursor()
cur.execute(f"PRAGMA key='{password}';")

print("--- Searching for reference AA06100125152 ---")
cur.execute("SELECT * FROM sync_records WHERE reference_no LIKE '%AA06100125152%' OR payload LIKE '%AA06100125152%';")
rows = cur.fetchall()
if rows:
    for r in rows:
        d = dict(zip([col[0] for col in cur.description], r))
        print(d)
else:
    print("Reference AA06100125152 not found in this DB.")

print("\n--- Searching for M03673 on Oct 8 and Oct 9 ---")
cur.execute("SELECT * FROM sync_records WHERE payload LIKE '%M03673%' AND (payload LIKE '%2026-10-08%' OR payload LIKE '%2026-10-09%');")
rows = cur.fetchall()
for r in rows:
    d = dict(zip([col[0] for col in cur.description], r))
    p = json.loads(d['payload'])
    print(f"ID: {d['id']} | Ref: {d['reference_no']} | Date: {p.get('transdate')} | Session: {p.get('session')} | Farmer: {p.get('farmer_id')} ({p.get('farmer_name')}) | Weight: {p.get('weight')}")

print("\n--- All records on Oct 9 in Katheri DB ---")
cur.execute("SELECT * FROM sync_records WHERE payload LIKE '%2026-10-09%';")
rows = cur.fetchall()
print(f"Total records on Oct 9: {len(rows)}")
for r in rows:
    d = dict(zip([col[0] for col in cur.description], r))
    p = json.loads(d['payload'])
    print(f"ID: {d['id']} | Ref: {d['reference_no']} | Date: {p.get('transdate')} | Session: {p.get('session')} | Farmer: {p.get('farmer_id')} ({p.get('farmer_name')}) | Weight: {p.get('weight')}")

conn.close()
