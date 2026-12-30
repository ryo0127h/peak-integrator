import json, re, sys
src, dst, data = sys.argv[1:4]
raw = open(data, "rb").read()
try: text = raw.decode("utf-8")
except UnicodeDecodeError: text = raw.decode("cp932")
keep = ("*RAS_", "*HW_GONIOMETER_NAME", "*HW_XG_TARGET_NAME", "*HW_XG_WAVE_LENGTH_ALPHA1", "*MEAS_SCAN_STEP", "*MEAS_SCAN_SPEED ")
lines = [l for l in text.splitlines() if l.startswith(keep) or re.match(r"^\s*[\d.]", l)]
html = open(src, encoding="utf-8").read()
assert '"__SAMPLE__"' in html
html = html.replace('"__SAMPLE__"', json.dumps("\n".join(lines), ensure_ascii=False))
open(dst, "w", encoding="utf-8").write(html)
print(len(lines), "lines;", len(html)//1024, "KB")
