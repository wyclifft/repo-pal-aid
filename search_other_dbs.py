import sqlite3

for db_name in ['delicoop101_database_main', 'delicoop101_database_AH04']:
    print(f"\n=== Searching {db_name} ===")
    try:
        conn = sqlite3.connect(db_name)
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
                    if 'M05115' in row_str or 'PAULINA' in row_str or '03517' in row_str or '14281' in row_str:
                        print(f"Table {table}:")
                        for k, v in row_dict.items():
                            print(f"  {k}: {v}")
            except Exception as e:
                pass
        conn.close()
    except Exception as e:
        print(f"Error: {e}")
