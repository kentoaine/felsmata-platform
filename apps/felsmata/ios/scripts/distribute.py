"""アップロードしたビルドを、処理が終わりしだい内部テスターのグループに入れる。

使い方: python3 scripts/distribute.py <設定ファイル> <ビルド番号>
App Store Connect の API キーは署名にだけ使い、値は表示しない。
"""

import base64
import json
import pathlib
import subprocess
import sys
import time
import urllib.error
import urllib.parse
import urllib.request

API = "https://api.appstoreconnect.apple.com/v1"
POLL_SECONDS = 30


def encode(raw: bytes) -> bytes:
    return base64.urlsafe_b64encode(raw).rstrip(b"=")


def der_integer(der: bytes, at: int) -> tuple[bytes, int]:
    length = der[at + 1]
    value = der[at + 2:at + 2 + length].lstrip(b"\x00")
    return value.rjust(32, b"\x00"), at + 2 + length


def token(key: dict) -> str:
    now = int(time.time())
    head = encode(json.dumps({"alg": "ES256", "kid": key["key_id"], "typ": "JWT"}).encode())
    body = encode(json.dumps({"iss": key["issuer_id"], "iat": now, "exp": now + 900, "aud": "appstoreconnect-v1"}).encode())
    message = head + b"." + body
    path = str(pathlib.Path(key["path"]).expanduser())
    der = subprocess.run(["openssl", "dgst", "-sha256", "-sign", path], input=message, capture_output=True, check=True).stdout
    start = 2 if der[1] < 0x80 else 2 + (der[1] & 0x7F)
    r, after = der_integer(der, start)
    s, _ = der_integer(der, after)
    return (message + b"." + encode(r + s)).decode()


def call(key: dict, path: str, body: dict | None = None) -> dict:
    request = urllib.request.Request(
        f"{API}/{path}",
        data=json.dumps(body).encode() if body else None,
        headers={"Authorization": f"Bearer {token(key)}", "Content-Type": "application/json"},
        method="POST" if body else "GET",
    )
    try:
        with urllib.request.urlopen(request, timeout=30) as response:
            text = response.read()
            return json.loads(text) if text else {}
    except urllib.error.HTTPError as error:
        sys.exit(f"App Store Connect が {error.code} を返した（{path.split('?')[0]}）: {error.read().decode()[:400]}")


def find_build(key: dict, app_id: str, number: str) -> dict | None:
    query = urllib.parse.urlencode({
        "filter[app]": app_id, "filter[version]": number,
        "fields[builds]": "version,processingState,buildBetaDetail",
        "include": "buildBetaDetail", "fields[buildBetaDetails]": "internalBuildState",
    })
    found = call(key, f"builds?{query}")
    if not found["data"]:
        return None
    build = found["data"][0]
    detail = next((item["attributes"] for item in found.get("included", [])), {})
    return {"id": build["id"], "state": build["attributes"]["processingState"], "internal": detail.get("internalBuildState")}


def next_step(build: dict | None) -> str:
    """ビルドの状態から次の動きを決める。wait: まだ待つ、add: グループに入れる、done: 配布済み、stopped: Apple の処理で止まった。

    処理が VALID になっても、テストの状態（internalBuildState）が付くまではグループに入れられない（404 が返る）。
    """
    if build is None or build["state"] == "PROCESSING":
        return "wait"
    if build["state"] != "VALID":
        return "stopped"
    if build["internal"] is None or build["internal"] == "PROCESSING":
        return "wait"
    if build["internal"] == "IN_BETA_TESTING":
        return "done"
    return "add" if build["internal"] == "READY_FOR_BETA_TESTING" else "stopped"


def main() -> None:
    config = json.loads(pathlib.Path(sys.argv[1]).read_text())
    number = sys.argv[2]
    key, app_id, group = config["api_key"], config["app_id"], config["internal_group_id"]
    deadline = time.time() + config.get("processing_timeout_seconds", 1800)

    build = find_build(key, app_id, number)
    while next_step(build) == "wait":
        if time.time() > deadline:
            sys.exit(f"{number} の処理が時間内に終わらなかった。Apple からの指摘メールが届いていないか確かめる。")
        time.sleep(POLL_SECONDS)
        build = find_build(key, app_id, number)
    if build is None or next_step(build) == "stopped":
        state = build and (build["internal"] if build["state"] == "VALID" else build["state"])
        sys.exit(f"{number} は Apple の処理で止まった（{state}）。Apple からのメールと App Store Connect を確かめる。")

    if next_step(build) == "add":
        call(key, f"builds/{build['id']}/relationships/betaGroups", {"data": [{"type": "betaGroups", "id": group}]})
        build = find_build(key, app_id, number)
    if next_step(build) != "done":
        sys.exit(f"{number} をグループに入れたが、テスト中にならなかった。App Store Connect で状態を確かめる。")
    sys.stdout.write(f"{number} を「{config['internal_group_name']}」に配った。\n")


if __name__ == "__main__":
    main()
