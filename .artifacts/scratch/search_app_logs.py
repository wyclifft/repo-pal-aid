import sqlite3
from sqlcipher3 import dbapi2 as sqlcipher
import json

db_fresh = "delicoop101_database_AA06_backup.db"
db_ah04 = "delicoop101_database_AH04_backup.db"
db_katheri = r"C:\Users\wycli\OneDrive\Documents\KATHERI_AA06\delicoop101_database.db"
katheri_pass = "78968fcdd3ec36b78cfc6c69b8a7839c831938cb09b3bd2704f151f5480d53ed"

def search_logs(path, name, is_encrypted=False, password=None):
    print(f"\n==============================")
    print(f"Searching app_logs in {name}")
    print(f"==============================")
    try:
        if is_encrypted:
            conn = sqlcipher.connect(path)
            cur = conn.cursor()
            cur.execute(f"PRAGMA key='{password}';")
        else:
            conn = sqlite3.connect(path)
            conn.row_factory = sqlite3.Row
            cur = conn.cursor()

        cur.execute("SELECT name FROM sqlite_master WHERE type='table' AND name='app_logs';")
        if not cur.fetchone():
            print("No app_logs table found.")
            conn.close()
            return

        cur.execute("SELECT COUNT(*) FROM app_logs;")
        print(f"Total app_logs count: {cur.fetchone()[0]}")

        # Search for AA06100125124 or similar references in extra_data or message
        cur.execute("""
            SELECT * FROM app_logs
            WHERE extra_data LIKE '%AA06100125124%'
               OR extra_data LIKE '%AA06100125%'
               OR message LIKE '%AA06100125%'
               OR extra_data LIKE '%125124%'
               OR extra_data LIKE '%125125%'
               OR extra_data LIKE '%M03673%';
        """)
        rows = cur.fetchall()
        print(f"Matching logs found: {len(rows)}")
        for r in rows[:20]:
            if is_encrypted:
                d = dict(zip([col[0] for col in cur.description], r))
            else:
                d = dict(r)
            print(f"ID: {d.get('id')} | Tag: {d.get('tag')} | Msg: {d.get('message')} | Extra: {d.get('extra_data')}")

        conn.close()
    except Exception as e:
        print(f"Error searching {name}: {e}")

search_logs(db_fresh, "Fresh AA06 Device Backup DB")
search_logs(db_ah04, "AH04 Backup DB")
search_logs(db_katheri, "KATHERI Encrypted DB", is_encrypted=True, password=katheri_pass)
