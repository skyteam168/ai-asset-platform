#!/bin/sh
set -eu
export AIP_SIGNING_KEY_PEM="$(cat /run/signing.pem)"
export AIP_INSTANCE_ID=cp-1
python - <<'PY'
import time
import urllib.request

req = urllib.request.Request(
    "http://openbao:8200/v1/kv/data/nb_huayao/test",
    headers={"X-Vault-Token": "aip-dev-root-token"},
)
while True:
    try:
        urllib.request.urlopen(req, timeout=5).read()
        break
    except Exception:
        time.sleep(2)
PY
exec uvicorn aip.control_plane.app:app --host 0.0.0.0 --port 8080 --proxy-headers
