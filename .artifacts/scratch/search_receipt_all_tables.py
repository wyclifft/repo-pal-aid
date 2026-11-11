import sqlite3

db_ah04 = "delicoop101_database_AH04_backup.db"
db_aa06 = r"C:\Users\wycli\OneDrive\Documents\delicoop101_database_AA06.db"

def search_receipt(path, name):
    print(f"\n--- Searching receipt details in {name} ---")
    conn = sqlite3.connect(path)
    conn.row_factory = sqlite3.Row
    cur = conn.cursor()

    cur.execute("SELECT name FROM sqlite_master WHERE type='table';")
    tables = [row[0] for row in cur.fetchall()]

    for table in tables:
        try:
            cur.execute(f"PRAGMA table_info({table});")
            cols = [col[1] for col in cur.fetchall()]
            for col in cols:
                cur.execute(f"SELECT * FROM {table} WHERE CAST({col} AS TEXT) LIKE '%AA06100125152%' OR CAST({col} AS TEXT) LIKE '%AA06100003074%' OR (CAST({col} AS TEXT) LIKE '%18.6%' AND CAST({col} AS TEXT) LIKE '%M03673%');")
                rows = cur.fetchall()
                if rows:
                    print(f"Found in table '{table}', column '{col}':")
                    for r in rows:
                        print(dict(r))
        except Exception as e:
            pass
    conn.close()

search_receipt(db_ah04, "AH04 Backup")
search_receipt(db_aa06, "AA06 DB")
