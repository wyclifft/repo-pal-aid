import sqlite3

db_path = "delicoop101_database_AH04_backup.db"
conn = sqlite3.connect(db_path)
conn.row_factory = sqlite3.Row
cursor = conn.cursor()

cursor.execute("SELECT name FROM sqlite_master WHERE type='table';")
tables = [row[0] for row in cursor.fetchall()]

for table in tables:
    if table in ['sqlite_master', 'sqlite_sequence', 'android_metadata', 'room_master_table', 'app_logs', 'sync_records']:
        continue
    try:
        cursor.execute(f"PRAGMA table_info({table});")
        cols = [col[1] for col in cursor.fetchall()]

        for col in cols:
            cursor.execute(f"SELECT * FROM {table} WHERE CAST({col} AS TEXT) LIKE '%M03673%' OR CAST({col} AS TEXT) LIKE '%18.6%';")
            rows = cursor.fetchall()
            if rows:
                print(f"\nTable: {table}, Column: {col}")
                for r in rows:
                    print(dict(r))
    except Exception as e:
        print(f"Error checking {table}: {e}")

conn.close()
