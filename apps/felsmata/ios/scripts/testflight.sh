#!/bin/zsh
# FELSMATA 0.2.0 を署名して App Store Connect に上げ、処理が終わったら内部テスターのグループに入れる。
# App Store Connect の API キーは、旧ツールと同じ設定ファイルから場所と ID だけを読む（鍵の中身は読まない）。
set -eu
umask 077
ios=${0:A:h:h}
source_sha=${FELSMATA_QA_SHA:-$(git -C "$ios" rev-parse HEAD)}
check_ios_source() {
  local current changes
  current=$(git -C "$ios" rev-parse HEAD)
  changes=$(git -C "$ios" status --porcelain=v1 --untracked-files=all -- .)
  [[ "$current" == "$source_sha" && -z "$changes" ]] || { print "検証したコミットと iOS の配信元が一致しません。"; exit 1; }
}
check_ios_source
config=${FELSMATA_TESTFLIGHT_CONFIG:-"$HOME/Library/Application Support/FELSMATA-TestFlight/config.json"}
[[ -f $config ]] || { print "設定が見つからない: $config"; exit 1; }
field() { python3 -c 'import json,sys; print(json.load(open(sys.argv[1]))["api_key"][sys.argv[2]])' $config $1; }
key_path=${$(field path)/#\~/$HOME}
[[ -f $key_path ]] || { print "API キーのファイルが見つからない。"; exit 1; }
[[ -f $ios/Config/App.xcconfig ]] || { print "Config/App.xcconfig がない。scripts/morning.sh 5 を先に。"; exit 1; }
grep -q 'REPLACE' $ios/Config/App.xcconfig && { print "Config/App.xcconfig に REPLACE が残っている。"; exit 1; }
# URL スキームになる値は英字で始める（ASC 90158）。CLIENT_ID の逆形と一致させる。
python3 -c '
import pathlib, re, sys
vals = {}
for line in pathlib.Path(sys.argv[1]).read_text().splitlines():
    s = line.strip()
    if not s or s.startswith("//") or "=" not in s:
        continue
    k, v = s.split("=", 1)
    vals[k.strip()] = v.strip()
cid = vals.get("GOOGLE_IOS_CLIENT_ID", "")
rev = vals.get("GOOGLE_IOS_REVERSED_CLIENT_ID", "")
if not rev or not re.match(r"[A-Za-z]", rev):
    sys.exit("GOOGLE_IOS_REVERSED_CLIENT_ID が URL スキームとして不正です（英字で始まる必要があります）。")
if not rev.startswith("com.googleusercontent.apps."):
    sys.exit("GOOGLE_IOS_REVERSED_CLIENT_ID は com.googleusercontent.apps. で始めてください。")
if cid.endswith(".apps.googleusercontent.com"):
    expected = "com.googleusercontent.apps." + cid[: -len(".apps.googleusercontent.com")]
    if rev != expected:
        sys.exit("GOOGLE_IOS_REVERSED_CLIENT_ID が GOOGLE_IOS_CLIENT_ID の逆形と一致しません。")
' $ios/Config/App.xcconfig

python3 $ios/scripts/distribute.py $config --preflight
build=$(date +%Y%m%d%H%M)
out=$ios/.build/dd/testflight-$build
mkdir -p $ios/.build/dd
mkdir $out
print -r -- $source_sha > $out/source.sha
auth=(-allowProvisioningUpdates -authenticationKeyPath $key_path -authenticationKeyID "$(field key_id)" -authenticationKeyIssuerID "$(field issuer_id)")

cd $ios
xcodegen generate
check_ios_source
xcodebuild -project FELSMATA.xcodeproj -scheme FELSMATA -configuration Release -destination 'generic/platform=iOS' \
  -derivedDataPath .build/dd -onlyUsePackageVersionsFromResolvedFile \
  -archivePath $out/FELSMATA.xcarchive CURRENT_PROJECT_VERSION=$build $auth archive > $out/archive.log 2>&1 \
  || { print "archive に失敗。ログ: $out/archive.log"; exit 1; }

python3 $ios/scripts/distribute.py $config --archive $out/FELSMATA.xcarchive $build
cat > $out/export.plist <<'PLIST'
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
	<key>method</key><string>app-store-connect</string>
	<key>destination</key><string>upload</string>
	<key>testFlightInternalTestingOnly</key><true/>
	<key>manageAppVersionAndBuildNumber</key><false/>
	<key>teamID</key><string>VNKR8Z6NX4</string>
	<key>signingStyle</key><string>automatic</string>
</dict>
</plist>
PLIST
check_ios_source
python3 $ios/scripts/distribute.py $config --preflight
xcodebuild -exportArchive -archivePath $out/FELSMATA.xcarchive -exportOptionsPlist $out/export.plist -exportPath $out $auth > $out/upload.log 2>&1 \
  || { print "アップロードに失敗。ログ: $out/upload.log"; exit 1; }
print "アップロードした: 0.2.0 ($build)。Apple の処理が終わるのを待つ（数分）。"
python3 $ios/scripts/distribute.py $config $build
