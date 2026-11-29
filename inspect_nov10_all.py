import sqlite3

conn = sqlite3.connect("delicoop101_database_CA02")
cursor = conn.cursor()

cursor.execute("SELECT id, transrefno, memberno, clerk, weight, transdate, transtime, UploadRefno FROM em_transaction WHERE transdate = '2026-11-10' ORDER BY id")
rows = cursor.fetchall()
for r in rows:
    print(r)

conn.close()
