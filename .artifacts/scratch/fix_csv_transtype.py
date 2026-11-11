import csv
import shutil

csv_path = r"C:\Users\wycli\OneDrive\Documents\38a7978a6186fd17ee63444a653222373e6e6aac07c57d02daa07eedbeae7a05.csv"
backup_path = csv_path + ".bak"

# Create backup
shutil.copy2(csv_path, backup_path)
print(f"Backup created at {backup_path}")

rows = []
fieldnames = []

with open(csv_path, mode='r', encoding='utf-8') as f:
    reader = csv.DictReader(f)
    fieldnames = reader.fieldnames
    for row in reader:
        tt = row.get('Transtype') or row.get('transtype')
        entry_type = row.get('entry_type', '').lower()
        amount = float(row.get('amount') or 0)
        icode = row.get('icode', '')
        weight = float(row.get('weight') or 0)

        # Logic to determine correct transtype:
        # If entry_type == 'manual' and amount > 0 and icode != 'S0001': Store Sale -> 5
        # If icode == 'S0001' and weight > 0:
        #   If memberno starts with D (delivery/sale) or similar -> 2 (Sell Produce)
        #   Else -> 1 (Buy Produce)

        new_tt = tt
        if entry_type == 'manual' and amount > 0 and icode != 'S0001':
            new_tt = '5'
        elif icode == 'S0001':
            if weight > 0:
                if row.get('memberno', '').startswith('D'):
                    new_tt = '2'
                else:
                    new_tt = '1'

        if 'Transtype' in row:
            row['Transtype'] = new_tt
        if 'transtype' in row:
            row['transtype'] = new_tt

        rows.append(row)

with open(csv_path, mode='w', newline='', encoding='utf-8') as f:
    writer = csv.DictWriter(f, fieldnames=fieldnames)
    writer.writeheader()
    writer.writerows(rows)

print(f"Successfully updated {len(rows)} rows in {csv_path}")
