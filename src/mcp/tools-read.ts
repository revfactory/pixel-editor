// MCP 도구 묶음 read: 화소 격자 읽기, 점 화소 읽기, 셀 통계, 미리보기 이미지. 네 도구 모두 문서를 바꾸지 않는다.
// Claude가 자기가 그린 결과를 확인하고 고치는 수단이다. 그래서 읽은 형식(색 문자열, 격자+범례)을
// 그리기 도구(draw_pixel_map 등)에 그대로 다시 넣을 수 있게 맞춘다.
// 입력 검사는 훅을 부르기 전에 kit의 범위 문구로 한다. 훅 문구보다 있는 값(레이어 목록, 문서 크기)을 더 많이 담는다.
// (개정 6, B42) 대상이 필요 없는 입력 검사는 acquire 전에 kit.fail(문구)로 끝낸다(라우터가 대상을 기억하지 않아 알림이 다음 호출로 간다).
// acquire 뒤의 처리는 kit.afterAcquire로 감싸고 실패는 모두 kit.fail(문구, acq)로 돌려준다. router는 바뀐 사실을 acquire에서
// 한 번만 알려 주므로, 실패 결과에서 빠지면 Claude가 다른 문서를 읽고 있는 줄 모른다.
// 이 파일은 MCP 서버가 불러오므로 표준 출력에 쓰는 로그 함수를 부르지 않는다(stdout은 MCP 프로토콜 전용).
import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { z } from 'zod';
import type { HexColor, Rect } from '../core/types';
import { PIXEL_MAP_MAX, PREVIEW_IMAGE_SIZE, STRICT_HEX_PATTERN } from '../debug/types';
import type { CelRef } from '../debug/types';
import { MCP_TOOL_INFO } from './types';
import type { McpToolDeps, McpToolGroup, McpToolName } from './types';

/** 문서 크기 상한(1~512)에서 나오는 좌표 범위. 실제 문서 크기 검사는 처리 함수가 한다 */
const COORD_MAX = 511;
const SIZE_MAX = 512;
/** pixel_read 한 번에 읽는 점 수 상한(13-3절) */
const POINTS_MAX = 256;

const STRICT_HEX = new RegExp(STRICT_HEX_PATTERN);

/** source 'composite'에 layer를 함께 준 경우의 문구(read_pixel_map·pixel_read 공통) */
const COMPOSITE_LAYER_MESSAGE =
  "source 'composite'는 layer를 받지 않는다(보이는 레이어를 모두 합성한다). 한 레이어만 읽으려면 source를 생략한다";

function isHexColor(v: string): v is HexColor {
  return STRICT_HEX.test(v);
}

type Background = 'checker' | 'transparent' | HexColor;

/** 'checker'·'transparent'·엄격한 형식의 색이면 그 값, 아니면 null */
function toBackground(v: string): Background | null {
  if (v === 'checker' || v === 'transparent') return v;
  return isHexColor(v) ? v : null;
}

/** readOnly 도구는 readOnlyHint, 나머지는 destructiveHint(계약 MCP_TOOL_INFO 주석) */
function annotationsOf(name: McpToolName): { readOnlyHint: true } | { destructiveHint: boolean } {
  const info = MCP_TOOL_INFO[name];
  return info.readOnly ? { readOnlyHint: true } : { destructiveHint: info.destructive };
}

/**
 * 64×64로 잘렸을 때 나머지 영역을 빠짐없이, 겹치지 않게 읽을 다음 인자.
 * 오른쪽 띠(요청 높이 전체)와 아래 띠(읽은 너비만)로 나누면 같은 규칙을 되풀이해 요청 영역 전체를 덮는다
 */
