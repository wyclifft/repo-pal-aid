import sqlite3
import glob

dbs = glob.glob("**/*.db", recursive=True) + glob.glob(".artifacts/**/*.db", recursive=True)
print("Found DB files:", dbs)

for db_path in set(dbs):
    print("\n=== Checking DB:", db_path)
    try:
        conn = sqlite3.connect(db_path)
        conn.row_factory = sqlite3.Row
        cur = conn.cursor()
        cur.execute("SELECT name FROM sqlite_master WHERE type='table' AND name='app_logs';")
        if not cur.fetchone():
            print("No app_logs table")
            conn.close()
            continue
        cur.execute("SELECT * FROM app_logs WHERE message LIKE '%printer%' OR message LIKE '%PosApi%' OR message LIKE '%available%' OR extra_data LIKE '%printer%' OR extra_data LIKE '%PosApi%' OR extra_data LIKE '%available%' OR tag LIKE '%printer%' OR tag LIKE '%PosApi%' LIMIT 50;")
        rows = cur.fetchall()
        print(f"Found {len(rows)} logs:")
        for r in rows:
            d = dict(r)
            print(f"[{d.get('created_at', d.get('id'))}] Tag: {d.get('tag')} | Msg: {d.get('message')} | Extra: {d.get('extra_data')}")
        conn.close()
    except Exception as e:
        print("Error:", e)
