import sqlite3
import json

conn = sqlite3.connect("delicoop101_database_CA02")
cursor = conn.cursor()

cursor.execute("SELECT id, reference_no, record_type, payload FROM sync_records WHERE payload LIKE '%03517%' OR payload LIKE '%M05115%'")
rows = cursor.fetchall()
for r in rows:
    print(f"ID: {r[0]}, Ref: {r[1]}, Type: {r[2]}")
    try:
        p = json.loads(r[3])
        print("  Payload JSON:")
        for k, v in p.items():
            print(f"    {k}: {v}")
    except:
        print("  Payload string:", r[3])
    print("-" * 40)

conn.close()
