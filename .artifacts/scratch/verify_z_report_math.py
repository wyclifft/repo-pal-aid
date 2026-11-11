import sqlite3
import json

db_path = "delicoop101_database_unified.db"
conn = sqlite3.connect(db_path)
conn.row_factory = sqlite3.Row
cur = conn.cursor()

# Get the 24 Oct 9 AM transactions currently in the DB
cur.execute("SELECT * FROM sync_records WHERE json_extract(payload, '$.transdate') = '2026-10-09' AND json_extract(payload, '$.session') = 'AM' ORDER BY id ASC;")
oct9_am_recs = cur.fetchall()

print(f"Total Oct 9 AM in Unified DB: {len(oct9_am_recs)}")
if oct9_am_recs:
    first_ref = oct9_am_recs[0]['reference_no']
    last_saved_ref = oct9_am_recs[-1]['reference_no']
    print(f"First Oct 9 AM Ref: {first_ref} (Tx #1)")
    print(f"Last Saved Oct 9 AM Ref in DB: {last_saved_ref} (Tx #24)")

    # Calculate expected ending reference if Z-report says 43 transactions
    # If Tx #1 is AA06100125100, then Tx #43 is AA06100125142 or AA06100125152
    prefix = first_ref[:9] # e.g. AA0610012
    first_num = int(first_ref[9:]) # 5100
    expected_43rd_num = first_num + 43 - 1
    expected_43rd_ref = f"{prefix}{expected_43rd_num}"

    print(f"Expected 43rd transaction reference on Z-Report: {expected_43rd_ref}")

conn.close()
