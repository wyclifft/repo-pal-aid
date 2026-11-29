import os
import sqlite3
import glob

print("=== DEEP SEARCH FOR CA02100010859, C004, AND 2026-09-14 ===")

db_paths = glob.glob(r"C:\Users\wycli\OneDrive\**\*.db", recursive=True) + \
           glob.glob(r"C:\Users\wycli\OneDrive\**\*.sql", recursive=True) + \
           glob.glob(r"C:\Users\wycli\OneDrive\**\*.txt", recursive=True) + \
           glob.glob(r"C:\Users\wycli\OneDrive\**\*.log", recursive=True) + \
           glob.glob(r"C:\Users\wycli\**\*.db", recursive=True)

print(f"Found {len(db_paths)} files to inspect.")

found_any = False
for path in db_paths:
    if not os.path.isfile(path) or os.path.getsize(path) == 0:
        continue

    # Try text search first
    try:
        with open(path, 'r', encoding='utf-8', errors='ignore') as f:
            content = f.read()
            if "CA02100010859" in content or "CA0210001085" in content or "C004" in content:
                print(f"[TEXT MATCH] Found in: {path}")
                for line in content.splitlines():
                    if "CA02100010859" in line or "CA0210001085" in line or ("C004" in line and "transactions" in line):
                        print(f"   --> {line[:200]}")
                found_any = True
    except Exception as e:
        pass

    # Try SQLite query
    if path.endswith('.db') or path.endswith('.sqlite'):
        try:
            conn = sqlite3.connect(path)
            conn.row_factory = sqlite3.Row
            cur = conn.cursor()
            cur.execute("SELECT name FROM sqlite_master WHERE type='table';")
            tables = [r[0] for r in cur.fetchall()]
            for t in tables:
                if t in ['sqlite_master', 'sqlite_sequence', 'room_master_table', 'android_metadata']:
                    continue
                try:
                    cur.execute(f"PRAGMA table_info({t});")
                    cols = [c[1] for c in cur.fetchall()]
                    # Search specifically by transrefno or ccode or transdate
                    query = f"SELECT * FROM {t} WHERE " + " OR ".join([f"CAST({c} AS TEXT) LIKE '%CA02100010859%'" for c in cols])
                    cur.execute(query)
                    rows = cur.fetchall()
                    if rows:
                        print(f"[SQLITE MATCH] File: {path} | Table: {t}")
                        for r in rows:
                            print(dict(r))
                        found_any = True
                except Exception as e:
                    pass
            conn.close()
        except Exception as e:
            pass

if not found_any:
    print("No direct match for CA02100010859 found in scanned files.")
