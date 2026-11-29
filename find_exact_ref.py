import sqlite3

conn = sqlite3.connect("delicoop101_database_CA02")
cursor = conn.cursor()

cursor.execute("SELECT name FROM sqlite_master WHERE type='table';")
tables = [t[0] for t in cursor.fetchall()]

found = False
for table in tables:
    if table.startswith('sqlite_'):
        continue
    try:
        cursor.execute(f"PRAGMA table_info({table})")
        cols = [c[1] for c in cursor.fetchall()]

        cursor.execute(f"SELECT * FROM {table}")
        for row in cursor.fetchall():
            row_dict = dict(zip(cols, row))
            row_str = str(row_dict)
            if 'CA02100003517' in row_str:
                found = True
                print(f"=== Found in Table: {table} ===")
                for k, v in row_dict.items():
                    print(f"  {k}: {v}")
                print("=" * 50)
    except Exception as e:
        pass

if not found:
    print("Exact reference CA02100003517 not found in sync_records or other tables. Searching milk_transaction / store_transaction directly...")

conn.close()
