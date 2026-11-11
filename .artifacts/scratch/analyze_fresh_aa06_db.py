import sqlite3
import json
import os
from collections import defaultdict

db_path = "delicoop101_database_AA06_backup.db"

print(f"Opening fresh AA06 Backup DB: {db_path} (Size: {os.path.getsize(db_path)} bytes)")

conn = sqlite3.connect(db_path)
conn.row_factory = sqlite3.Row
cur = conn.cursor()

cur.execute("SELECT name FROM sqlite_master WHERE type='table';")
tables = [r[0] for r in cur.fetchall()]
print("Tables in fresh DB:", tables)

cur.execute("SELECT COUNT(*) FROM sync_records;")
print(f"Total sync_records in fresh DB: {cur.fetchone()[0]}")

cur.execute("SELECT MIN(json_extract(payload, '$.transdate')), MAX(json_extract(payload, '$.transdate')) FROM sync_records;")
min_date, max_date = cur.fetchone()
print(f"Date range in fresh DB: {min_date} to {max_date}")

# The 17 farmers ALREADY in the cloud for Oct 9 AM
cloud_oct9_am_farmers = {
    'M01282', 'M02931', 'M02951', 'M03582', 'M06378', 'M03057',
    'M04802', 'M03529', 'M02309', 'M06187', 'M05644', 'M03490',
    'M03626', 'M01506', 'M05581', 'M02681', 'M03673'
}

cur.execute("SELECT * FROM sync_records;")
rows = cur.fetchall()

farmer_am_weights = defaultdict(dict)
farmer_all_am_weights = defaultdict(list)
farmer_names = {}

for r in rows:
    try:
        p = json.loads(r['payload'])
        fid = p.get('farmer_id', '').strip()
        fname = p.get('farmer_name', '').strip()
        session = p.get('session', '').strip().upper()
        transdate = p.get('transdate', '').strip()
        weight = float(p.get('weight', 0.0))

        if not fid or not transdate:
            continue

        if fname:
            farmer_names[fid] = fname

        if session == 'AM':
            farmer_am_weights[fid][transdate] = weight
            farmer_all_am_weights[fid].append(weight)
    except:
        pass

conn.close()

# 6 days backward: Oct 3, 4, 5, 6, 7, 8
# 6 days forward: Oct 10, 11, 12, 13, 14, 15
back_dates = ['2026-10-03', '2026-10-04', '2026-10-05', '2026-10-06', '2026-10-07', '2026-10-08']
fwd_dates = ['2026-10-10', '2026-10-11', '2026-10-12', '2026-10-13', '2026-10-14', '2026-10-15']
window_dates = back_dates + fwd_dates

active_am_farmers = set()
for fid, dates_dict in farmer_am_weights.items():
    if any(d in dates_dict for d in window_dates):
        if fid not in cloud_oct9_am_farmers:
            active_am_farmers.add(fid)

print(f"\nTotal Active AM Farmers in 12-day window (EXCLUDING 17 cloud farmers): {len(active_am_farmers)}")

missing_results = []
for fid in active_am_farmers:
    fname = farmer_names.get(fid, 'Unknown')
    b_weights = [farmer_am_weights[fid][d] for d in back_dates if d in farmer_am_weights[fid]]
    f_weights = [farmer_am_weights[fid][d] for d in fwd_dates if d in farmer_am_weights[fid]]

    all_window_weights = b_weights + f_weights
    avg_weight = sum(all_window_weights) / len(all_window_weights) if all_window_weights else 0.0

    missing_results.append({
        'fid': fid,
        'fname': fname,
        'b_count': len(b_weights),
        'f_count': len(f_weights),
        'avg_weight': round(avg_weight, 1)
    })

missing_results.sort(key=lambda x: x['avg_weight'], reverse=True)

print(f"\n=== MISSING AM FARMERS FOR OCT 9 GAP (EXCLUDING CLOUD 17) ===")
print(f"{'No.':<3} | {'Farmer ID':<8} | {'Farmer Name':<30} | {'Backward (6d)':<13} | {'Forward (6d)':<12} | {'RECOMMENDED OCT 9 AM':<20}")
print("-" * 95)

for idx, item in enumerate(missing_results, 1):
    print(f"{idx:<3} | #{item['fid']:<7} | {item['fname']:<30} | {item['b_count']:>2d} days logged | {item['f_count']:>2d} days logged | {item['avg_weight']:>5.1f} KGS")

# Save as CSV
with open("missing_oct9_am_excluding_cloud17.csv", "w", encoding="utf-8") as f:
    f.write("Farmer_ID,Farmer_Name,Days_Active_Before,Days_Active_After,Recommended_Oct_9_AM_Weight_KGS\n")
    for item in missing_results:
        f.write(f'"{item["fid"]}","{item["fname"]}",{item["b_count"]},{item["f_count"]},{item["avg_weight"]}\n')

print(f"\nSaved report to: missing_oct9_am_excluding_cloud17.csv")
