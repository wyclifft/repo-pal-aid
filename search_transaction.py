import sqlite3
import json

conn = sqlite3.connect("delicoop101_database_CA02")
cursor = conn.cursor()

cursor.execute("SELECT name FROM sqlite_master WHERE type='table';")
tables = [t[0] for t in cursor.fetchall()]

for table in tables:
    if table.startswith('sqlite_'):
        continue
    try:
        cursor.execute(f"SELECT * FROM {table}")
        rows = cursor.fetchall()
        # get column names
        cursor.execute(f"PRAGMA table_info({table})")
        cols = [c[1] for c in cursor.fetchall()]

        for row in rows:
            row_dict = dict(zip(cols, row))
            row_str = str(row_dict)
            if 'CA02100003517' in row_str or 'M05115' in row_str:
                print(f"=== Table: {table} ===")
                for k, v in row_dict.items():
                    print(f"  {k}: {v}")
                print("-" * 40)
    except Exception as e:
        pass

conn.close()