function truncationHint(rect: Rect, from: Rect): string {
  const starts: string[] = [];
  const parts: string[] = [];
  const rightX = rect.x + rect.w;
  const belowY = rect.y + rect.h;
  // 한쪽만 잘렸으면 그쪽만 알린다. 남은 것이 없는 방향을 알리면 Claude가 빈 영역을 다시 읽는다
  if (from.x + from.w > rightX) {
    starts.push(`x ${rightX}`);
    parts.push(`오른쪽은 {x: ${rightX}, y: ${from.y}, width: ${from.x + from.w - rightX}, height: ${from.h}}`);
  }
  if (from.y + from.h > belowY) {
    starts.push(`y ${belowY}`);
    parts.push(`아래는 {x: ${rect.x}, y: ${belowY}, width: ${rect.w}, height: ${from.y + from.h - belowY}}`);
  }
  return (
    `한 번에 ${PIXEL_MAP_MAX}×${PIXEL_MAP_MAX}까지만 읽어 요청 영역 ${from.w}×${from.h} 중 ` +
    `(${rect.x}, ${rect.y})부터 ${rect.w}×${rect.h}만 읽었다. 나머지는 ${starts.join(' 또는 ')}부터 다시 읽는다: ` +
    `${parts.join(', ')}.`
  );
}

