import sqlite3

conn = sqlite3.connect("delicoop101_database_CA02")
cursor = conn.cursor()

cursor.execute("SELECT id, transrefno, memberno, clerk, weight, transdate, transtime, Uploadrefno FROM em_transaction WHERE memberno = 'M05115' ORDER BY transdate, transtime")
rows = cursor.fetchall()
total = 0.0
for r in rows:
    w = float(r[4]) if r[4] != '' else 0.0
    total += w
    print(f"Date: {r[5]} {r[6]} | Weight: {w} | Cumulative: {total:.1f} | Ref: {r[1]} | UploadRef: {r[7]}")

conn.close()
