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

# Store AM weights per farmer per date: farmer_id -> transdate -> weight
farmer_am_weights = defaultdict(dict)
farmer_all_am_weights = defaultdict(list)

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

        if session == 'AM':
            farmer_am_weights[fid][transdate] = weight
            farmer_all_am_weights[fid].append(weight)

    except Exception as e:
        pass

conn.close()

oct_dates = ['2026-10-05', '2026-10-06', '2026-10-07', '2026-10-08', '2026-10-09', '2026-10-10', '2026-10-11', '2026-10-12']

# Identify the 48 missing farmers on Oct 9 AM
missing_oct9_am = []

for fid, sess in farmer_sessions.items():
    if 'AM' in sess:
        if '2026-10-09' not in farmer_am_weights[fid]:
            # Get weights on Oct 8 AM and Oct 10 AM if available
            w_oct8 = farmer_am_weights[fid].get('2026-10-08', None)
            w_oct10 = farmer_am_weights[fid].get('2026-10-10', None)

            # Calculate average AM weight
            all_am = farmer_all_am_weights[fid]
            avg_am = sum(all_am) / len(all_am) if all_am else 0.0

            # Override M03673 with exact receipt weight 18.6
            if fid == 'M03673':
                est_weight = 18.6
            elif w_oct8 is not None and w_oct10 is not None:
                est_weight = round((w_oct8 + w_oct10) / 2.0, 1)
            elif w_oct8 is not None:
                est_weight = round(w_oct8, 1)
            elif w_oct10 is not None:
                est_weight = round(w_oct10, 1)
            else:
                est_weight = round(avg_am, 1)

            fname = farmer_names.get(fid, 'Unknown')
            missing_oct9_am.append({
                'fid': fid,
                'fname': fname,
                'oct8_am': w_oct8,
                'oct10_am': w_oct10,
                'avg_am': round(avg_am, 1),
                'est_weight': est_weight
            })

missing_oct9_am.sort(key=lambda x: x['est_weight'], reverse=True)

total_est_weight = sum(x['est_weight'] for x in missing_oct9_am)

print(f"=== DETAILED AM WEIGHT BREAKDOWN FOR 48 MISSING OCT 9 AM FARMERS ===")
print(f"{'No.':<3} | {'Farmer ID':<8} | {'Farmer Name':<30} | {'Oct 8 AM':<8} | {'Oct 10 AM':<8} | {'Avg AM':<8} | {'RECOMMENDED OCT 9 AM':<20}")
print("-" * 105)

for idx, item in enumerate(missing_oct9_am, 1):
    w8_str = f"{item['oct8_am']:.1f} KGS" if item['oct8_am'] is not None else "N/A"
    w10_str = f"{item['oct10_am']:.1f} KGS" if item['oct10_am'] is not None else "N/A"
    note = " (EXACT RECEIPT)" if item['fid'] == 'M03673' else ""
    print(f"{idx:<3} | #{item['fid']:<7} | {item['fname']:<30} | {w8_str:<8} | {w10_str:<8} | {item['avg_am']:>5.1f} KGS | {item['est_weight']:>5.1f} KGS{note}")

print("-" * 105)
print(f"TOTAL ESTIMATED OCT 9 AM GAP WEIGHT: {total_est_weight:.1f} KGS across 48 farmers")

# Save as CSV file
with open("oct9_am_gap_fill_estimates.csv", "w", encoding='utf-8') as f:
    f.write("Farmer_ID,Farmer_Name,Oct_8_AM_Weight,Oct_10_AM_Weight,Historical_Avg_AM,Recommended_Oct_9_AM_Weight\n")
    for item in missing_oct9_am:
        w8 = item['oct8_am'] if item['oct8_am'] is not None else ""
        w10 = item['oct10_am'] if item['oct10_am'] is not None else ""
        f.write(f'"{item["fid"]}","{item["fname"]}",{w8},{w10},{item["avg_am"]},{item["est_weight"]}\n')

print("\nSaved detailed CSV report to: oct9_am_gap_fill_estimates.csv")
