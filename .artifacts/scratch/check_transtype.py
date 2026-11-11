import csv

csv_path = r"C:\Users\wycli\OneDrive\Documents\38a7978a6186fd17ee63444a653222373e6e6aac07c57d02daa07eedbeae7a05.csv"
transtypes = set()
with open(csv_path, mode='r', encoding='utf-8') as f:
    reader = csv.DictReader(f)
    for row in reader:
        # Check column name case insensitively
        for k, v in row.items():
            if k and k.lower() == 'transtype':
                transtypes.add(v)

print("Unique transtypes found:", transtypes)
# Print summary of rows
f.close()
with open(csv_path, mode='r', encoding='utf-8') as f:
    reader = csv.DictReader(f)
    count = 0
    types_count = {}
    for row in reader:
        count += 1
        tt = row.get('Transtype') or row.get('transtype')
        types_count[tt] = types_count.get(tt, 0) + 1
    print(f"Total rows: {count}")
    print("Counts per Transtype:", types_count)
