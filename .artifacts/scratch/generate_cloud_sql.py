import sqlite3
import csv
import json
import os

csv_path = r"C:\Users\wycli\OneDrive\Documents\38a7978a6186fd17ee63444a653222373e6e6aac07c57d02daa07eedbeae7a05.csv"
db_path = "delicoop101_database_unified.db"
output_sql_path = "cloud_insert_missing_232.sql"

print(f"Reading Cloud CSV: {csv_path}")
csv_transrefnos = set()
if os.path.exists(csv_path):
    with open(csv_path, mode='r', encoding='utf-8', errors='ignore') as f:
        reader = csv.DictReader(f)
        for row in reader:
            t_ref = row.get('transrefno', '').strip()
            if t_ref:
                csv_transrefnos.add(t_ref)

conn = sqlite3.connect(db_path)
conn.row_factory = sqlite3.Row
cur = conn.cursor()
cur.execute("SELECT * FROM sync_records;")
db_rows = cur.fetchall()

missing_records = []
for r in db_rows:
    d = dict(r)
    ref = d['reference_no'].strip()
    if ref not in csv_transrefnos:
        missing_records.append(d)

conn.close()

# Generate SQL insert script targeting `transactions` table
sql_lines = [
    "-- SQL Insert Script for 232 Missing Records",
    "-- Target table: transactions",
    "-- Includes safety check to prevent duplicates",
    ""
]

for rec in missing_records:
    try:
        p = json.loads(rec['payload'])
        transrefno = rec['reference_no']
        userId = p.get('user_id', '').strip()
        clerk = p.get('clerk_name', '').strip()
        deviceserial = rec.get('device_fingerprint', '')[:30]
        memberno = p.get('farmer_id', '')
        route = p.get('route', '')
        weight = float(p.get('weight', 0.0))
        session = p.get('session', '')
        transdate = p.get('transdate', '')
        transtime = p.get('collection_date', '')[:19]
        CAN = p.get('product_code', 'S001')
        Transtype = int(p.get('transtype', 1))
        Uploadrefno = p.get('uploadrefno', '')
        processed = 1
        uploaded = 1
        ccode = p.get('ccode', '')
        ivat = float(p.get('ivat', 0.0))
        iprice = float(p.get('iprice', 0.0))
        amount = float(p.get('amount', 0.0))
        icode = p.get('product_code', 'S001')
        cowname = p.get('cowname', '')
        cowbreed = p.get('cowbreed', '')
        noofcalfs = int(p.get('noofcalfs', 0))
        aibreed = p.get('aibreed', '')
        milk_session_id = p.get('milk_session_id', '')
        time_val = rec['created_at']
        c_route = p.get('memberRoute', route)
        capType = int(p.get('multOpt', 1))
        onlineMode = 1

        sql = f"""INSERT INTO transactions (transrefno, userId, clerk, deviceserial, memberno, route, weight, session, transdate, transtime, CAN, Transtype, Uploadrefno, processed, uploaded, ccode, ivat, iprice, amount, icode, cowname, cowbreed, noofcalfs, aibreed, milk_session_id, time, c_route, capType, onlineMode)
SELECT '{transrefno}', '{userId}', '{clerk}', '{deviceserial}', '{memberno}', '{route}', {weight}, '{session}', '{transdate}', '{transtime}', '{CAN}', {Transtype}, '{Uploadrefno}', {processed}, {uploaded}, '{ccode}', {ivat}, {iprice}, {amount}, '{icode}', '{cowname}', '{cowbreed}', {noofcalfs}, '{aibreed}', '{milk_session_id}', {time_val}, '{c_route}', {capType}, {onlineMode}
WHERE NOT EXISTS (SELECT 1 FROM transactions WHERE transrefno = '{transrefno}');"""
        sql_lines.append(sql)
    except Exception as e:
        print(f"Error generating SQL for ref {rec.get('reference_no')}: {e}")

with open(output_sql_path, 'w', encoding='utf-8') as sf:
    sf.write("\n".join(sql_lines))

print(f"Updated SQL script targeting `transactions` at: {output_sql_path}")
