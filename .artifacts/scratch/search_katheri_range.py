from sqlcipher3 import dbapi2 as sqlite3
import json

db_path = r"C:\Users\wycli\OneDrive\Documents\KATHERI_AA06\delicoop101_database.db"
password = "78968fcdd3ec36b78cfc6c69b8a7839c831938cb09b3bd2704f151f5480d53ed"

conn = sqlite3.connect(db_path)
conn.row_factory = sqlite3.Row
cur = conn.cursor()
cur.execute(f"PRAGMA key='{password}';")

print("--- Records from ID 3580 onwards or matching 18.6 ---")
cur.execute("SELECT * FROM sync_records WHERE id >= 3560;")
for r in cur.fetchall():
    d = dict(zip([col[0] for col in cur.description], r))
    p = json.loads(d['payload'])
    print(f"ID: {d['id']} | Ref: {d['reference_no']} | Date: {p.get('transdate')} | Session: {p.get('session')} | Farmer: {p.get('farmer_id')} ({p.get('farmer_name')}) | Weight: {p.get('weight')}")

print("\n--- Searching for 18.6 in Katheri DB ---")
cur.execute("SELECT * FROM sync_records WHERE payload LIKE '%18.6%';")
for r in cur.fetchall():
    d = dict(zip([col[0] for col in cur.description], r))
    p = json.loads(d['payload'])
    print(f"ID: {d['id']} | Ref: {d['reference_no']} | Date: {p.get('transdate')} | Session: {p.get('session')} | Farmer: {p.get('farmer_id')} ({p.get('farmer_name')}) | Weight: {p.get('weight')}")

print("\n--- Searching for M03673 on Oct 9 in Katheri DB ---")
cur.execute("SELECT * FROM sync_records WHERE payload LIKE '%M03673%' AND payload LIKE '%2026-10-09%';")
for r in cur.fetchall():
    d = dict(zip([col[0] for col in cur.description], r))
    p = json.loads(d['payload'])
    print(f"ID: {d['id']} | Ref: {d['reference_no']} | Date: {p.get('transdate')} | Session: {p.get('session')} | Farmer: {p.get('farmer_id')} ({p.get('farmer_name')}) | Weight: {p.get('weight')}")

conn.close()
