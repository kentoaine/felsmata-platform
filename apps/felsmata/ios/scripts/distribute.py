"""FELSMATA の配信を許可された内部グループと、ビルドの処理・割り当てを照合する。

事前確認: python3 scripts/distribute.py <設定ファイル> --preflight
使い方: python3 scripts/distribute.py <設定ファイル> <ビルド番号>
App Store Connect の API キーは署名にだけ使い、値は表示しない。
"""

import base64
import hashlib
import json
import os
import pathlib
import plistlib
import re
import subprocess
import sys
import time
import urllib.error
import urllib.parse
import urllib.request

API = "https://api.appstoreconnect.apple.com/v1"
POLL_SECONDS = 30
BUNDLE = "com.felsmata.app"
VERSION = "0.2.0"
TEAM = "VNKR8Z6NX4"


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
        sys.exit(f"App Store Connect が {error.code} を返しました。")
    except (urllib.error.URLError, TimeoutError, json.JSONDecodeError):
        sys.exit("App Store Connect の応答を確認できません。割り当ての再試行前に現在の状態を確認してください。")


def checked_id(value: object) -> str:
    if not isinstance(value, (str, int)) or not re.fullmatch(r"[a-zA-Z0-9-]+", str(value)):
        sys.exit("配信先の ID を確認できません。")
    return str(value)


def complete_list(response: dict, kind: str) -> list[dict]:
    items = response.get("data")
    if (not isinstance(items, list) or response.get("links", {}).get("next")
            or response.get("meta", {}).get("paging", {}).get("total", len(items)) != len(items)
            or any(item.get("type") != kind or not item.get("id") for item in items)):
        sys.exit("配信先の一覧をすべて確認できません。")
    return items


def internal_testers(config: dict, *, pair: bool) -> tuple[str, ...]:
    """配信先と登録者を照合し、別のグループに自動配布される場合は停止する。"""
    if (config.get("bundle_id") != BUNDLE or config.get("team_id") != TEAM
            or config.get("distribution") != "internal" or not config.get("internal_group_name")):
        sys.exit("FELSMATA の配信設定と一致しません。")
    key = config["api_key"]
    app_id = checked_id(config["app_id"])
    group_id = checked_id(config["internal_group_id"])
    app = call(key, f"apps/{app_id}?fields%5Bapps%5D=bundleId")["data"]
    if app.get("id") != app_id or app.get("attributes", {}).get("bundleId") != BUNDLE:
        sys.exit("Apple 側のアプリと一致しません。")
    query = urllib.parse.urlencode({
        "fields[betaGroups]": "name,isInternalGroup,hasAccessToAllBuilds,publicLinkEnabled", "limit": 200,
    })
    groups = complete_list(call(key, f"apps/{app_id}/betaGroups?{query}"), "betaGroups")
    target = next((group["attributes"] for group in groups if group["id"] == group_id), None)
    if (not target or target.get("isInternalGroup") is not True or target.get("publicLinkEnabled")
            or target.get("name") != config["internal_group_name"]):
        sys.exit("指定された内部グループと一致しません。")
    if pair and target.get("hasAccessToAllBuilds") is not False:
        sys.exit("2人への配信では自動配布がオフのグループを指定してください。")
    for group in groups:
        attrs = group["attributes"]
        if group["id"] != group_id and attrs.get("isInternalGroup") is not False and attrs.get("hasAccessToAllBuilds") is not False:
            sys.exit("他の内部グループへの自動配布を除外できません。")
    testers = complete_list(call(key, f"betaGroups/{group_id}/relationships/betaTesters?limit=3"), "betaTesters")
    ids = tuple(sorted(checked_id(item["id"]) for item in testers))
    expected = 2 if pair else 1
    if len(ids) != expected or len(set(ids)) != expected:
        sys.exit(f"内部グループの登録者が指定の{expected}人と一致しません。")
    return ids


def pair_fingerprint(config: dict, testers: tuple[str, ...]) -> str:
    audience = [str(config["app_id"]), str(config["internal_group_id"]), testers]
    return hashlib.sha256(json.dumps(audience).encode()).hexdigest()


def check_target(config: dict) -> tuple[str, ...]:
    expected = config.get("approved_pair")
    testers = internal_testers(config, pair=expected is not None)
    if expected is not None and pair_fingerprint(config, testers) != expected:
        sys.exit("許可された内部グループまたは2人の登録者が変わりました。")
    return testers


def check_archive(path: pathlib.Path, number: str) -> None:
    apps = list((path / "Products/Applications").glob("*.app"))
    if len(apps) != 1:
        sys.exit("配信するアプリを特定できません。")
    app = apps[0]
    bundles = [app, *(app / "Watch").glob("*.app"), *(app / "PlugIns").glob("*.appex")]
    ids = set()
    for bundle in bundles:
        info = plistlib.loads((bundle / "Info.plist").read_bytes())
        if (info.get("CFBundleVersion") != number or info.get("CFBundleShortVersionString") != VERSION
                or info.get("CFBundleDisplayName") != "FELSMATA"
                or (bundle == app and info.get("CFBundleIdentifier") != BUNDLE)):
            sys.exit("アーカイブの表示名・バージョン・アプリのいずれかが一致しません。")
        ids.add(info["CFBundleIdentifier"])
    expected = {BUNDLE, BUNDLE + ".watchkitapp", BUNDLE + ".share", BUNDLE + ".liveactivity"}
    if ids != expected or len(bundles) != len(expected):
        sys.exit("Watch または拡張の構成が一致しません。")


