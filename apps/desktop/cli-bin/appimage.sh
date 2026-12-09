unset APPIMAGE_EXTRACT_AND_RUN
work=$(mktemp -d) || exit 1
trap '' TERM
setsid "$app" --appimage-mount >"$work/mount" 2>/dev/null &
mounter=$!
mount=
cleanup() {
  trap '' INT TERM HUP
  if [ -n "$mounter" ]; then
    [ -z "$mount" ] || fusermount3 -uz "$mount" 2>/dev/null || fusermount -uz "$mount" 2>/dev/null
    kill -HUP -"$mounter" 2>/dev/null
    i=0
    while [ "$i" -lt 20 ] && kill -0 -"$mounter" 2>/dev/null; do
      [ "$i" -ne 6 ] || kill -KILL -"$mounter" 2>/dev/null
      sleep 0.05
      i=$((i + 1))
    done
    [ -z "$mount" ] || rmdir "$mount" 2>/dev/null
  fi
  rm -rf "$work"
}
trap cleanup EXIT
trap 'exit 130' INT TERM HUP
while kill -0 "$mounter" 2>/dev/null; do
  mount=$(head -n 1 "$work/mount")
  [ -d "$mount" ] && break
  mount=
  sleep 0.05
done
if [ -z "$mount" ]; then
  wait "$mounter" 2>/dev/null
  mounter=
  (cd "$work" && "$app" --appimage-extract >/dev/null) || { echo "Could not open $app." >&2; exit 1; }
  mount="$work/squashfs-root"
fi
export APPIMAGE="$app"
{ command exec 9<&0; } 2>/dev/null || exec 9</dev/null
cli= pending=
trap 'if [ -n "$cli" ]; then kill -TERM "$cli" 2>/dev/null; else pending=TERM; fi' TERM
trap 'if [ -n "$cli" ]; then kill -HUP "$cli" 2>/dev/null; else pending=HUP; fi' HUP
trap '' INT
"$mount/resources/runtime/bin/corral" "$@" <&9 9<&- &
cli=$!
[ -z "$pending" ] || kill -"$pending" "$cli" 2>/dev/null
exec 9<&-
status=0
wait "$cli" || status=$?
while kill -0 "$cli" 2>/dev/null; do
  status=0
  wait "$cli" || status=$?
done
exit "$status"

