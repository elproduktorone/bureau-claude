"""Active le jeton d'accès de Free Claude Code et le copie pour le bureau.
N'affiche jamais le jeton ni le contenu du fichier."""
import os, secrets, sys, pathlib

env = pathlib.Path(sys.argv[1])
out = pathlib.Path(sys.argv[2])
lines = env.read_text().splitlines()

def get(key):
    for l in lines:
        if l.strip().startswith(key + "="):
            return l.split("=", 1)[1].strip().strip('"').strip("'")
    return None

def put(key, value):
    for i, l in enumerate(lines):
        if l.strip().startswith(key + "="):
            lines[i] = f"{key}={value}"
            return
    lines.append(f"{key}={value}")

token = get("ANTHROPIC_AUTH_TOKEN")
changed = False
if not token or token == "freecc":
    token = secrets.token_urlsafe(32)
    put("ANTHROPIC_AUTH_TOKEN", token)
    changed = True
    print("[fcc] nouveau jeton d'accès créé")
if (get("PROXY_AUTH_ENABLED") or "").lower() != "true":
    put("PROXY_AUTH_ENABLED", "true")
    changed = True
if changed:
    st = env.stat()
    tmp = env.with_name(".env.tmp")
    tmp.write_text("\n".join(lines) + "\n")
    os.chmod(tmp, st.st_mode & 0o777)
    tmp.replace(env)
tmp = out.with_name(out.name + ".tmp")
tmp.write_text(token + "\n")
os.chmod(tmp, 0o600)
tmp.replace(out)
