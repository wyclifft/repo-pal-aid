import sqlite3
import csv
import json
import os

csv_path = r"C:\Users\wycli\OneDrive\Documents\38a7978a6186fd17ee63444a653222373e6e6aac07c57d02daa07eedbeae7a05.csv"
db_path = "delicoop101_database_unified.db" # Use unified DB containing all 7670 records!

print(f"Reading Cloud CSV: {csv_path}")
csv_transrefnos = set()
csv_uploadrefnos = set()
csv_rows_by_transrefno = {}

if os.path.exists(csv_path):
    with open(csv_path, mode='r', encoding='utf-8', errors='ignore') as f:
        reader = csv.DictReader(f)
        for row in reader:
            t_ref = row.get('transrefno', '').strip()
            u_ref = row.get('Uploadrefno', '').strip()
            if t_ref:
                csv_transrefnos.add(t_ref)
                csv_rows_by_transrefno[t_ref] = row
            if u_ref:
                csv_uploadrefnos.add(u_ref)
    print(f"Cloud CSV unique transrefnos: {len(csv_transrefnos)}, uploadrefnos: {len(csv_uploadrefnos)}")
else:
    print("CSV not found!")

print(f"\nReading Unified Local DB: {db_path}")
conn = sqlite3.connect(db_path)
conn.row_factory = sqlite3.Row
cur = conn.cursor()

cur.execute("SELECT * FROM sync_records;")
db_rows = cur.fetchall()
db_records = {}
db_transrefnos = set()

for r in db_rows:
    d = dict(r)
    ref = d['reference_no'].strip()
    db_transrefnos.add(ref)
    try:
        p = json.loads(d['payload'])
        uploadref = p.get('uploadrefno', '').strip()
        if uploadref:
            csv_uploadrefnos_local = uploadref # just tracking
    except:
        pass
    db_records[ref] = d

conn.close()
print(f"Unified Local DB total records: {len(db_rows)}, Unique transrefnos: {len(db_transrefnos)}")

# Compare transrefnos
missing_in_cloud = db_transrefnos - csv_transrefnos
missing_in_local = csv_transrefnos - db_transrefnos

print(f"\n=== COMPARISON SUMMARY ===")
print(f"Records in Local DB but missing from Cloud CSV: {len(missing_in_cloud)}")
if missing_in_cloud:
    print("Sample missing in cloud:")
    for ref in list(missing_in_cloud)[:10]:
        rec = db_records.get(ref)
        if rec:
            p = json.loads(rec['payload'])
            print(f"  - Ref: {ref}, Date: {p.get('transdate')}, Farmer: {p.get('farmer_id')} ({p.get('farmer_name')}), Weight: {p.get('weight')}, Session: {p.get('session')}")

print(f"\nRecords in Cloud CSV but missing from Local DB: {len(missing_in_local)}")
if missing_in_local:
    print("Sample missing in local:")
    for ref in list(missing_in_local)[:10]:
        row = csv_rows_by_transrefno.get(ref, {})
        print(f"  - transrefno: {ref}, date: {row.get('transdate')}, memberno: {row.get('memberno')}, weight: {row.get('weight')}, session: {row.get('session')}")