function register(server: McpServer, deps: McpToolDeps): readonly McpToolName[] {
  const { router, kit } = deps;
  const s = kit.schemas;
  const registered: McpToolName[] = [];

  // ── read_pixel_map ──
  server.registerTool(
    'read_pixel_map',
    {
      title: MCP_TOOL_INFO.read_pixel_map.title,
      description:
        '셀(또는 합성 결과)의 사각 영역을 문자 격자로 읽는다. rows(위→아래 행)와 legend(문자→색. 팔레트 i번 색은 i번째 문자, ' +
        `투명은 '.')를 돌려준다. 한 번에 ${PIXEL_MAP_MAX}×${PIXEL_MAP_MAX}까지 읽고 넘으면 truncatedFrom과 다음 x·y를 hint로 준다. ` +
        '생략하면 (0,0)부터 문서 끝까지, 활성 레이어·프레임. 행을 고쳐 draw_pixel_map에 그대로 넣는다.',
      inputSchema: {
        x: z.number().int().min(0).max(COORD_MAX).optional().describe('왼쪽 위 x(기본 0)'),
        y: z.number().int().min(0).max(COORD_MAX).optional().describe('왼쪽 위 y(기본 0)'),
        width: z.number().int().min(1).max(SIZE_MAX).optional().describe('가로 화소 수(기본 문서 끝까지)'),
        height: z.number().int().min(1).max(SIZE_MAX).optional().describe('세로 화소 수(기본 문서 끝까지)'),
        layer: s.layer(),
        frame: s.frame(),
        source: z.enum(['cel', 'composite']).optional().describe("'cel'(기본) 한 셀, 'composite' 보이는 레이어 합성"),
      },
      annotations: annotationsOf('read_pixel_map'),
    },
    kit.guard(async (args) => {
      // 대상이 필요 없는 검사는 acquire 전에 한다
      const source = args.source ?? 'cel';
      if (source === 'composite' && args.layer !== undefined) return kit.fail(COMPOSITE_LAYER_MESSAGE);

      const acq = router.acquire('read_pixel_map');
      return kit.afterAcquire(acq, async () => {
        const t = acq.target;
        const before = await t.summary();
        const bad =
          kit.layerError(before, args.layer) ??
          kit.frameError(before, args.frame) ??
          kit.pointError(before, { x: args.x ?? 0, y: args.y ?? 0 }, '읽을 영역 왼쪽 위');
        if (bad !== null) return kit.fail(bad, acq);

        const r = await t.readPixelMap({
          x: args.x,
          y: args.y,
          width: args.width,
          height: args.height,
          layer: args.layer,
          frame: args.frame,
          source,
        });
        const body: Record<string, unknown> = { rect: r.rect, rows: r.rows, legend: r.legend, truncatedFrom: r.truncatedFrom };
        if (r.truncatedFrom !== null) body.hint = truncationHint(r.rect, r.truncatedFrom);
        return kit.ok(acq, body);
      });
    }),
  );
  registered.push('read_pixel_map');

  // ── pixel_read ──
  server.registerTool(
    'pixel_read',
    {
      title: MCP_TOOL_INFO.pixel_read.title,
      description:
        "점마다 화소 색을 읽어 pixels [{x, y, color}]를 돌려준다. color는 '#rrggbb'(불투명) 또는 '#rrggbbaa', 투명은 '#00000000'. " +
        "source 'cel'(기본)은 한 셀(layer·frame 생략 시 활성), 'composite'는 그 프레임의 보이는 레이어 합성이다. " +
        '좌표는 왼쪽 위 (0,0)부터의 정수. 넓은 영역은 read_pixel_map을 쓴다.',
      inputSchema: {
        points: z
          .array(
            z.object({
              x: z.number().int().min(0).max(COORD_MAX).describe('x(0부터)'),
              y: z.number().int().min(0).max(COORD_MAX).describe('y(0부터, 아래로 증가)'),
            }),
          )
          .min(1)
          .max(POINTS_MAX)
          .describe(`읽을 점 1~${POINTS_MAX}개`),
        layer: s.layer(),
        frame: s.frame(),
        source: z.enum(['cel', 'composite']).optional().describe("'cel'(기본) 한 셀, 'composite' 보이는 레이어 합성"),
      },
      annotations: annotationsOf('pixel_read'),
    },
    kit.guard(async (args) => {
      const source = args.source ?? 'cel';
      if (source === 'composite' && args.layer !== undefined) return kit.fail(COMPOSITE_LAYER_MESSAGE);

      const acq = router.acquire('pixel_read');
      return kit.afterAcquire(acq, async () => {
        const t = acq.target;
        const before = await t.summary();
        const bad = kit.layerError(before, args.layer) ?? kit.frameError(before, args.frame);
        if (bad !== null) return kit.fail(bad, acq);
        for (let i = 0; i < args.points.length; i++) {
          const outside = kit.pointError(before, args.points[i], `points[${i}]`);
          if (outside !== null) return kit.fail(outside, acq);
        }

        const at: CelRef = { layer: args.layer, frame: args.frame };
        const pixels = await Promise.all(
          args.points.map(async (p, i) => {
            const color = source === 'cel' ? await t.getPixel(p.x, p.y, at) : await t.getCompositePixel(p.x, p.y, args.frame);
            // 검사를 통과했는데 null이면 그 사이 문서가 바뀐 것이다(실시간 탭에서 사람이 편집 등).
            // 던진 Error는 afterAcquire가 대상 변경 알림과 함께 실패 결과로 바꾼다
            if (color === null) {
              throw new Error(`points[${i}] (${p.x}, ${p.y})의 화소를 읽지 못했다. editor_status로 문서 크기와 레이어·프레임을 다시 확인한다`);
            }
            return { x: p.x, y: p.y, color };
          }),
        );
        return kit.ok(acq, { source, pixels });
      });
    }),
  );
  registered.push('pixel_read');

  // ── cel_inspect ──
  server.registerTool(
    'cel_inspect',
    {
      title: MCP_TOOL_INFO.cel_inspect.title,
      description:
        "화소 통계를 읽는다. scope 'cel'(기본)은 셀 하나의 hash(실행 취소 전후 비교용), alpha(투명·불투명·반투명 화소 수), " +
        "colors(색별 화소 수, 투명 제외)를, 'document'는 모든 셀 합계 colors와 활성 프레임 합성의 activeFrameAlpha를 돌려준다. " +
        'layer·frame을 생략하면 활성 셀. 반투명 화소·색 교체 결과 확인에 쓴다.',
      inputSchema: {
        layer: s.layer(),
        frame: s.frame(),
        scope: z.enum(['cel', 'document']).optional().describe("'cel'(기본) 셀 하나, 'document' 문서 전체"),
      },
      annotations: annotationsOf('cel_inspect'),
    },
    kit.guard(async (args) => {
      const scope = args.scope ?? 'cel';
      if (scope === 'document' && (args.layer !== undefined || args.frame !== undefined)) {
        return kit.fail(
          "scope 'document'는 layer·frame을 받지 않는다(모든 셀의 색 합계와 활성 프레임 합성 알파를 돌려준다). 셀 하나를 보려면 scope를 생략한다",
        );
      }

      const acq = router.acquire('cel_inspect');
      return kit.afterAcquire(acq, async () => {
        const t = acq.target;
        const before = await t.summary();
        if (scope === 'document') {
          const [colors, activeFrameAlpha] = await Promise.all([t.colorCounts('all'), t.alphaStats('composite')]);
          return kit.ok(acq, { scope, activeFrame: before.activeFrame, colors, activeFrameAlpha });
        }
        const bad = kit.layerError(before, args.layer) ?? kit.frameError(before, args.frame);
        if (bad !== null) return kit.fail(bad, acq);
        const at: CelRef = { layer: args.layer, frame: args.frame };
        const [hash, alpha, colors] = await Promise.all([t.celHash(at), t.alphaStats(at), t.colorCounts(at)]);
        return kit.ok(acq, {
          scope,
          layer: args.layer ?? before.activeLayerIndex,
          frame: args.frame ?? before.activeFrame,
          hash,
          alpha,
          colors,
        });
      });
    }),
  );
  registered.push('cel_inspect');

  // ── view_image ──
  server.registerTool(
    'view_image',
    {
      title: MCP_TOOL_INFO.view_image.title,
      description:
        '보이는 레이어 합성 결과를 정수 배율 최근접 확대한 PNG 이미지로 돌려준다(그린 결과를 눈으로 확인). ' +
        `긴 변을 maxSize(기본 ${PREVIEW_IMAGE_SIZE.default})에 맞추고 width·height·scale·frames를 함께 준다. ` +
        "frame 'all'은 모든 프레임을 가로로 잇는다. " +
        `프레임이 여러 개면 maxSize: ${PREVIEW_IMAGE_SIZE.max}, grid: false를 주면 세부가 또렷하다. ` +
        '생략하면 활성 프레임, 체커보드 배경, 배율 4 이상이면 격자선. layer를 주면 그 레이어만.',
      inputSchema: {
        frame: z
          .union([z.number().int().min(0).max(9999), z.literal('all')])
          .optional()
          .describe("프레임 번호 또는 'all'(기본 활성 프레임)"),
        layer: s.layer().describe('주면 그 레이어만(0이 맨 아래). 기본 합성'),
        background: z
          .string()
          .min(1)
          .max(16)
          .optional()
          .describe("'checker'(기본), 'transparent' 또는 색"),
        grid: z.boolean().optional().describe('화소 경계선(기본 true, 배율 4 이상)'),
        maxSize: z
          .number()
          .int()
          .min(PREVIEW_IMAGE_SIZE.min)
          .max(PREVIEW_IMAGE_SIZE.max)
          .optional()
          .describe(`긴 변 목표 px(기본 ${PREVIEW_IMAGE_SIZE.default})`),
      },
      annotations: annotationsOf('view_image'),
    },
    kit.guard(async (args) => {
      // background 형식은 대상 없이 판단할 수 있으므로 acquire 전에 거른다
      let background: Background | undefined;
      if (args.background !== undefined) {
        const bg = toBackground(args.background);
        if (bg === null) {
          return kit.fail(
            `background '${args.background}'를 알 수 없다. 'checker'(체커보드), 'transparent'(알파 그대로) 또는 ` +
              "'#rrggbb'·'#rrggbbaa' 색(예: 배경 청록 '#081818')을 쓴다",
          );
        }
        background = bg;
      }

      const acq = router.acquire('view_image');
      return kit.afterAcquire(acq, async () => {
        const t = acq.target;
        const before = await t.summary();
        const frame = args.frame;
        const bad = kit.layerError(before, args.layer) ?? (typeof frame === 'number' ? kit.frameError(before, frame) : null);
        if (bad !== null) return kit.fail(bad, acq);

        // 크기 상한(2048px)을 넘는 등 훅이 던진 Error도 afterAcquire가 acq와 함께 실패 결과로 바꾼다
        const img = await t.previewImage({ frame, layer: args.layer, background, grid: args.grid, maxSize: args.maxSize });
        return kit.image(acq, img.png, { width: img.width, height: img.height, scale: img.scale, frames: img.frames });
      });
    }),
  );
  registered.push('view_image');

  return registered;
}

export const readTools: McpToolGroup = { id: 'read', register };
