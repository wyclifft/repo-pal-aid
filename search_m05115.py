import sqlite3

conn = sqlite3.connect("delicoop101_database_CA02")
cursor = conn.cursor()

cursor.execute("SELECT id, transrefno, memberno, clerk, weight, transdate, transtime, Uploadrefno FROM em_transaction WHERE memberno = 'M05115'")
rows = cursor.fetchall()
print("Transactions for M05115:")
for r in rows:
    print(r)

print("\nTransactions with weight 30.0:")
cursor.execute("SELECT id, transrefno, memberno, clerk, weight, transdate, transtime, Uploadrefno FROM em_transaction WHERE weight = 30.0")
for r in cursor.fetchall():
    print(r)

conn.close()
