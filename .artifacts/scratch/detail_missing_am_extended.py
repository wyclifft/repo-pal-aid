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

# Missing farmers on Oct 9 AM
missing_oct9_am = []

for fid, sess in farmer_sessions.items():
    if 'AM' in sess:
        if '2026-10-09' not in farmer_am_weights[fid]:
            # Extended window
            w_oct6 = farmer_am_weights[fid].get('2026-10-06')
            w_oct7 = farmer_am_weights[fid].get('2026-10-07')
            w_oct8 = farmer_am_weights[fid].get('2026-10-08')
            w_oct10 = farmer_am_weights[fid].get('2026-10-10')
            w_oct11 = farmer_am_weights[fid].get('2026-10-11')
            w_oct12 = farmer_am_weights[fid].get('2026-10-12')

            # Calculate average from available days in window
            window_weights = [w for w in [w_oct6, w_oct7, w_oct8, w_oct10, w_oct11, w_oct12] if w is not None]
            all_am = farmer_all_am_weights[fid]

            if fid == 'M03673':
                est_weight = 18.6
            elif window_weights:
                est_weight = round(sum(window_weights) / len(window_weights), 1)
            elif all_am:
                est_weight = round(sum(all_am) / len(all_am), 1)
            else:
                est_weight = 0.0

            fname = farmer_names.get(fid, 'Unknown')
            missing_oct9_am.append({
                'fid': fid,
                'fname': fname,
                'w6': w_oct6,
                'w7': w_oct7,
                'w8': w_oct8,
                'w10': w_oct10,
                'w11': w_oct11,
                'w12': w_oct12,
                'est_weight': est_weight
            })

missing_oct9_am.sort(key=lambda x: x['est_weight'], reverse=True)

total_est_weight = sum(x['est_weight'] for x in missing_oct9_am)

def fmt(v):
    return f"{v:.1f}" if v is not None else "-"

print(f"=== EXTENDED WINDOW AM WEIGHT AUDIT (OCT 6 TO OCT 12) ===")
print(f"{'No.':<3} | {'Farmer ID':<8} | {'Farmer Name':<28} | {'Oct 6':<5} | {'Oct 7':<5} | {'Oct 8':<5} | {'Oct 10':<6} | {'Oct 11':<6} | {'Oct 12':<6} | {'RECOMMENDED OCT 9 AM':<18}")
print("-" * 115)

for idx, item in enumerate(missing_oct9_am, 1):
    note = " (EXACT RECEIPT)" if item['fid'] == 'M03673' else ""
    print(f"{idx:<3} | #{item['fid']:<7} | {item['fname']:<28} | {fmt(item['w6']):>5} | {fmt(item['w7']):>5} | {fmt(item['w8']):>5} | {fmt(item['w10']):>6} | {fmt(item['w11']):>6} | {fmt(item['w12']):>6} | {item['est_weight']:>5.1f} KGS{note}")

print("-" * 115)
print(f"TOTAL ESTIMATED OCT 9 AM GAP WEIGHT: {total_est_weight:.1f} KGS across {len(missing_oct9_am)} farmers")

# Save as CSV file
with open("oct9_am_extended_window.csv", "w", encoding='utf-8') as f:
    f.write("Farmer_ID,Farmer_Name,Oct_6_AM,Oct_7_AM,Oct_8_AM,Oct_10_AM,Oct_11_AM,Oct_12_AM,Recommended_Oct_9_AM_Weight\n")
    for item in missing_oct9_am:
        f.write(f'"{item["fid"]}","{item["fname"]}",{fmt(item["w6"])},{fmt(item["w7"])},{fmt(item["w8"])},{fmt(item["w10"])},{fmt(item["w11"])},{fmt(item["w12"])},{item["est_weight"]}\n')

print("\nSaved extended window report to: oct9_am_extended_window.csv")
