// QA 확인용(fix-readme-mcp-r6 1회차): README.md 수용 기준 1·2를 구현 담당의 점검 스크립트와 별개로 다시 확인한다.
// 표 칸은 GFM 규칙대로 센다: 인라인 코드 안의 `|`도 칸 구분자이고, `\|`만 구분자가 아니다.
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { MCP_TOOL_NAMES } from '../../src/mcp/types';
import { BRIDGE_BUSY_MESSAGE, BRIDGE_BUSY_WAIT_MS, BRIDGE_BUSY_POLL_MS } from '../../src/debug/types';
import { TARGET_TRANSFER_DIRTY_MESSAGE } from '../../src/mcp/types';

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
const mcp = section((l) => l.includes('MCP'));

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

/** 이스케이프되지 않은 백틱 수 */
function backticks(l: string): number {
  let n = 0;
  for (let k = 0; k < l.length; k++) {
    if (l[k] === '\\') {
      k++;
      continue;
    }
    if (l[k] === '`') n++;
  }
  return n;
}

/** 코드 스팬을 지운 줄(백틱 짝이 맞는 줄에서만 쓴다) */
function stripCode(l: string): string {
  return l.replace(/`[^`]*`/g, '');
}

describe('fix-readme-mcp-r6 수용 기준 1', () => {
  it('MCP 절에 다섯 문자열이 있다', () => {
    const words = ['8초', 'summary.autosave', 'discard: true', 'targetSwitched', 'edit_undo'];
    expect(words.filter((w) => !mcp.includes(w))).toEqual([]);
  });

  it('개정 5의 설치·등록·도구 목록 내용이 남아 있다(소제목, 낱말, 도구 표 31행)', () => {
    const subs = [
      '### 처음 연결하기',
      '### 실시간 대상과 헤드리스 대상',
      '### 도구 목록',
      '### 좌표·색·레이어 규칙',
      '### Claude에게 요청하는 예',
      '### 환경 변수',
      '### 파일 경로 규칙',
      '### 문제 해결',
    ];
    expect(subs.filter((s) => !mcp.includes(s + '\n'))).toEqual([]);
    const words = ['/mcp', '승인', 'npm install', 'npm run dev', 'npm run mcp', '.mcp.json', 'pixel-editor', 'Claude 연결됨', 'node --import tsx src/mcp/server.ts', 'TSX_DISABLE_CACHE', 'claude mcp reset-project-choices'];
    expect(words.filter((w) => !mcp.includes(w))).toEqual([]);
    const rows = outside.filter((x) => /^\| (문서|그리기|구조|읽기|파일) \| `([a-z_]+)` \|/.test(x.l));
    expect(rows.length).toBe(31);
    expect(MCP_TOOL_NAMES.filter((n) => !rows.some((r) => r.l.includes('`' + n + '`')))).toEqual([]);
  });

  it('문서에 적은 오류 문구·수치가 계약 상수와 같다', () => {
    expect(BRIDGE_BUSY_WAIT_MS).toBe(8000);
    expect(BRIDGE_BUSY_POLL_MS).toBe(50);
    // README는 첫 문장을 그대로 옮겼다고 적는다
    const firstSentence = BRIDGE_BUSY_MESSAGE.slice(0, BRIDGE_BUSY_MESSAGE.indexOf('.') + 1);
    expect(mcp).toContain(`"${firstSentence}"`);
    expect(mcp).toContain(`"${TARGET_TRANSFER_DIRTY_MESSAGE}"`);
  });
});

describe('fix-readme-mcp-r6 수용 기준 2(Markdown)', () => {
  it('코드 블록 여닫는 줄이 짝을 이룬다', () => {
    expect(fenceLines).not.toContain(-1);
    expect(fenceLines.length % 2).toBe(0);
  });

  it('모든 표 행의 칸 수(GFM 규칙)가 머리 행과 같고 구분 행이 있다', () => {
    const bad: string[] = [];
    let tables = 0;
    for (let k = 0; k < outside.length - 1; k++) {
      const head = outside[k];
      const sep = outside[k + 1];
      if (!/^\|/.test(head.l) || sep.i !== head.i + 1) continue;
      if (!/^\|\s*:?-{3,}/.test(sep.l)) {
        bad.push(`${head.i + 1}행: 구분 행 없음`);
        continue;
      }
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

  it('줄마다 백틱 짝이 맞고, 코드 밖 ** 짝이 맞는다', () => {
    const oddTicks = outside.filter((x) => backticks(x.l) % 2 === 1).map((x) => x.i + 1);
    expect(oddTicks).toEqual([]);
    const oddBold = outside.filter((x) => (stripCode(x.l).match(/\*\*/g) ?? []).length % 2 === 1).map((x) => x.i + 1);
    expect(oddBold).toEqual([]);
  });

  it('코드 밖에서 취소선으로 읽힐 물결표 쌍, 링크로 읽힐 대괄호, HTML로 읽힐 꺾쇠가 없다', () => {
    // 같은 줄(문단·표 칸)의 코드 밖 물결표 2개 이상은 GFM에서 취소선이 될 수 있다
    const tilde = outside
      .flatMap((x) => (/^\|/.test(x.l) ? stripCode(x.l).split('|') : [stripCode(x.l)]).map((c) => ({ i: x.i, c })))
      .filter((x) => (x.c.match(/(?<!\\)~/g) ?? []).length >= 2)
      .map((x) => x.i + 1);
    expect(tilde).toEqual([]);
    const link = outside.filter((x) => /(?<!\\)\[[^\]]*\](\(|\[)/.test(stripCode(x.l))).map((x) => x.i + 1);
    expect(link).toEqual([]);
    // 줄 28의 <http://localhost:5173/>은 CommonMark 자동 링크라 뺀다
    const html = outside.filter((x) => /<(?!https?:)[A-Za-z/!]/.test(stripCode(x.l))).map((x) => x.i + 1);
    expect(html).toEqual([]);
  });

  it('제목 앞뒤에 빈 줄이 있고, 목록 뒤 게으른 이어짐이 없다', () => {
    const bad: number[] = [];
    for (const x of outside) {
      if (!/^#{1,6} /.test(x.l)) continue;
      if (x.i > 0 && lines[x.i - 1].trim() !== '') bad.push(x.i + 1);
      if (x.i + 1 < lines.length && lines[x.i + 1].trim() !== '') bad.push(x.i + 1);
    }
    expect(bad).toEqual([]);
    const lazy: number[] = [];
    for (let k = 1; k < outside.length; k++) {
      const prev = outside[k - 1];
      const cur = outside[k];
      if (cur.i !== prev.i + 1) continue;
      if (/^(\s*[-*+] |\s*\d+\. )/.test(prev.l) && cur.l.trim() !== '' && !/^(\s*[-*+] |\s*\d+\. |\s{2,}|#|\|)/.test(cur.l)) lazy.push(cur.i + 1);
    }
    expect(lazy).toEqual([]);
  });
});
