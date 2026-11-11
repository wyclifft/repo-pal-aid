import csv

csv_path = r"C:\Users\wycli\OneDrive\Documents\38a7978a6186fd17ee63444a653222373e6e6aac07c57d02daa07eedbeae7a05.csv"
with open(csv_path, mode='r', encoding='utf-8') as f:
    reader = csv.DictReader(f)
    for i, row in enumerate(reader, 1):
        print(f"Row {i}: transrefno={row.get('transrefno')}, memberno={row.get('memberno')}, weight={row.get('weight')}, Transtype={row.get('Transtype')}, icode={row.get('icode')}, amount={row.get('amount')}, entry_type={row.get('entry_type')}")
