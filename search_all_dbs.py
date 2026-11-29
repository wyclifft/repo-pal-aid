import sqlite3
import os

dbs = ['delicoop101_database', 'delicoop101_database_AH04', 'delicoop101_database_CA02', 'password.db']

for db in dbs:
    if not os.path.exists(db):
        continue
    print(f"\n==================== Database: {db} ====================")
    try:
        conn = sqlite3.connect(db)
        cursor = conn.cursor()
        cursor.execute("SELECT name FROM sqlite_master WHERE type='table';")
        tables = [t[0] for t in cursor.fetchall()]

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
                    if 'CA02100014281' in row_str or 'CA02100003517' in row_str or 'M05115' in row_str:
                        print(f"[{table}] matches:")
                        for k, v in row_dict.items():
                            print(f"  {k}: {v}")
            except Exception as e:
                pass
        conn.close()
    except Exception as e:
        print(f"Error opening {db}: {e}")