def find_build(key: dict, app_id: str, number: str) -> dict | None:
    query = urllib.parse.urlencode({
        "filter[app]": app_id, "filter[version]": number,
        "filter[preReleaseVersion.platform]": "IOS", "filter[preReleaseVersion.version]": VERSION,
        "fields[builds]": "version,processingState,expired,buildAudienceType,buildBetaDetail,betaGroups,individualTesters",
        "include": "buildBetaDetail,betaGroups,individualTesters", "fields[buildBetaDetails]": "internalBuildState",
        "fields[betaGroups]": "isInternalGroup", "fields[betaTesters]": "state", "limit": 2,
    })
    found = call(key, f"builds?{query}")
    builds = complete_list(found, "builds")
    if not builds:
        return None
    if len(builds) != 1 or builds[0]["attributes"].get("version") != number:
        sys.exit("ビルドを一意に特定できません。")
    build = builds[0]
    state = build["attributes"]["processingState"]
    result = {"id": checked_id(build["id"]), "state": state, "internal": None}
    if state != "VALID":
        return result
    if build["attributes"].get("expired") is not False or build["attributes"].get("buildAudienceType") != "INTERNAL_ONLY":
        sys.exit("有効な内部専用ビルドであることを確認できません。")
    relationships = build.get("relationships", {})
    groups = complete_list(relationships.get("betaGroups", {}), "betaGroups")
    if complete_list(relationships.get("individualTesters", {}), "betaTesters"):
        sys.exit("グループ外への個別割り当てがあります。")
    detail = relationships.get("buildBetaDetail", {}).get("data") or {}
    attrs = next((item["attributes"] for item in found.get("included", []) if item.get("type") == "buildBetaDetails"
                  and item.get("id") == detail.get("id")), {})
    return {**result, "internal": attrs.get("internalBuildState"), "groups": {item["id"] for item in groups}}


def next_step(build: dict | None, group: str) -> str:
    """ビルドの状態から次の動きを決める。wait: まだ待つ、add: グループに入れる、done: 配布済み、stopped: Apple の処理で止まった。

    処理が VALID になっても、テストの状態（internalBuildState）が付くまではグループに入れられない（404 が返る）。
    """
    if build is None or build["state"] == "PROCESSING":
        return "wait"
    if build["state"] != "VALID" or build.get("groups", set()) - {group}:
        return "stopped"
    if build["internal"] is None or build["internal"] == "PROCESSING":
        return "wait"
    if build["internal"] not in {"IN_BETA_TESTING", "READY_FOR_BETA_TESTING"}:
        return "stopped"
    if build.get("groups") == set():
        return "add"
    if build.get("groups") != {group}:
        return "stopped"
    return "done" if build["internal"] == "IN_BETA_TESTING" else "wait"


def distribute(config: dict, number: str) -> None:
    testers = check_target(config)
    key, app_id, group = config["api_key"], str(config["app_id"]), str(config["internal_group_id"])
    deadline = time.monotonic() + config.get("processing_timeout_seconds", 1800)
    requested = False
    while time.monotonic() < deadline:
        build = find_build(key, app_id, number)
        step = next_step(build, group)
        if step == "stopped":
            sys.exit(f"{number} の処理状態または配信先を確認してください。")
        if step == "done" or (step == "add" and not requested):
            if check_target(config) != testers:
                sys.exit("確認中に内部テスターが変更されました。")
            if step == "done":
                print(f"{VERSION} ({number}) VALID・IN_BETA_TESTING・指定した内部グループ{len(testers)}人を確認しました。")
                return
            call(key, f"builds/{build['id']}/relationships/betaGroups", {"data": [{"type": "betaGroups", "id": group}]})
            requested = True
        time.sleep(POLL_SECONDS)
    sys.exit(f"{number} の処理と割り当てを時間内に確認できませんでした。")


def main() -> None:
    config = json.loads(pathlib.Path(sys.argv[1]).read_text())
    config["approved_pair"] = os.environ.get("FELSMATA_APPROVED_PAIR")
    if sys.argv[2] == "--pair-fingerprint":
        print(pair_fingerprint(config, internal_testers(config, pair=True)))
    elif sys.argv[2] == "--preflight":
        testers = check_target(config)
        print(f"FELSMATA 内部グループ{len(testers)}人を確認しました。")
    elif sys.argv[2] == "--archive":
        check_archive(pathlib.Path(sys.argv[3]), sys.argv[4])
    else:
        distribute(config, sys.argv[2])


if __name__ == "__main__":
    main()
