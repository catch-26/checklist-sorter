#!/usr/bin/env bash
set -uo pipefail
OUT="${OUT_DIR:?}"
mkdir -p "$OUT"
PKG=net.cozic.joplin
DATA=/data/data/$PKG
adb root
sleep 3
adb wait-for-device
adb shell setenforce 0
adb shell getprop ro.build.version.release
adb shell dumpsys package com.google.android.webview | grep -m2 versionName
adb install -r -g joplin.apk
adb logcat -c
adb logcat -v threadtime > "$OUT/logcat.txt" 2>&1 &
adb shell monkey -p $PKG -c android.intent.category.LAUNCHER 1
sleep 45
adb exec-out screencap -p > "$OUT/first-launch.png"
adb shell uiautomator dump /sdcard/ui.xml >/dev/null 2>&1
adb pull /sdcard/ui.xml "$OUT/ui-first-launch.xml"
adb shell am force-stop $PKG
sleep 2
adb shell "find $DATA -maxdepth 2 | head -60"
PLUGINS=$DATA/files/plugins
adb shell mkdir -p $PLUGINS
adb push plugin.jpl $PLUGINS/io.github.catch-26.checklist-sorter.jpl
DB=$(adb shell "ls $DATA/databases/ | grep -m1 -E '^joplin.*sqlite$'" | tr -d '\r')
echo "db: $DB"
mkdir -p dbtmp
for f in "$DB" "$DB-wal" "$DB-shm" "$DB-journal"; do adb pull "$DATA/databases/$f" dbtmp/ 2>/dev/null || true; done
python3 - "dbtmp/$DB" <<'PY'
import sqlite3, sys
c = sqlite3.connect(sys.argv[1])
c.execute("PRAGMA wal_checkpoint(FULL)")
for k, v in [("plugins.pluginSupportEnabled", "1"), ("plugins.enableWebviewDebugging", "1"), ("editor.codeView", "1")]:
    c.execute("INSERT OR REPLACE INTO settings (key, value) VALUES (?, ?)", (k, v))
c.commit()
c.execute("PRAGMA journal_mode=DELETE")
print(c.execute("SELECT key, value FROM settings WHERE key LIKE 'plugins.%' OR key LIKE 'editor.%' OR key = 'noteVisiblePanes'").fetchall())
c.close()
PY
adb shell rm -f "$DATA/databases/$DB-wal" "$DATA/databases/$DB-shm" "$DATA/databases/$DB-journal"
adb push "dbtmp/$DB" "$DATA/databases/$DB"
OWNER=$(adb shell stat -c %u $DATA | tr -d '\r')
adb shell chown -R $OWNER:$OWNER $DATA/files $DATA/databases
adb shell restorecon -R $DATA
adb shell monkey -p $PKG -c android.intent.category.LAUNCHER 1
sleep 40
node e2e/android.mjs
rc=$?
adb shell am force-stop $PKG
sleep 1
adb pull $DATA/databases/log.sqlite "$OUT/" 2>/dev/null || adb shell "ls $DATA/databases"
if [ -f "$OUT/log.sqlite" ]; then
  python3 - "$OUT/log.sqlite" "$OUT/joplin-mobile-log.txt" <<'PY'
import sqlite3, sys, datetime
c = sqlite3.connect(sys.argv[1])
cols = [r[1] for r in c.execute("PRAGMA table_info(logs)")]
rows = c.execute("SELECT * FROM logs ORDER BY id").fetchall()
with open(sys.argv[2], "w") as f:
    for r in rows:
        d = dict(zip(cols, r))
        ts = datetime.datetime.utcfromtimestamp(d.get("timestamp", 0) / 1000).isoformat(timespec="milliseconds")
        f.write(f"{ts} L{d.get('level')} {d.get('message')}\n")
PY
  rm -f "$OUT/log.sqlite"
fi
kill %1 2>/dev/null
exit $rc
