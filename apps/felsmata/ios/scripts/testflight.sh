#!/bin/zsh
# FELSMATA 0.2.0 を署名して App Store Connect に上げる。内部テスターへの配布は App Store Connect の画面で行う。
# App Store Connect の API キーは、旧ツールと同じ設定ファイルから場所と ID だけを読む（鍵の中身は読まない）。
set -eu
ios=${0:A:h:h}
config=${FELSMATA_TESTFLIGHT_CONFIG:-"$HOME/Library/Application Support/FELSMATA-TestFlight/config.json"}
[[ -f $config ]] || { print "設定が見つからない: $config"; exit 1; }
field() { python3 -c 'import json,sys; print(json.load(open(sys.argv[1]))["api_key"][sys.argv[2]])' $config $1; }
key_path=${$(field path)/#\~/$HOME}
[[ -f $key_path ]] || { print "API キーのファイルが見つからない。"; exit 1; }
[[ -f $ios/Config/App.xcconfig ]] || { print "Config/App.xcconfig がない。scripts/morning.sh 5 を先に。"; exit 1; }
grep -q 'REPLACE' $ios/Config/App.xcconfig && { print "Config/App.xcconfig に REPLACE が残っている。"; exit 1; }

build=$(date +%Y%m%d%H%M)
out=$ios/.build/testflight-$build
mkdir -p $out
auth=(-allowProvisioningUpdates -authenticationKeyPath $key_path -authenticationKeyID "$(field key_id)" -authenticationKeyIssuerID "$(field issuer_id)")

cd $ios
xcodegen generate
xcodebuild -project FELSMATA.xcodeproj -scheme FELSMATA -configuration Release -destination 'generic/platform=iOS' \
  -archivePath $out/FELSMATA.xcarchive CURRENT_PROJECT_VERSION=$build $auth archive > $out/archive.log 2>&1 \
  || { print "archive に失敗。ログ: $out/archive.log"; exit 1; }

cat > $out/export.plist <<'PLIST'
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
	<key>method</key><string>app-store-connect</string>
	<key>destination</key><string>upload</string>
	<key>teamID</key><string>VNKR8Z6NX4</string>
	<key>signingStyle</key><string>automatic</string>
</dict>
</plist>
PLIST
xcodebuild -exportArchive -archivePath $out/FELSMATA.xcarchive -exportOptionsPlist $out/export.plist -exportPath $out $auth > $out/upload.log 2>&1 \
  || { print "アップロードに失敗。ログ: $out/upload.log"; exit 1; }
print "アップロードした: 0.2.0 ($build)。処理が終わると App Store Connect の TestFlight に出る。"
open "https://appstoreconnect.apple.com/apps/6829217374/testflight/ios"
