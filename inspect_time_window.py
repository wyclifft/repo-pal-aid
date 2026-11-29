import sqlite3

conn = sqlite3.connect("delicoop101_database_CA02")
cursor = conn.cursor()

cursor.execute("SELECT id, transrefno, memberno, clerk, weight, transdate, transtime, Uploadrefno FROM em_transaction WHERE transdate = '2026-11-10' AND transtime BETWEEN '17:00:00' AND '17:30:00' ORDER BY transtime")
rows = cursor.fetchall()
for r in rows:
    print(r)

conn.close()
