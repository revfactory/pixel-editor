#!/usr/bin/env bash
# 통합 검증(개정 6): MCP 세션 호출 목록과 브라우저 시나리오 한 쌍을 실행한다. 프로젝트 루트에서 실행한다.
#   bash _workspace/qa-probes/mcp-int/qa-r6-pair.sh <호출 목록 JSON> <브라우저 시나리오 .mjs> <결과 이름>
# 브리지 포트는 PXE_MCP_PORT(기본 5199), 개발 서버는 PXE_R6_URL(기본 http://localhost:5180/).
# 다른 검토 담당의 5180 탭이 붙지 않게 하려면 PXE_MCP_PORT=5198로 띄운 개발 서버(5181)와 함께
#   PXE_MCP_PORT=5198 PXE_R6_URL=http://localhost:5181/ bash ... 처럼 실행한다.
# r6-run.sh와 같은 잠금 폴더(_workspace/tmp/mcp/r6/.run.lock)를 잡아 한 번에 하나만 실행한다.
# 결과: _workspace/tmp/qa-int-r6/pairs/<결과 이름>/session.json, <결과 이름>-browser.json, <결과 이름>.log
set -u
calls="$1"
scenario="$2"
name="$3"
M=.claude/skills/pixel-mcp-review/scripts
URL="${PXE_R6_URL:-http://localhost:5180/}"
PORT="${PXE_MCP_PORT:-5199}"
OUT=_workspace/tmp/qa-int-r6/pairs
mkdir -p "$OUT" _workspace/tmp/mcp/r6

LOCK=_workspace/tmp/mcp/r6/.run.lock
waited=0
until mkdir "$LOCK" 2>/dev/null; do
  owner="$(cat "$LOCK/pid" 2>/dev/null || true)"
  if [ -n "$owner" ] && ! kill -0 "$owner" 2>/dev/null; then
    rm -rf "$LOCK"
    continue
  fi
  if [ "$waited" -ge 900 ]; then
    echo "잠금을 15분 넘게 얻지 못했다(PID ${owner:-?})." >&2
    exit 2
  fi
  sleep 2
  waited=$((waited + 2))
done
echo $$ > "$LOCK/pid"
trap 'rm -rf "$LOCK"' EXIT

if node -e "const s=require('net').connect(Number(process.argv[1]),'127.0.0.1');s.on('connect',()=>{s.end();process.exit(0)});s.on('error',()=>process.exit(1))" "$PORT"; then
  echo "127.0.0.1:$PORT를 다른 프로세스가 쓰고 있다." >&2
  exit 2
fi

rm -rf "${OUT:?}/$name"
PXE_MCP_PORT="$PORT" node "$M/mcp-session.mjs" --calls "$calls" --out "$OUT/$name" > "$OUT/$name.log" 2>&1 &
spid=$!
sleep 1
node .claude/skills/pixel-ux-review/scripts/headless-run.mjs "$scenario" --url "$URL" > "$OUT/$name-browser.json" 2> "$OUT/$name-browser.stderr"
bstatus=$?
wait "$spid"
sstatus=$?
echo "browser_exit=$bstatus session_exit=$sstatus"
