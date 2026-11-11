from sqlcipher3 import dbapi2 as sqlcipher

db_katheri = r"C:\Users\wycli\OneDrive\Documents\KATHERI_AA06\delicoop101_database.db"
katheri_pass = "78968fcdd3ec36b78cfc6c69b8a7839c831938cb09b3bd2704f151f5480d53ed"

conn = sqlcipher.connect(db_katheri)
cur = conn.cursor()
cur.execute(f"PRAGMA key='{katheri_pass}';")

cur.execute("""
    SELECT * FROM app_logs
    WHERE extra_data LIKE '%AA06100125%'
       OR message LIKE '%AA06100125%'
    ORDER BY id ASC;
""")
rows = cur.fetchall()
print(f"Total matching app_logs in KATHERI DB: {len(rows)}")

for r in rows:
    d = dict(zip([col[0] for col in cur.description], r))
    print(f"ID: {d.get('id')} | Tag: {d.get('tag')} | Msg: {d.get('message')} | Extra: {d.get('extra_data')}")

conn.close()
