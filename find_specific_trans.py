import sqlite3

conn = sqlite3.connect("delicoop101_database_CA02")
cursor = conn.cursor()

print("--- Searching by Uploadrefno 'CA02100003517' ---")
cursor.execute("SELECT * FROM em_transaction WHERE Uploadrefno = 'CA02100003517'")
for row in cursor.fetchall():
    print(row)

print("\n--- Searching by memberno 'M05115' on 2026-11-10 ---")
cursor.execute("SELECT * FROM em_transaction WHERE memberno = 'M05115' AND transdate = '2026-11-10'")
for row in cursor.fetchall():
    print(row)

print("\n--- Searching by memberno 'M05115' generally ---")
cursor.execute("SELECT id, transrefno, memberno, clerk, weight, transdate, transtime, Uploadrefno FROM em_transaction WHERE memberno = 'M05115' ORDER BY transdate DESC, transtime DESC")
rows = cursor.fetchall()
for r in rows:
    print(r)

conn.close()
