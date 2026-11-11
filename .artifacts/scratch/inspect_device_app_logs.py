import sqlite3

db_path = "delicoop101_database_AA06_backup.db"
conn = sqlite3.connect(db_path)
conn.row_factory = sqlite3.Row
cur = conn.cursor()

cur.execute("SELECT MIN(id), MAX(id), COUNT(*) FROM app_logs;")
min_id, max_id, count = cur.fetchone()
print(f"Device app_logs count: {count}, ID range: {min_id} to {max_id}")

cur.execute("SELECT * FROM app_logs ORDER BY id ASC LIMIT 10;")
print("\nEarliest 10 logs on device:")
for r in cur.fetchall():
    d = dict(r)
    print(f"ID: {d['id']} | Tag: {d['tag']} | Msg: {d['message']} | Extra: {d['extra_data']}")

cur.execute("SELECT * FROM app_logs WHERE extra_data LIKE '%AA06%' OR message LIKE '%AA06%' LIMIT 20;")
rows = cur.fetchall()
print(f"\nLogs matching AA06: {len(rows)}")
for r in rows:
    d = dict(r)
    print(f"ID: {d['id']} | Tag: {d['tag']} | Msg: {d['message']} | Extra: {d['extra_data']}")

conn.close()
