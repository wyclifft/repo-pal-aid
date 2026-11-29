import sqlite3
import json

conn = sqlite3.connect("delicoop101_database_CA02")
cursor = conn.cursor()

cursor.execute("SELECT id, transrefno, memberno, clerk, weight, transdate, transtime, Uploadrefno FROM em_transaction WHERE transdate = '2026-11-10' ORDER BY id")
rows = cursor.fetchall()
print(f"Total transactions on 2026-11-10: {len(rows)}")
for r in rows:
    print(r)

print("\n--- Searching for PAULINA or M05115 in em_transaction ---")
cursor.execute("SELECT id, transrefno, memberno, clerk, weight, transdate, transtime, Uploadrefno FROM em_transaction WHERE memberno = 'M05115' OR clerk LIKE '%Brendah%' ORDER BY id")
rows2 = cursor.fetchall()
for r in rows2:
    print(r)

conn.close()
