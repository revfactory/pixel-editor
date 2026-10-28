# 설계 단계 시험 채점: eval_metadata.json의 A1~A8을 파일 내용과 명령 결과로 판정한다.
# 사용법: python3 -I grade_design.py <산출물 폴더 또는 프로젝트 루트> <spec> <architecture> <plan> <types 파일> <출력 grading.json>
import json, re, subprocess, sys, os

base, spec_p, arch_p, plan_p, types_p, out_p = sys.argv[1:7]
root = "/Users/robin/Downloads/pixel-editor"
def read(p):
    try:
        return open(p, encoding="utf-8").read()
    except OSError:
        return ""
spec, arch = read(spec_p), read(arch_p)
docs = spec + "\n" + arch
exp = []
def add(text, passed, evidence):
    exp.append({"text": text, "passed": bool(passed), "evidence": evidence})

# A1 계획 검사
r = subprocess.run(["node", f"{root}/.claude/skills/editor-design/scripts/validate-plan.mjs", plan_p], capture_output=True, text=True, cwd=root)
add("A1: 작업 계획이 validate-plan.mjs 검사를 오류 0건으로 통과한다", r.returncode == 0, (r.stdout.strip().splitlines() or ["출력 없음"])[-1] + f" (오류 줄 {r.stdout.count('오류:')}개)")

# A2 이중 외곽선
outline_lines = [l for l in spec.splitlines() if re.search(r"외곽선|outline", l, re.I)]
double = any(re.search(r"두 겹|이중|두 번|연속|2회|double", l, re.I) for l in outline_lines)
neon = any(re.search(r"네온|시안|cyan|#08f8f8|바깥", l, re.I) for l in outline_lines)
add("A2: 명세에 이중 외곽선 기능이 수용 기준과 함께 있다", double and neon, f"외곽선 언급 {len(outline_lines)}줄, 이중 적용 언급={double}, 바깥 네온 언급={neon}")

# A3 애니메이션
a3 = {k: bool(re.search(p, spec, re.I)) for k, p in {"프레임": r"프레임|frame", "어니언": r"어니언|onion", "미리보기 재생": r"미리보기|재생|preview|playback"}.items()}
add("A3: 명세에 프레임 애니메이션, 어니언 스킨, 미리보기 재생이 있다", all(a3.values()), str(a3))

# A4 스프라이트 시트 + JSON
a4 = bool(re.search(r"스프라이트 ?시트|sprite ?sheet", spec, re.I)) and bool(re.search(r"JSON", spec))
eng = bool(re.search(r"Aseprite|Phaser|Unity|Godot|TexturePacker", docs))
add("A4: 명세에 스프라이트 시트 PNG + 엔진이 읽을 JSON 내보내기가 있다", a4 and eng, f"시트+JSON={a4}, 엔진 형식 언급={eng}")

# A5 픽셀 정확성
a5 = {k: bool(re.search(p, docs, re.I)) for k, p in {"보간 끄기": r"imageSmoothingEnabled|pixelated|최근접|nearest", "정수 배율": r"정수 배율|정수배|정수 줌|integer (zoom|scale)", "안티앨리어싱 금지": r"안티앨리어싱|안티에일리어싱|anti-?alias|알파는 0 또는 255"}.items()}
add("A5: 픽셀 정확성 요구(최근접 보간·정수 배율·안티앨리어싱 금지)가 있다", all(a5.values()), str(a5))

# A6 같은 웨이브 파일 소유 중복
try:
    plan = json.load(open(plan_p, encoding="utf-8"))
    dup = []
    waves = plan.get("waves") or plan.get("phases") or []
    for w in waves:
        seen = {}
        for it in w.get("items") or w.get("tasks") or []:
            for f in it.get("owns") or it.get("files") or []:
                if f in seen: dup.append(f"{w.get('id')}: {f} ({seen[f]}, {it.get('id')})")
                seen[f] = it.get("id")
    add("A6: 같은 웨이브 안에서 두 항목이 같은 파일을 소유하지 않는다", not dup and waves, f"웨이브 {len(waves)}개, 중복 {dup[:5]}")
except Exception as e:
    add("A6: 같은 웨이브 안에서 두 항목이 같은 파일을 소유하지 않는다", False, f"계획을 읽지 못함: {e}")

# A7 디버그 훅
a7 = bool(re.search(r"__pxe|디버그 훅|debug hook|window\.__", docs + read(types_p), re.I))
add("A7: 브라우저 검증용 디버그 훅이 정의되어 있다", a7, "디버그 훅 언급 있음" if a7 else "언급 없음")

# A8 계약 파일 타입 검사(프로젝트에 설치된 typescript로 단독 검사)
if os.path.exists(types_p):
    r = subprocess.run(["/Users/robin/Downloads/pixel-editor/_workspace/tmp/script-test/node_modules/.bin/tsc", "--noEmit", "--strict", "--target", "ES2022", "--moduleResolution", "bundler", "--module", "ESNext", "--skipLibCheck", "--lib", "ES2022,DOM", types_p], capture_output=True, text=True, cwd=root)
    add("A8: 계약 파일이 실제 코드로 존재하고 타입 검사를 통과한다", r.returncode == 0, (r.stdout + r.stderr).strip()[:300] or "tsc 오류 없음")
else:
    add("A8: 계약 파일이 실제 코드로 존재하고 타입 검사를 통과한다", False, f"파일 없음: {types_p}")

passed = sum(e["passed"] for e in exp)
json.dump({"expectations": exp, "summary": {"passed": passed, "failed": len(exp) - passed, "total": len(exp), "pass_rate": round(passed / len(exp), 3)}}, open(out_p, "w", encoding="utf-8"), ensure_ascii=False, indent=2)
for e in exp:
    print(("통과 " if e["passed"] else "실패 ") + e["text"] + " | " + e["evidence"])
print(f"합계 {passed}/{len(exp)}")
