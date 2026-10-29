#!/usr/bin/env bash
# QA 확인용(fix-live-busy-transfer 1회차). r6-run.sh transfer와 같은 MCP 세션(r6-transfer.json)을 쓰고,
# 브라우저 쪽만 거부 확인까지 보는 qa-r6-transfer-refused.mjs로 바꿔 refused 묶음을 판정한다.
# 결과는 _workspace/tmp/qa-fix-live-busy/ 아래에 남는다. r6-run.sh와 같은 잠금을 쓴다.
set -u
M=.claude/skills/pixel-mcp-review/scripts
R=_workspace/tmp/mcp/r6
D=_workspace/tmp/qa-fix-live-busy
URL="${PXE_R6_URL:-http://localhost:5180/}"
mkdir -p "$R" "$D"
LOCK="$R/.run.lock"
waited=0
until mkdir "$LOCK" 2>/dev/null; do
  owner="$(cat "$LOCK/pid" 2>/dev/null || true)"
  if [ -n "$owner" ] && ! kill -0 "$owner" 2>/dev/null; then rm -rf "$LOCK"; continue; fi
  if [ "$waited" -ge 900 ]; then echo "잠금 대기 초과" >&2; exit 2; fi
  sleep 2; waited=$((waited + 2))
done
echo $$ > "$LOCK/pid"
trap 'rm -rf "$LOCK"' EXIT
if node -e "const s=require('net').connect(5199,'127.0.0.1');s.on('connect',()=>{s.end();process.exit(0)});s.on('error',()=>process.exit(1))"; then
  echo "127.0.0.1:5199를 이미 다른 프로세스가 쓰고 있다." >&2
  exit 2
fi
rm -rf "$D/transfer"
node "$M/mcp-session.mjs" --calls "_workspace/qa-probes/mcp/r6-transfer.json" --out "$D/transfer" > "$D/transfer.log" 2>&1 &
spid=$!
sleep 1
node .claude/skills/pixel-ux-review/scripts/headless-run.mjs "_workspace/qa-probes/browser/qa-r6-transfer-refused.mjs" --url "$URL" \
  > "$D/transfer-browser.json" 2> "$D/transfer-browser.stderr"
wait "$spid"
node _workspace/qa-probes/mcp/r6-check.mjs transfer "$D/transfer" "$D/transfer-browser.json" --group refused
