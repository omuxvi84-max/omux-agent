"""Finds a phrase on an Android screenshot by OCR and prints its centre.

uiautomator can keep returning an old copy of a WebView page, so once the app
changes screens by itself the pixels are the only reliable source.
Usage: see.py screenshot.png ["phrase"]   (without a phrase: prints all text)
"""
import csv, io, re, subprocess, sys
from PIL import Image, ImageOps

image = Image.open(sys.argv[1]).convert('L')
lines = {}
for n, view in enumerate((image, ImageOps.invert(image))):  # light and dark text
    data = io.BytesIO()
    view.save(data, 'PNG')
    out = subprocess.run(['tesseract', '-', '-', '--psm', '11', 'tsv'], input=data.getvalue(), capture_output=True, check=True)
    for row in csv.DictReader(io.StringIO(out.stdout.decode()), delimiter='\t', quoting=csv.QUOTE_NONE):
        word = re.sub(r'[^a-z0-9]', '', row['text'].lower()) if row['text'] else ''
        if word:
            box = [int(row[k]) for k in ('left', 'top', 'width', 'height')]
            lines.setdefault((n, row['block_num'], row['par_num'], row['line_num']), []).append((word, box))

if len(sys.argv) < 3:
    print(' / '.join(dict.fromkeys(' '.join(w for w, _ in line) for line in lines.values()))[:600])
    sys.exit()
want = sys.argv[2].lower().split()
hits = []
for line in lines.values():
    words = [w for w, _ in line]
    for i in range(len(words) - len(want) + 1):
        if words[i:i + len(want)] == want:
            first, last = line[i][1], line[i + len(want) - 1][1]
            hits.append((first[1] + first[3] // 2, (first[0] + last[0] + last[2]) // 2))
if not hits:
    sys.exit(1)
y, x = max(hits)  # the lowest match: buttons sit below the text that mentions them
print(x, y)
