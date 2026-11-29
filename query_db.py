import sqlite3

def inspect_db(db_path):
    print(f"=== Inspecting {db_path} ===")
    conn = sqlite3.connect(db_path)
    cursor = conn.cursor()

    # Get all tables
    cursor.execute("SELECT name FROM sqlite_master WHERE type='table';")
    tables = cursor.fetchall()
    print("Tables:", [t[0] for t in tables])

    for table in tables:
        t_name = table[0]
        if t_name.startswith('sqlite_'):
            continue
        try:
            cursor.execute(f"PRAGMA table_info({t_name})")
            columns = [col[1] for col in cursor.fetchall()]

            # Check if any column or row matches our search terms
            cursor.execute(f"SELECT * FROM {t_name}")
            rows = cursor.fetchall()
            for row in rows:
                row_str = str(row)
                if 'CA02100003517' in row_str or 'M05115' in row_str or 'PAULINA' in row_str:
                    print(f"\n[FOUND in table {t_name}]")
                    print("Columns:", columns)
                    print("Row:", row)
        except Exception as e:
            print(f"Error querying table {t_name}: {e}")

    conn.close()

inspect_db("delicoop101_database_CA02")
inspect_db("delicoop101_database")
