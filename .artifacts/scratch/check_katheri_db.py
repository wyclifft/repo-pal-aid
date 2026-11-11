import sqlite3
import os
import json

db_path = r"C:\Users\wycli\OneDrive\Documents\KATHERI_AA06\delicoop101_database.db"
print(f"Checking file at: {db_path}")
print(f"File exists: {os.path.exists(db_path)}")
if os.path.exists(db_path):
    print(f"File size: {os.path.getsize(db_path)} bytes")

    try:
        conn = sqlite3.connect(db_path)
        cur = conn.cursor()
        cur.execute("SELECT name FROM sqlite_master WHERE type='table';")
        tables = [row[0] for row in cur.fetchall()]
        print("Tables (unencrypted):", tables)

        if 'sync_records' in tables:
            cur.execute("SELECT COUNT(*) FROM sync_records;")
            print("sync_records count:", cur.fetchone()[0])

            # Check dates / 18.6
            cur.execute("SELECT * FROM sync_records WHERE payload LIKE '%18.6%' OR payload LIKE '%2026-10-09%' OR payload LIKE '%2026-10-08%';")
            rows = cur.fetchall()
            print(f"Matching records for 18.6 or Oct 8/9: {len(rows)}")
            for r in rows[:5]:
                print(r)
        conn.close()
    except Exception as e:
        print("Error opening as standard SQLite:", e)

        # Check if sqlcipher is needed
        try:
            import pysqlcipher3.dbapi2 as sqlcipher
            conn = sqlcipher.connect(db_path)
            cur = conn.cursor()
            key = "78968fcdd3ec36b78cfc6c69b8a7839c831938cb09b3bd2704f151f5480d53ed"
            cur.execute(f"PRAGMA key = '{key}';")
            cur.execute("SELECT name FROM sqlite_master WHERE type='table';")
            tables = [row[0] for row in cur.fetchall()]
            print("Tables (SQLCipher):", tables)
            conn.close()
        except Exception as e2:
            print("Error opening with SQLCipher:", e2)
