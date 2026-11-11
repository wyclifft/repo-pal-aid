import sqlite3
import json
from collections import defaultdict

db_path = "delicoop101_database_unified.db"
conn = sqlite3.connect(db_path)
conn.row_factory = sqlite3.Row
cur = conn.cursor()

cur.execute("SELECT * FROM sync_records;")
rows = cur.fetchall()

farmer_names = {}
farmer_sessions = defaultdict(set)
farmer_dates = defaultdict(set)
farmer_date_sessions = defaultdict(lambda: defaultdict(set))
farmer_total_weights = defaultdict(float)
farmer_total_collections = defaultdict(int)

date_farmer_counts = defaultdict(set)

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

        farmer_sessions[fid].add(session)
        farmer_dates[fid].add(transdate)
        farmer_date_sessions[fid][transdate].add(session)
        farmer_total_weights[fid] += weight
        farmer_total_collections[fid] += 1

        date_farmer_counts[transdate].add(fid)

    except Exception as e:
        pass

conn.close()

oct_dates = ['2026-10-05', '2026-10-06', '2026-10-07', '2026-10-08', '2026-10-09', '2026-10-10', '2026-10-11', '2026-10-12']
oct_farmers = set()
for d in oct_dates:
    oct_farmers.update(date_farmer_counts[d])

missing_oct9_am = []
for fid in oct_farmers:
    fname = farmer_names.get(fid, 'Unknown')
    # Check if farmer normally delivers in AM session (AM-only or Both)
    if 'AM' in farmer_sessions[fid]:
        # Check if missing on Oct 9 AM
        if 'AM' not in farmer_date_sessions[fid]['2026-10-09']:
            avg_w = farmer_total_weights[fid] / farmer_total_collections[fid]
            ptype = 'AM-Only' if farmer_sessions[fid] == {'AM'} else 'Both AM/PM'
            missing_oct9_am.append((fid, fname, ptype, round(avg_w, 1)))

missing_oct9_am.sort(key=lambda x: x[3], reverse=True) # sort by highest average delivery

print(f"=== FULL LIST OF 48 MISSING AM FARMERS ON OCT 9 (ORDERED BY HIGHEST SUPPLIER) ===")
for idx, (fid, fname, ptype, avg_w) in enumerate(missing_oct9_am, 1):
    print(f"{idx:2d}. #{fid:<7} | {fname:<30} | Type: {ptype:<11} | Avg Daily AM: {avg_w:>5.1f} KGS")

# Save as CSV for user
with open("missing_oct9_am_farmers.csv", "w") as f:
    f.write("Farmer_ID,Farmer_Name,Delivery_Type,Avg_Daily_Supply_KGS\n")
    for fid, fname, ptype, avg_w in missing_oct9_am:
        f.write(f'"{fid}","{fname}","{ptype}",{avg_w}\n')

print("\nSaved full report to missing_oct9_am_farmers.csv")
