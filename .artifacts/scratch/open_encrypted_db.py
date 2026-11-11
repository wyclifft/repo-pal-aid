from sqlcipher3 import dbapi2 as sqlite3
import json

db_path = r"C:\Users\wycli\OneDrive\Documents\KATHERI_AA06\delicoop101_database.db"
password = "78968fcdd3ec36b78cfc6c69b8a7839c831938cb09b3bd2704f151f5480d53ed"

print(f"Opening encrypted DB: {db_path}")
try:
    conn = sqlite3.connect(db_path)
    cur = conn.cursor()
    cur.execute(f"PRAGMA key='{password}';")

    # Test if tables can be read
    cur.execute("SELECT name FROM sqlite_master WHERE type='table';")
    tables = [row[0] for row in cur.fetchall()]
    print("Tables:", tables)

    if 'sync_records' in tables:
        cur.execute("SELECT COUNT(*) FROM sync_records;")
        print("Total sync_records:", cur.fetchone()[0])

        # Search for 18.6
        print("\n--- Searching for weight 18.6 ---")
        cur.execute("SELECT * FROM sync_records WHERE payload LIKE '%18.6%';")
        for r in cur.fetchall():
            d = dict(zip([col[0] for col in cur.description], r))
            try:
                p = json.loads(d['payload'])
                print(f"ID: {d['id']} | Ref: {d['reference_no']} | Date: {p.get('transdate')} | Session: {p.get('session')} | Farmer: {p.get('farmer_id')} ({p.get('farmer_name')}) | Weight: {p.get('weight')}")
            except:
                print(f"ID: {d['id']} | Ref: {d['reference_no']} | Payload: {d['payload'][:100]}")

        # Search for M03673
        print("\n--- Searching for M03673 ---")
        cur.execute("SELECT * FROM sync_records WHERE payload LIKE '%M03673%';")
        for r in cur.fetchall():
            d = dict(zip([col[0] for col in cur.description], r))
            try:
                p = json.loads(d['payload'])
                print(f"ID: {d['id']} | Ref: {d['reference_no']} | Date: {p.get('transdate')} | Session: {p.get('session')} | Farmer: {p.get('farmer_id')} ({p.get('farmer_name')}) | Weight: {p.get('weight')}")
            except:
                print(f"ID: {d['id']} | Ref: {d['reference_no']}")

        # Search for Oct 9 or earlier (< 2026-10-09)
        print("\n--- Searching for records on Oct 9 or earlier ---")
        cur.execute("SELECT * FROM sync_records WHERE payload LIKE '%2026-10-09%' OR payload LIKE '%2026-10-08%' OR payload LIKE '%2026-10-07%' OR payload LIKE '%2026-10-06%' OR payload LIKE '%2026-10-05%';")
        rows = cur.fetchall()
        print(f"Records found for Oct 5-9: {len(rows)}")
        for r in rows[:15]:
            d = dict(zip([col[0] for col in cur.description], r))
            try:
                p = json.loads(d['payload'])
                print(f"ID: {d['id']} | Ref: {d['reference_no']} | Date: {p.get('transdate')} | Session: {p.get('session')} | Farmer: {p.get('farmer_id')} ({p.get('farmer_name')}) | Weight: {p.get('weight')}")
            except:
                pass

    conn.close()
except Exception as e:
    print("Error opening encrypted DB:", e)
