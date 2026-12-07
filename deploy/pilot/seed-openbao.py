import json
import time
import urllib.error
import urllib.request

ADDR = "http://openbao:8200"
TOKEN = "aip-dev-root-token"
SECRETS = json.load(open("/secrets.json", encoding="utf-8"))


def call(method: str, path: str, body: dict | None = None) -> int:
    data = None if body is None else json.dumps(body).encode()
    req = urllib.request.Request(
        ADDR + path,
        data=data,
        method=method,
        headers={"X-Vault-Token": TOKEN, "Content-Type": "application/json"},
    )
    try:
        with urllib.request.urlopen(req, timeout=5) as resp:
            return resp.status
    except urllib.error.HTTPError as exc:
        return exc.code


while True:
    try:
        if call("GET", "/v1/sys/health") == 200:
            call("POST", "/v1/sys/mounts/kv", {"type": "kv", "options": {"version": "2"}})
            for path, payload in SECRETS.items():
                if call("GET", "/v1/" + path) == 404:
                    code = call("POST", "/v1/" + path, {"data": payload})
                    print("seeded", path, code, flush=True)
    except Exception as exc:
        print("wait", type(exc).__name__, flush=True)
    time.sleep(15)
