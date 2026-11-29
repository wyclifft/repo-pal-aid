import sqlite3

conn = sqlite3.connect("delicoop101_database_CA02")
cursor = conn.cursor()

cursor.execute("SELECT mcode, descript FROM cm_members WHERE mcode IN ('M05115', 'M05252')")
for r in cursor.fetchall():
    print(r)

conn.close()
