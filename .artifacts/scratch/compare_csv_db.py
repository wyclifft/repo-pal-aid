import sqlite3
import csv
import json
import os

csv_path = r"C:\Users\wycli\OneDrive\Documents\38a7978a6186fd17ee63444a653222373e6e6aac07c57d02daa07eedbeae7a05.csv"
db_path = "delicoop101_database_AH04_backup.db" # or unified or AA06

print(f"Reading CSV: {csv_path}")
csv_refs = set()
csv_rows = []
if os.path.exists(csv_path):
    with open(csv_path, mode='r', encoding='utf-8', errors='ignore') as f:
        reader = csv.DictReader(f)
        for row in reader:
            # Check what columns exist in CSV
            # Usually reference_no, transrefno, uploadrefno, etc.
            ref = row.get('reference_no') or row.get('transrefno') or row.get('uploadrefno') or row.get('ref')
            if ref:
                csv_refs.add(ref.strip())
            csv_rows.append(row)
    print(f"Total rows in Cloud CSV: {len(csv_rows)}, Unique refs: {len(csv_refs)}")
    if csv_rows:
        print("CSV columns:", list(csv_rows[0].keys()))
else:
    print("CSV file not found!")

print(f"\nReading Local DB: {db_path}")
conn = sqlite3.connect(db_path)
conn.row_factory = sqlite3.Row
cur = conn.cursor()

cur.execute("SELECT * FROM sync_records;")
db_rows = cur.fetchall()
db_refs = set()
db_records = {}
for r in db_rows:
    d = dict(r)
    ref = d['reference_no']
    db_refs.add(ref.strip())
    try:
        p = json.loads(d['payload'])
        uploadref = p.get('uploadrefno', '').strip()
        if uploadref:
            db_refs.add(uploadref)
    except:
        pass
    db_records[ref.strip()] = d

conn.close()
print(f"Total records in Local DB: {len(db_rows)}, Unique local refs: {len(db_refs)}")

# Comparison
missing_in_csv = db_refs - csv_refs
missing_in_db = csv_refs - db_refs

print(f"\n--- Comparison Results ---")
print(f"Records in Local DB but missing from Cloud CSV: {len(missing_in_csv)}")
for ref in list(missing_in_csv)[:15]:
    rec = db_records.get(ref)
    if rec:
        p = json.loads(rec['payload'])
        print(f"  - Ref: {ref}, Date: {p.get('transdate')}, Farmer: {p.get('farmer_id')} ({p.get('farmer_name')}), Weight: {p.get('weight')}, Session: {p.get('session')}")
    else:
        print(f"  - Ref: {ref}")

print(f"\nRecords in Cloud CSV but missing from Local DB: {len(missing_in_db)}")
for ref in list(missing_in_db)[:15]:
    print(f"  - Ref: {ref}")
