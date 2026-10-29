#!/usr/bin/env bash
# 개정 6 검사 한 종류를 실행하고 판정한다. 프로젝트 루트에서 실행한다. 개발 서버(기본 http://localhost:5180/)가 떠 있어야 한다.
#   bash _workspace/qa-probes/mcp/r6-run.sh <midstroke|autosave|transfer> [묶음]
# MCP 세션(브리지 127.0.0.1:5199)과 브라우저 탭(headless-run)을 함께 띄운 뒤 r6-check.mjs로 판정한다.
# 종료 코드: 묶음을 주면 그 묶음, 안 주면 모든 묶음이 통과할 때 0. 결과 파일은 _workspace/tmp/mcp/r6/ 아래에 남는다.
# 다른 개발 서버를 쓰려면 PXE_R6_URL=http://localhost:5181/ 처럼 준다(그 서버도 브리지 포트 5199를 보고 있어야 한다).
set -u
kind="${1:-}"
group="${2:-}"
case "$kind" in
  midstroke | autosave | transfer) ;;
  *)
    echo "사용법: bash _workspace/qa-probes/mcp/r6-run.sh <midstroke|autosave|transfer> [묶음]" >&2
    exit 2
    ;;
esac
M=.claude/skills/pixel-mcp-review/scripts
R=_workspace/tmp/mcp/r6
URL="${PXE_R6_URL:-http://localhost:5180/}"
mkdir -p "$R"

# 같은 웨이브의 항목 검증이 동시에 부를 수 있으므로 잠금 폴더로 한 번에 하나만 실행한다(최대 15분 대기).
# 잠금을 잡은 프로세스가 죽었으면 잠금을 지우고 다시 잡는다.
LOCK="$R/.run.lock"
waited=0
until mkdir "$LOCK" 2>/dev/null; do
  owner="$(cat "$LOCK/pid" 2>/dev/null || true)"
  if [ -n "$owner" ] && ! kill -0 "$owner" 2>/dev/null; then
    rm -rf "$LOCK"
    continue
  fi
  if [ "$waited" -ge 900 ]; then
    echo "다른 r6-run.sh 실행(PID ${owner:-?})이 15분 넘게 끝나지 않는다." >&2
    exit 2
  fi
  sleep 2
  waited=$((waited + 2))
done
echo $$ > "$LOCK/pid"
trap 'rm -rf "$LOCK"' EXIT

# 브리지 포트를 다른 MCP 서버(예: 실행 중인 Claude Code 세션)가 쓰고 있으면 탭이 그 서버에 붙어 결과가 섞인다
if node -e "const s=require('net').connect(5199,'127.0.0.1');s.on('connect',()=>{s.end();process.exit(0)});s.on('error',()=>process.exit(1))"; then
  echo "127.0.0.1:5199를 이미 다른 프로세스가 쓰고 있다. 그 MCP 서버를 끝낸 뒤 다시 실행한다." >&2
  exit 2
fi
if ! curl -s -o /dev/null "$URL"; then
  echo "개발 서버 $URL 이 응답하지 않는다(npm run dev -- --port 5180)." >&2
  exit 2
fi

rm -rf "${R:?}/$kind"
node "$M/mcp-session.mjs" --calls "_workspace/qa-probes/mcp/r6-$kind.json" --out "$R/$kind" > "$R/$kind.log" 2>&1 &
spid=$!
sleep 1
node .claude/skills/pixel-ux-review/scripts/headless-run.mjs "_workspace/qa-probes/browser/r6-$kind.mjs" --url "$URL" \
  > "$R/$kind-browser.json" 2> "$R/$kind-browser.stderr"
wait "$spid"
if [ -n "$group" ]; then
  node _workspace/qa-probes/mcp/r6-check.mjs "$kind" "$R/$kind" "$R/$kind-browser.json" --group "$group"
else
  node _workspace/qa-probes/mcp/r6-check.mjs "$kind" "$R/$kind" "$R/$kind-browser.json"
fi
