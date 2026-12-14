#!/usr/bin/env python3
"""End-to-end auth + RLS smoke test against the live Supabase project.
User A: sign in with the demo account, create project/scene/layer/stroke.
User B: new signup, attempt to read A's rows. Prints non-sensitive results only."""
import json, urllib.request, urllib.error

def load_env(path):
    env = {}
    with open(path) as f:
        for line in f:
            line = line.strip()
            if not line or line.startswith("#") or "=" not in line:
                continue
            k, v = line.split("=", 1)
            env[k.strip()] = v.strip().strip("'\"")
    return env

ENV = load_env("/home/z/my-project/.secrets/ricocraft.env")
URL = ENV["SUPABASE_URL"].rstrip("/")
PUBK = ENV["SUPABASE_PUBLISHABLE_KEY"]
SEC = ENV["SUPABASE_SECRET_KEY"]

def req(method, path, body=None, token=None, key=PUBK):
    h = {"apikey": key, "Content-Type": "application/json", "Prefer": "return=representation"}
    if token: h["Authorization"] = f"Bearer {token}"
    data = json.dumps(body).encode() if body is not None else None
    r = urllib.request.Request(URL + path, data=data, headers=h, method=method)
    try:
        with urllib.request.urlopen(r, timeout=20) as resp:
            raw = resp.read().decode()
            return resp.status, json.loads(raw) if raw.strip() else None
    except urllib.error.HTTPError as e:
        return e.code, e.read(600).decode()

out = {}

# --- User A: password sign-in (demo account, confirmed via admin API) ---
code, body = req("POST", "/auth/v1/token?grant_type=password",
                 {"email": "ricocraft.demo@gmail.com", "password": "RicoDemo2026!"})
tokA = body.get("access_token") if code == 200 else None
out["A_signin"] = code
if not tokA:
    print(json.dumps(out, indent=2)); raise SystemExit(1)

# --- A creates project, scene, layer, stroke ---
code, body = req("POST", "/rest/v1/projects",
                 {"title": "RLS Smoke Test", "settings": {"fps": 24, "hold": 2, "width": 1920, "height": 1080}},
                 token=tokA)
out["A_create_project"] = code
pid = body[0]["id"] if code == 201 else None

code, body = req("POST", "/rest/v1/scenes", {"project_id": pid, "name": "Scene 1"}, token=tokA)
out["A_create_scene"] = code
sid = body[0]["id"] if code == 201 else None

code, body = req("POST", "/rest/v1/layers", {"scene_id": sid, "name": "Background", "z_index": 0}, token=tokA)
out["A_create_layer"] = code
lid = body[0]["id"] if code == 201 else None

code, body = req("POST", "/rest/v1/strokes",
                 {"scene_id": sid, "layer_id": lid, "frame_index": 0, "tool": "brush",
                  "style": {"color": "#111111", "size": 6, "opacity": 1.0},
                  "points": [{"x": 0.1, "y": 0.2}, {"x": 0.5, "y": 0.6}]},
                 token=tokA)
out["A_create_stroke"] = code
stroke_id = body[0]["id"] if code == 201 else None

code, body = req("GET", f"/rest/v1/strokes?scene_id=eq.{sid}", token=tokA)
out["A_read_strokes"] = (code, len(body) if isinstance(body, list) else None)

# --- User B: created via admin API (avoids public signup rate limit), tries to read A's data ---
import random, string
suffix = "".join(random.choices(string.ascii_lowercase + string.digits, k=8))
emailB = f"rlsb-{suffix}@ricocraft-demo.test"
code, body = req("POST", "/auth/v1/admin/users",
                 {"email": emailB, "password": "NopeUnused2026!", "email_confirm": True},
                 token=SEC, key=SEC)
uidB = body.get("id") if code in (200, 201) else None
out["B_signup"] = code
# confirm B via admin, sign in
if uidB:
    code, _ = req("PUT", f"/auth/v1/admin/users/{uidB}", {"email_confirm": True}, token=SEC, key=SEC)
    out["B_confirm"] = code
    code, body = req("POST", "/auth/v1/token?grant_type=password",
                     {"email": emailB, "password": "NopeUnused2026!"})
    out["B_signin"] = code
    tokB = body.get("access_token") if code == 200 else None
    if tokB:
        code, body = req("GET", f"/rest/v1/projects?id=eq.{pid}", token=tokB)
        out["B_read_A_project"] = (code, "rows_visible=" + str(len(body) if isinstance(body, list) else body))
        code, body = req("GET", f"/rest/v1/strokes?scene_id=eq.{sid}", token=tokB)
        out["B_read_A_strokes"] = (code, "rows_visible=" + str(len(body) if isinstance(body, list) else body))
        # B should also be unable to modify
        code, body = req("PATCH", f"/rest/v1/projects?id=eq.{pid}", {"title": "hijacked"}, token=tokB)
        out["B_patch_A_project"] = (code, body if isinstance(body, str) else "")

# --- cleanup: A deletes the test project (cascades scene/layer/stroke) ---
if pid:
    code, _ = req("DELETE", f"/rest/v1/projects?id=eq.{pid}", token=tokA)
    out["A_cleanup_project"] = code
# cleanup user B via admin
if uidB:
    code, _ = req("DELETE", f"/auth/v1/admin/users/{uidB}", token=SEC, key=SEC)
    out["B_cleanup_user"] = code

print(json.dumps(out, indent=2))
