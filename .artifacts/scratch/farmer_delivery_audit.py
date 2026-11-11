import sqlite3
import json
from collections import defaultdict, Counter

db_path = "delicoop101_database_unified.db"

conn = sqlite3.connect(db_path)
conn.row_factory = sqlite3.Row
cur = conn.cursor()

cur.execute("SELECT * FROM sync_records;")
rows = cur.fetchall()

# Data structures for analysis
farmer_names = {}
farmer_sessions = defaultdict(set)
farmer_dates = defaultdict(set)
farmer_date_sessions = defaultdict(lambda: defaultdict(set))
farmer_total_weights = defaultdict(float)
farmer_total_collections = defaultdict(int)

date_farmer_counts = defaultdict(set)
date_session_counts = defaultdict(lambda: defaultdict(int))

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
        date_session_counts[transdate][session] += 1

    except Exception as e:
        pass

conn.close()

print(f"=== GENERAL OVERVIEW ===")
print(f"Total Unique Farmers in DB: {len(farmer_names)}")
print(f"Total Collections Logged: {len(rows)}")

# Classify delivery types
am_only = []
pm_only = []
both_sessions = []

for fid, sess in farmer_sessions.items():
    if sess == {'AM'}:
        am_only.append(fid)
    elif sess == {'PM'}:
        pm_only.append(fid)
    else:
        both_sessions.append(fid)

print(f"\n=== FARMER DELIVERY PATTERN BREAKDOWN ===")
print(f"• AM-Only Suppliers: {len(am_only)} ({len(am_only)/len(farmer_names)*100:.1f}%)")
print(f"• PM-Only Suppliers: {len(pm_only)} ({len(pm_only)/len(farmer_names)*100:.1f}%)")
print(f"• Both AM & PM Suppliers: {len(both_sessions)} ({len(both_sessions)/len(farmer_names)*100:.1f}%)")

# Check active October farmers
oct_dates = ['2026-10-05', '2026-10-06', '2026-10-07', '2026-10-08', '2026-10-09', '2026-10-10', '2026-10-11', '2026-10-12']
oct_farmers = set()
for d in oct_dates:
    oct_farmers.update(date_farmer_counts[d])

print(f"\n=== DAILY FARMER PARTICIPATION (OCT 5 - OCT 12) ===")
for d in sorted(oct_dates):
    am_c = date_session_counts[d]['AM']
    pm_c = date_session_counts[d]['PM']
    print(f"Date {d}: {len(date_farmer_counts[d])} unique farmers | AM tx: {am_c}, PM tx: {pm_c}")

# Identify missing farmers on Oct 7, Oct 8, Oct 9
missing_oct7 = []
missing_oct8 = []
missing_oct9_am = []

for fid in oct_farmers:
    fname = farmer_names.get(fid, 'Unknown')
    p_type = 'AM-Only' if fid in am_only else ('PM-Only' if fid in pm_only else 'Both AM/PM')

    # Oct 7 check
    if '2026-10-07' not in farmer_dates[fid]:
        missing_oct7.append((fid, fname, p_type))

    # Oct 8 check
    if '2026-10-08' not in farmer_dates[fid]:
        missing_oct8.append((fid, fname, p_type))

    # Oct 9 AM check
    if 'AM' not in farmer_date_sessions[fid]['2026-10-09']:
        # If farmer normally delivers AM
        if 'AM' in farmer_sessions[fid]:
            missing_oct9_am.append((fid, fname, p_type))

print(f"\n=== GAP AUDIT STATISTICS (OCT 7 - OCT 9) ===")
print(f"1. Farmers with NO delivery on Oct 7: {len(missing_oct7)}")
print(f"2. Farmers with NO delivery on Oct 8: {len(missing_oct8)}")
print(f"3. Regular AM farmers missing on Oct 9 AM: {len(missing_oct9_am)}")

# Output sample of missing farmers for Oct 9 AM gap
print(f"\n--- SAMPLE REGULAR AM FARMERS MISSING OCT 9 AM (GAP) ---")
for fid, fname, ptype in missing_oct9_am[:20]:
    avg_w = farmer_total_weights[fid] / farmer_total_collections[fid]
    print(f"Farmer: #{fid} - {fname} [{ptype}] | Avg Delivery: {avg_w:.1f} KGS")

