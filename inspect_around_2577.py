import sqlite3

conn = sqlite3.connect("delicoop101_database_CA02")
cursor = conn.cursor()

cursor.execute("SELECT id, transrefno, memberno, clerk, weight, transdate, transtime, Uploadrefno FROM em_transaction WHERE id BETWEEN 2570 AND 2585 ORDER BY id")
for r in cursor.fetchall():
    print(r)

conn.close()
