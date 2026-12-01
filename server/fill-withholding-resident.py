"""Fill empty 주민번호 cells in the withholding workbook. Reads matches from stdin."""
import json
import sys

from openpyxl import load_workbook


def main():
    path = sys.argv[1]
    sys.stdin.reconfigure(encoding='utf-8')
    matches = json.load(sys.stdin)
    workbook = load_workbook(path)
    filled_ids = set()
    for sheet in workbook.worksheets:
        header_cells = next(sheet.iter_rows(min_row=1, max_row=1))
        headers = [str(cell.value).strip() if cell.value is not None else '' for cell in header_cells]
        if '배민ID' not in headers or '주민번호' not in headers:
            continue
        id_col = headers.index('배민ID') + 1
        rrn_col = headers.index('주민번호') + 1
        for row in range(2, sheet.max_row + 1):
            raw_id = sheet.cell(row, id_col).value
            key = str(raw_id or '').strip().lower()
            if not key:
                continue
            cell = sheet.cell(row, rrn_col)
            existing = '' if cell.value is None else str(cell.value).strip()
            if existing:
                continue
            resident = matches.get(key)
            if not resident:
                continue
            cell.value = str(resident)
            cell.number_format = '@'
            filled_ids.add(key)
    workbook.save(path)
    print(json.dumps({'filled': len(filled_ids)}))


if __name__ == '__main__':
    main()
