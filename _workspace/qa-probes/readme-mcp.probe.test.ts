// QA 확인용(readme-mcp 1회차): README.md 수용 기준 1~5를 구현 담당의 검사 스크립트와 별개로 다시 확인한다.
// 표 칸은 GFM 규칙대로 센다: 인라인 코드 안의 `|`도 칸 구분자이고, `\|`만 구분자가 아니다.
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { MCP_TOOL_GROUPS, MCP_TOOL_NAMES } from '../../src/mcp/types';

const md = readFileSync(new URL('../../README.md', import.meta.url), 'utf8');
const lines = md.split('\n');

type Line = { i: number; l: string };
const outside: Line[] = [];
const fenceLines: number[] = [];
{
  let open: string | null = null;
  for (const [i, l] of lines.entries()) {
    const m = /^ {0,3}(`{3,}|~{3,})(.*)$/.exec(l);
    if (m) {
      const marker = m[1];
      if (open === null) {
        open = marker;
        fenceLines.push(i);
        continue;
      }
      // 닫는 줄: 같은 문자, 같거나 긴 길이, 뒤에 정보 문자열 없음
      if (marker[0] === open[0] && marker.length >= open.length && m[2].trim() === '') {
        open = null;
        fenceLines.push(i);
        continue;
      }
    }
    if (open === null) outside.push({ i, l });
  }
  if (open !== null) fenceLines.push(-1);
}

const h2 = outside.filter((x) => /^## /.test(x.l));
function section(pred: (l: string) => boolean): string {
  const start = h2.find((x) => pred(x.l));
  if (!start) return '';
  const next = h2.find((x) => x.i > start.i);
  return lines.slice(start.i, next ? next.i : lines.length).join('\n');
}

function gfmCells(l: string): number {
  let s = l.trim();
  if (s.startsWith('|')) s = s.slice(1);
  if (s.endsWith('|') && !s.endsWith('\\|')) s = s.slice(0, -1);
  let n = 1;
  for (let k = 0; k < s.length; k++) {
    if (s[k] === '\\') {
      k++;
      continue;
    }
    if (s[k] === '|') n++;
  }
  return n;
}

describe('readme-mcp 수용 기준', () => {
  it('기준 1: MCP가 든 2단계 제목이 정확히 하나이고, 그 절에 열 낱말이 모두 있다', () => {
    const mcpH2 = h2.filter((x) => x.l.includes('MCP'));
    expect(mcpH2.map((x) => x.l)).toEqual(['## Claude Code에서 쓰기(MCP)']);
    const sec = section((l) => l.includes('MCP'));
    const words = ['/mcp', '승인', 'npm run dev', 'npm run mcp', '.mcp.json', 'pixel-editor', 'Claude 연결됨', 'editor_status', 'editor_target', 'project_save'];
    expect(words.filter((w) => !sec.includes(w))).toEqual([]);
  });

  it('기준 2: MCP_TOOL_NAMES 31개가 모두 백틱 이름으로 나오고, 도구 표가 묶음별로 정확히 31행이다', () => {
    expect(MCP_TOOL_NAMES.length).toBe(31);
    expect(MCP_TOOL_NAMES.filter((n) => !md.includes('`' + n + '`'))).toEqual([]);
    const label: Record<string, string> = { doc: '문서', draw: '그리기', struct: '구조', read: '읽기', file: '파일' };
    const rows = outside
      .map((x) => /^\| (문서|그리기|구조|읽기|파일) \| `([a-z_]+)` \|/.exec(x.l))
      .filter((m): m is RegExpExecArray => m !== null)
      .map((m) => [m[1], m[2]] as const);
    expect(rows.length).toBe(31);
    expect(new Set(rows.map((r) => r[1])).size).toBe(31);
    for (const [g, names] of Object.entries(MCP_TOOL_GROUPS)) {
      expect(rows.filter((r) => r[0] === label[g]).map((r) => r[1])).toEqual([...names]);
    }
  });

  it('기준 3: 환경 변수 세 개와 5199, (0,0), #rrggbb, 0이 맨 아래', () => {
    const words = ['PXE_MCP_PORT', 'PXE_MCP_ROOT', 'PXE_MCP_TARGET', '5199', '(0,0)', '#rrggbb', '0이 맨 아래'];
    expect(words.filter((w) => !md.includes(w))).toEqual([]);
  });

  it('기준 4: 기존 2단계 제목 10개가 남고 폴더 구조에 src/mcp, 검사 명령에 mcp-coverage.mjs', () => {
    const titles = ['설명', '요구 사항', '실행 방법', '검사 명령', '주요 기능', '게임 엔진', '단축키', '폴더 구조', '기술 구성', '개발 기록'];
    expect(titles.filter((t) => !h2.some((x) => x.l.slice(3).startsWith(t)))).toEqual([]);
    expect(section((l) => l.startsWith('## 폴더 구조'))).toContain('src/mcp');
    expect(section((l) => l.startsWith('## 검사 명령'))).toContain('mcp-coverage.mjs');
  });

  it('기준 5: 코드 블록 여닫는 줄이 짝을 이루고, 모든 표 행의 칸 수(GFM 규칙)가 머리 행과 같다', () => {
    expect(fenceLines).not.toContain(-1);
    expect(fenceLines.length % 2).toBe(0);
    const bad: string[] = [];
    let tables = 0;
    for (let k = 0; k < outside.length - 1; k++) {
      const head = outside[k];
      const sep = outside[k + 1];
      if (!/^\|/.test(head.l) || !/^\|\s*:?-{3,}/.test(sep.l) || sep.i !== head.i + 1) continue;
      tables++;
      const n = gfmCells(head.l);
      let j = k + 1;
      while (j < outside.length && /^\|/.test(outside[j].l) && outside[j].i === head.i + (j - k)) {
        const c = gfmCells(outside[j].l);
        if (c !== n) bad.push(`${outside[j].i + 1}행 ${c}칸(머리 ${n}칸)`);
        j++;
      }
      k = j - 1;
    }
    expect(tables).toBe(13);
    expect(bad).toEqual([]);
  });

  it('참고: 목록 바로 다음 줄에 빈 줄 없이 문단이 오면 마지막 목록 항목에 붙는다(게으른 이어짐)', () => {
    const lazy: number[] = [];
    for (let k = 1; k < outside.length; k++) {
      const prev = outside[k - 1];
      const cur = outside[k];
      if (cur.i !== prev.i + 1) continue;
      if (/^(\s*[-*+] |\s*\d+\. )/.test(prev.l) && cur.l.trim() !== '' && !/^(\s*[-*+] |\s*\d+\. |\s{2,}|#|\|)/.test(cur.l)) lazy.push(cur.i + 1);
    }
    // 이 단언은 결함을 기록하려는 것이다. 결과 줄 번호를 판정 근거로 쓴다.
    expect(lazy).toEqual([179]);
  });
});
