"""Build the standalone site from the shared source: index.html + style.css + app.js (+ config.js left to the user)."""
import base64, hashlib, pathlib, re, sys, urllib.request

src, outdir = sys.argv[1:3]
out = pathlib.Path(outdir)
out.mkdir(parents=True, exist_ok=True)
h = pathlib.Path(src).read_text(encoding="utf-8")

title = re.search(r"<title>(.*?)</title>", h).group(1)
css = re.search(r"<style>\n(.*?)</style>", h, re.S).group(1)
scripts = re.findall(r"<script>\n(.*?)</script>", h, re.S)
assert len(scripts) == 1, "expected exactly one inline script"
js = scripts[0]
assert '"__SAMPLE__"' in js, "the standalone build must not carry the bundled sample data"
body = h[h.index("</style>") + len("</style>"):].replace("<script>\n" + js + "</script>", "").strip()

CDN = {
    "plotly": "https://cdn.jsdelivr.net/npm/plotly.js-dist-min@2.35.2/plotly.min.js",
    "supabase": "https://cdn.jsdelivr.net/npm/@supabase/supabase-js@2.97.0/dist/umd/supabase.js",
}
def sri(url):  # Subresource Integrity: the browser refuses the file if its contents ever change
    data = urllib.request.urlopen(url, timeout=60).read()
    return "sha384-" + base64.b64encode(hashlib.sha384(data).digest()).decode()
tags = "\n".join(f'<script src="{u}" integrity="{sri(u)}" crossorigin="anonymous"></script>' for u in CDN.values())

csp = ("default-src 'self'; script-src 'self' https://cdn.jsdelivr.net; "
       "style-src 'self' 'unsafe-inline' https://fonts.googleapis.com; font-src https://fonts.gstatic.com; "
       "img-src 'self' data: blob:; connect-src 'self' https://*.supabase.co; worker-src 'self' blob:; "
       "object-src 'none'; base-uri 'none'; form-action 'none'")

index = f"""<!doctype html>
<html lang="ja">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">
<meta http-equiv="Content-Security-Policy" content="{csp}">
<meta name="referrer" content="no-referrer">
<title>{title}</title>
<link rel="preconnect" href="https://fonts.googleapis.com">
<link rel="stylesheet" href="https://fonts.googleapis.com/css2?family=IBM+Plex+Mono:wght@400;500&family=IBM+Plex+Sans+JP:wght@400;500;600&display=swap">
<link rel="stylesheet" href="style.css">
{tags}
<script src="config.js"></script>
</head>
<body>
{body}
<script src="app.js"></script>
</body>
</html>
"""
base_css = "html { color-scheme: light; }\nbody { margin: 0; }\nimg { max-width: 100%; }\n"
(out / "index.html").write_text(index, encoding="utf-8")
(out / "style.css").write_text(base_css + css, encoding="utf-8")
(out / "app.js").write_text(js, encoding="utf-8")
cfg = out / "config.js"
if not cfg.exists():  # never overwrite the user's own settings
    cfg.write_text("""// Peak Integrator の設定
// supabaseUrl と supabaseKey が空のままだと、ログインとクラウド保存は無効になり、暗号化ファイルの保存だけが使えます。
window.PI_CONFIG = {
  supabaseUrl: "",      // 例: "https://abcdefgh.supabase.co"  (Supabase の Project URL)
  supabaseKey: "",      // Publishable key (または anon key)。公開してよい鍵です。secret key / service_role key は絶対に書かないこと
  allowSignup: false,   // false: 管理者が Supabase でユーザーを追加する (研究室での試用)。true: 誰でも新規登録できる (一般公開)
};
""", encoding="utf-8")
print("built:", [p.name for p in out.iterdir()])
