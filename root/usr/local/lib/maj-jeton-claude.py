"""Met le jeton de Free Claude Code dans les profils "gateway" de l'appli Claude.
N'affiche jamais le jeton."""
import json, os, sys, pathlib

token = pathlib.Path(sys.argv[1]).read_text().strip()
folder = pathlib.Path(sys.argv[2])
if not token or not folder.is_dir():
    sys.exit(0)
for f in folder.glob("*.json"):
    if f.name.startswith("_"):
        continue
    try:
        d = json.loads(f.read_text())
    except Exception:
        continue
    if d.get("inferenceProvider") != "gateway":
        continue
    if not str(d.get("inferenceGatewayBaseUrl", "")).startswith("http://127.0.0.1:8090"):
        continue
    if d.get("inferenceGatewayApiKey") == token:
        continue
    st = f.stat()
    d["inferenceGatewayApiKey"] = token
    tmp = f.with_suffix(".tmp")
    tmp.write_text(json.dumps(d, indent=2) + "\n")
    os.chown(tmp, st.st_uid, st.st_gid)
    os.chmod(tmp, st.st_mode & 0o777)
    tmp.replace(f)
    print(f"[lien-fcc] jeton mis à jour dans {f.name}")
