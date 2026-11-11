import sqlite3
import json

unified_path = "delicoop101_database_unified.db"
conn = sqlite3.connect(unified_path)
conn.row_factory = sqlite3.Row
cur = conn.cursor()

# Count Oct 9 AM transactions
cur.execute("SELECT COUNT(*) FROM sync_records WHERE json_extract(payload, '$.transdate') = '2026-10-09' AND json_extract(payload, '$.session') = 'AM';")
oct9_am_count = cur.fetchone()[0]
print(f"Total October 9 AM transactions in Unified DB: {oct9_am_count}")

# List Oct 9 AM transactions range of references
cur.execute("SELECT reference_no, json_extract(payload, '$.farmer_id') as farmer, json_extract(payload, '$.weight') as weight FROM sync_records WHERE json_extract(payload, '$.transdate') = '2026-10-09' AND json_extract(payload, '$.session') = 'AM' ORDER BY id ASC;")
oct9_am_rows = cur.fetchall()
if oct9_am_rows:
    print(f"First Oct 9 AM Ref: {oct9_am_rows[0]['reference_no']}, Last Oct 9 AM Ref: {oct9_am_rows[-1]['reference_no']}")

conn.close()
