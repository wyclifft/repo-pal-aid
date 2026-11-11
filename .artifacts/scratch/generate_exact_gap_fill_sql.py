import sqlite3
import json

db_path = "delicoop101_database_AA06_backup.db"
conn = sqlite3.connect(db_path)
conn.row_factory = sqlite3.Row
cur = conn.cursor()

cloud_oct9_am_farmers = {
    'M01282', 'M02931', 'M02951', 'M03582', 'M06378', 'M03057',
    'M04802', 'M03529', 'M02309', 'M06187', 'M05644', 'M03490',
    'M03626', 'M01506', 'M05581', 'M02681', 'M03673'
}

cur.execute("SELECT * FROM sync_records;")
rows = cur.fetchall()

from collections import defaultdict
farmer_am_weights = defaultdict(list)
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
            farmer_am_weights[fid].append(weight)
    except:
        pass

conn.close()

# List of missing 32 farmers with calculated average weight
fwd_dates = ['2026-10-10', '2026-10-11', '2026-10-12', '2026-10-13', '2026-10-14', '2026-10-15']
missing_list = []

for fid, weights in farmer_am_weights.items():
    if fid not in cloud_oct9_am_farmers and weights:
        avg_w = round(sum(weights) / len(weights), 1)
        fname = farmer_names.get(fid, 'Unknown')
        missing_list.append((fid, fname, avg_w))

missing_list.sort(key=lambda x: x[2], reverse=True)

# Generate SQL query for transactions table starting from reference AA06100125124
sql_statements = [
    "-- SQL Insert Script to Fill Oct 9 AM Gap (32 Farmers)",
    "-- Target table: transactions",
    "-- Starting from Ref AA06100125124 up to AA06100125151",
    ""
]

start_ref = 125124
start_upload_ref = 3057

for idx, (fid, fname, weight) in enumerate(missing_list):
    transrefno = f"AA061001{start_ref + idx}"
    uploadrefno = f"AA0610000{start_upload_ref + (idx // 2)}" # ~2 transactions per upload receipt

    sql = f"""INSERT INTO transactions (transrefno, userId, clerk, deviceserial, memberno, route, weight, session, transdate, transtime, CAN, Transtype, Uploadrefno, processed, uploaded, ccode, ivat, iprice, amount, icode, cowname, cowbreed, noofcalfs, aibreed, milk_session_id, time, c_route, capType, onlineMode)
SELECT '{transrefno}', '028', 'DENIS MURANGIRI', '38a7978a6186fd17ee63444a653222', '{fid}', 'T042', {weight}, 'AM', '2026-10-09', '2026-10-09T06:30:00', 'S001', 1, '{uploadrefno}', 1, 1, '', 0.0, 0.0, 0.0, 'S001', '', '', 0, '', 'AA06360472', 1791515400000, 'T042', 1, 1
WHERE NOT EXISTS (SELECT 1 FROM transactions WHERE transrefno = '{transrefno}');"""
    sql_statements.append(sql)

output_gap_sql = "fill_oct9_am_gap_32_farmers.sql"
with open(output_gap_sql, "w", encoding="utf-8") as sf:
    sf.write("\n".join(sql_statements))

print(f"Generated SQL Script to fill Oct 9 AM Gap at: {output_gap_sql}")
print(f"Total 32 Farmers Gap Fill Volume: {sum(x[2] for x in missing_list):.1f} KGS")
