// MCP 도구 묶음 file: 프로젝트 저장·열기, PNG·스프라이트 시트 내보내기, 팔레트 파일 저장·불러오기.
// 파일 읽기·쓰기는 대상(헤드리스·실시간)과 관계없이 이 서버 프로세스가 deps.files로만 한다.
// 실시간 대상에서는 탭에서 텍스트·base64만 받아 오므로 브라우저 내려받기·파일 선택 창이 열리지 않는다.
// MCP 서버의 파일 쓰기는 Claude Code의 파일 권한 확인을 거치지 않으므로, 쓰기 도구는 훅 함수를 부르기 전에
// files.checkWritable로 경로 제한·덮어쓰기 보호를 먼저 끝낸다. 실패한 호출이 문서나 파일을 바꾸지 않게 하기 위해서다.
// stdout은 MCP 프로토콜 전용이라 이 파일은 표준 출력에 아무것도 쓰지 않는다.
import path from 'node:path';
import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js';
import { z } from 'zod';
import { bufferApi } from '../../../src/core/buffer';
import type { PaletteFormat, PixelBuffer } from '../../../src/core/types';
import type { DebugSummary } from '../../../src/debug/types';
import { base64Api } from '../../../src/io/base64';
import { exportApi } from '../../../src/io/export';
import { paletteFilesApi } from '../../../src/io/palette-files';
import { pngApi } from '../../../src/io/png';
import { PROJECT_EXTENSION } from '../../../src/io/types';
import type { SpriteSheetLayout } from '../../../src/io/types';
import { MCP_TOOL_GROUPS, MCP_TOOL_INFO } from '../../../src/mcp/types';
import type { McpToolDeps, McpToolGroup, McpToolName } from '../../../src/mcp/types';

const PNG_EXT = '.png';
const JSON_EXT = '.json';

/** 내보내기 배율 상한. 13-3 표의 scale 1~16 */
const MAX_EXPORT_SCALE = 16;

/**
 * 내보낼 이미지 하나의 화소 수 상한(512×512 문서를 16배로 키운 8192×8192와 같다).
 * 이보다 큰 RGBA 버퍼는 수백 MB를 넘어 서버 프로세스나 브라우저 탭이 메모리 부족으로 끝날 수 있다.
 * 메모리 부족은 예외로 잡을 수 없으므로 훅을 부르기 전에 크기로 막는다
 */
const MAX_EXPORT_PIXELS = 8192 * 8192;

/** 이 묶음이 등록하는 도구 이름. MCP_TOOL_GROUPS.file과 같아야 한다(register 끝에서 확인) */
type FileToolName = 'project_save' | 'project_open' | 'export_png' | 'export_sheet' | 'palette_save' | 'palette_load';

function hasExtension(p: string, ext: string): boolean {
  return p.toLowerCase().endsWith(ext);
}

/** 확장자 오류 문구. Claude가 경로만 고쳐 다시 부를 수 있게 받은 경로와 예를 넣는다 */
function extensionError(p: string, ext: string, example: string): string {
  return `경로는 '${ext}'로 끝나야 한다: '${p}'. 예: '${example}'`;
}

type PaletteFormatChoice = { readonly ok: true; readonly format: PaletteFormat } | { readonly ok: false; readonly message: string };

/**
 * 팔레트 형식을 정한다. 확장자로 정할 수 없거나 format과 확장자가 다르면 실패다.
 * 확장자와 다른 형식으로 쓰면 다른 프로그램이 확장자를 믿고 잘못 읽는다
 */
function paletteFormatFor(p: string, format: PaletteFormat | undefined): PaletteFormatChoice {
  const byExt = paletteFilesApi.detectFormat(p);
  if (byExt === null) {
    return { ok: false, message: `팔레트 파일 경로는 '.hex' 또는 '.gpl'로 끝나야 한다: '${p}'. 예: 'palettes/hero.gpl'` };
  }
  if (format !== undefined && format !== byExt) {
    return {
      ok: false,
      message: `format '${format}'이 확장자 '.${byExt}'와 다르다: '${p}'. format을 생략하거나 확장자를 '.${format}'으로 바꾼다`,
    };
  }
  return { ok: true, format: byExt };
}

/** 내보낼 이미지 크기 검사. 넘으면 문구 */
function exportSizeError(width: number, height: number, scale: number): string | null {
  if (width * height <= MAX_EXPORT_PIXELS) return null;
  return (
    `내보낼 이미지가 ${width}×${height}로 너무 크다(최대 ${MAX_EXPORT_PIXELS}화소, 예: 8192×8192). ` +
    `scale(지금 ${scale})을 줄이거나 시트라면 layout: 'grid'로 줄을 나눈다`
  );
}

/** '.png'로 끝나는 경로의 확장자를 '.json'으로 바꾼다(대소문자 무관하게 끝 4글자를 바꾼다) */
function sheetJsonPath(pngPath: string): string {
  return pngPath.slice(0, pngPath.length - PNG_EXT.length) + JSON_EXT;
}

/** 쓰기 점검 오류 앞에 어느 파일인지 붙인다. 시트는 두 파일을 쓰므로 Claude가 어느 쪽이 문제인지 알아야 한다 */
async function checkWritableAs(deps: McpToolDeps, what: string, p: string, overwrite: boolean): Promise<string> {
  try {
    return await deps.files.checkWritable(p, overwrite);
  } catch (e) {
    throw new Error(`${what}: ${e instanceof Error ? e.message : String(e)}`);
  }
}

/** 문서 구조 요약(project_open 결과). layer_edit·frame_edit 결과와 같은 모양이다 */
function docShape(s: DebugSummary): Record<string, unknown> {
  return {
    name: s.name,
    width: s.width,
    height: s.height,
    layers: s.layers.map((l, index) => ({ index, id: l.id, name: l.name, visible: l.visible, opacity: l.opacity })),
    frames: s.frames.map((f, index) => ({ index, duration: f.duration })),
  };
}

function meta(name: FileToolName): { title: string; annotations: { readOnlyHint: true } | { destructiveHint: boolean } } {
  const info = MCP_TOOL_INFO[name];
  return {
    title: info.title,
    annotations: info.readOnly ? { readOnlyHint: true } : { destructiveHint: info.destructive },
  };
}

interface ProjectSaveArgs {
  readonly path: string;
  readonly overwrite?: boolean;
}
interface ProjectOpenArgs {
  readonly path: string;
  readonly discard?: boolean;
}
interface ExportPngArgs {
  readonly path: string;
  readonly scale?: number;
  readonly frame?: number;
  readonly layer?: number;
  readonly overwrite?: boolean;
}
interface ExportSheetArgs {
  readonly path: string;
  readonly scale?: number;
  readonly layout?: 'horizontal' | 'grid';
  readonly columns?: number;
  readonly padding?: number;
  readonly overwrite?: boolean;
}
interface PaletteSaveArgs {
  readonly path: string;
  readonly format?: PaletteFormat;
  readonly overwrite?: boolean;
}
interface PaletteLoadArgs {
  readonly path: string;
  readonly format?: PaletteFormat;
}

function register(server: McpServer, deps: McpToolDeps): readonly McpToolName[] {
  const { kit, files, router } = deps;
  const s = kit.schemas;
  const registered: McpToolName[] = [];

  const scaleSchema = (): z.ZodOptional<z.ZodNumber> =>
    z.number().int().min(1).max(MAX_EXPORT_SCALE).optional().describe('확대 배율 1~16(기본 1). 최근접 확대');
  const paletteFormatSchema = (): z.ZodOptional<z.ZodEnum<{ hex: 'hex'; gpl: 'gpl' }>> =>
    z.enum(['hex', 'gpl']).optional().describe('hex 또는 gpl. 생략하면 확장자로 정한다');

  // 처리 함수 공통 모양(13-2절 1): acquire 다음의 모든 처리를 kit.afterAcquire로 감싸고, 직접 돌려주는 실패에도 acq를 넘긴다.
  // router는 acquire에서 대상이 바뀐 사실을 한 번만 알려 주므로, 실패 결과에서 빠지면 Claude가 다른 문서를 고치는 줄 모른다(B42).
  // 파일 경로 검사(checkWritable·resolve·readText)와 탭 응답 없음·훅 Error·expectOk가 던진 Error도 afterAcquire가 acq와 함께 실패로 바꾼다.
  // 이 묶음에는 acquire 전에 하는 검사가 없다. 입력 검사도 acquire 뒤에 두어 대상이 바뀐 첫 호출의 실패에 알림이 실린다.

  // ── project_save ──
  const projectSave = async (args: ProjectSaveArgs): Promise<CallToolResult> => {
    const acq = router.acquire('project_save');
    return ((_a: unknown, f: () => Promise<CallToolResult>) => f())(acq, async () => {
      const t = acq.target;
      const before = await t.summary();
      if (!hasExtension(args.path, PROJECT_EXTENSION)) {
        return kit.fail(extensionError(args.path, PROJECT_EXTENSION, 'out/hero.pxe.json'), acq);
      }
      const overwrite = args.overwrite === true;
      await files.checkWritable(args.path, overwrite);
      // 직렬화 직전 revision. 파일을 쓰는 동안 문서가 바뀌면(실시간 탭에서 사람이 그림) 저장 표시를 하지 않는다
      const revAtSave = (await t.summary()).revision;
      const text = await t.saveProject();
      const written = await files.write(args.path, text, overwrite);
      if ((await t.summary()).revision === revAtSave) await t.saveProject({ markSaved: true });
      return kit.ok(acq, { ...(await kit.changeInfo(t, before)), path: written.path, bytes: written.bytes });
    });
  };

  // ── project_open ──
  const projectOpen = async (args: ProjectOpenArgs): Promise<CallToolResult> => {
    const acq = router.acquire('project_open');
    return ((_a: unknown, f: () => Promise<CallToolResult>) => f())(acq, async () => {
      const t = acq.target;
      const before = await t.summary();
      const abs = files.resolve(args.path);
      const text = await files.readText(args.path);
      if (before.dirty && args.discard !== true) {
        return kit.fail(
          `지금 문서 '${before.name}'(revision ${before.revision})에 저장하지 않은 변경이 있어 열지 않았다. ` +
            'project_save로 먼저 저장하거나, 변경을 버리고 열려면 discard: true로 다시 부른다',
          acq,
        );
      }
      const r = await t.loadProject(text);
      kit.expectOk(r, `프로젝트 파일을 열지 못했다(${abs}). 문서는 그대로다`);
      const after = await t.summary();
      return kit.ok(acq, { ...(await kit.changeInfo(t, before)), path: abs, ...docShape(after) });
    });
  };

  // ── export_png ──
  const exportPng = async (args: ExportPngArgs): Promise<CallToolResult> => {
    const acq = router.acquire('export_png');
    return ((_a: unknown, f: () => Promise<CallToolResult>) => f())(acq, async () => {
      const t = acq.target;
      const before = await t.summary();
      if (!hasExtension(args.path, PNG_EXT)) return kit.fail(extensionError(args.path, PNG_EXT, 'out/hero.png'), acq);
      const layerErr = kit.layerError(before, args.layer);
      if (layerErr !== null) return kit.fail(layerErr, acq);
      const frameErr = kit.frameError(before, args.frame);
      if (frameErr !== null) return kit.fail(frameErr, acq);
      const scale = args.scale ?? 1;
      const width = before.width * scale;
      const height = before.height * scale;
      const sizeErr = exportSizeError(width, height, scale);
      if (sizeErr !== null) return kit.fail(sizeErr, acq);
      const overwrite = args.overwrite === true;
      await files.checkWritable(args.path, overwrite);

      let bytes: Uint8Array;
      let out: { width: number; height: number };
      if (args.layer === undefined) {
        // 보이는 레이어 합성. 훅이 exportApi.png로 만든 바이트를 그대로 쓴다
        bytes = base64Api.decode(await t.exportPng({ scale, frame: args.frame }));
        out = { width, height };
      } else {
        // 레이어 하나: 셀 버퍼에서 직접 만든다. 숨긴 레이어도 그 레이어 화소를 내보낸다(합성은 숨긴 레이어를 뺀다)
        const cel = await t.celCopy({ layer: args.layer, frame: args.frame });
        const buf: PixelBuffer = { width: cel.width, height: cel.height, data: Uint8ClampedArray.from(cel.data) };
        const scaled = bufferApi.scaleNearest(buf, scale);
        bytes = pngApi.encode(scaled);
        out = { width: scaled.width, height: scaled.height };
      }
      const written = await files.write(args.path, bytes, overwrite);
      return kit.ok(acq, {
        ...(await kit.changeInfo(t, before)),
        path: written.path,
        bytes: written.bytes,
        width: out.width,
        height: out.height,
      });
    });
  };

  // ── export_sheet ──
  const exportSheet = async (args: ExportSheetArgs): Promise<CallToolResult> => {
    const acq = router.acquire('export_sheet');
    return ((_a: unknown, f: () => Promise<CallToolResult>) => f())(acq, async () => {
      const t = acq.target;
      const before = await t.summary();
      if (!hasExtension(args.path, PNG_EXT)) {
        return kit.fail(extensionError(args.path, PNG_EXT, 'out/hero-sheet.png'), acq);
      }
      const kind = args.layout ?? 'horizontal';
      let layout: SpriteSheetLayout;
      if (kind === 'grid') {
        if (args.columns === undefined) {
          return kit.fail("layout 'grid'에는 columns(열 수 1~1024)가 필요하다. 예: {layout: 'grid', columns: 3}", acq);
        }
        layout = { kind: 'grid', columns: args.columns };
      } else {
        // 무시하고 넘어가면 Claude가 열 수가 적용된 줄로 안다
        if (args.columns !== undefined) {
          return kit.fail(
            "layout 'horizontal'은 columns를 받지 않는다(가로 한 줄). 여러 줄로 나누려면 layout: 'grid'와 columns를 준다",
            acq,
          );
        }
        layout = { kind: 'horizontal' };
      }
      const scale = args.scale ?? 1;
      const padding = args.padding ?? 0;
      const planned = exportApi.sheetLayout(before.frames.length, before.width, before.height, { scale, layout, padding });
      const sizeErr = exportSizeError(planned.width, planned.height, scale);
      if (sizeErr !== null) return kit.fail(sizeErr, acq);

      const overwrite = args.overwrite === true;
      const jsonPath = sheetJsonPath(args.path);
      // 두 파일을 모두 점검한 뒤에야 쓴다. 하나만 쓰고 멈추면 PNG와 JSON이 서로 다른 시트를 가리킨다
      const pngAbs = await checkWritableAs(deps, '시트 PNG를 쓸 수 없다', args.path, overwrite);
      await checkWritableAs(deps, '시트 JSON을 쓸 수 없다', jsonPath, overwrite);

      const sheet = await t.exportSheet({ scale, layout, padding });
      // 훅은 문서 이름으로 PNG 이름을 정하므로, 엔진이 JSON에서 PNG를 찾도록 실제로 쓴 파일 이름으로 바꾼다
      const json = { ...sheet.json, meta: { ...sheet.json.meta, image: path.basename(pngAbs) } };
      const png = await files.write(args.path, base64Api.decode(sheet.png), overwrite);
      const jsonWritten = await files.write(jsonPath, JSON.stringify(json, null, 2), overwrite);
      return kit.ok(acq, {
        ...(await kit.changeInfo(t, before)),
        png: { path: png.path, bytes: png.bytes },
        json: { path: jsonWritten.path, bytes: jsonWritten.bytes },
        size: { w: json.meta.size.w, h: json.meta.size.h },
        frames: json.frames.length,
      });
    });
  };

  // ── palette_save ──
  const paletteSave = async (args: PaletteSaveArgs): Promise<CallToolResult> => {
    const acq = router.acquire('palette_save');
    return ((_a: unknown, f: () => Promise<CallToolResult>) => f())(acq, async () => {
      const t = acq.target;
      const before = await t.summary();
      const choice = paletteFormatFor(args.path, args.format);
      if (!choice.ok) return kit.fail(choice.message, acq);
      const format = choice.format;
      const overwrite = args.overwrite === true;
      await files.checkWritable(args.path, overwrite);
      const text = await t.savePalette(format);
      const written = await files.write(args.path, text, overwrite);
      return kit.ok(acq, {
        ...(await kit.changeInfo(t, before)),
        path: written.path,
        bytes: written.bytes,
        format,
        colors: before.palette.length,
      });
    });
  };

  // ── palette_load ──
  const paletteLoad = async (args: PaletteLoadArgs): Promise<CallToolResult> => {
    const acq = router.acquire('palette_load');
    return ((_a: unknown, f: () => Promise<CallToolResult>) => f())(acq, async () => {
      const t = acq.target;
      const before = await t.summary();
      const choice = paletteFormatFor(args.path, args.format);
      if (!choice.ok) return kit.fail(choice.message, acq);
      const format = choice.format;
      const abs = files.resolve(args.path);
      const text = await files.readText(args.path);
      const r = await t.loadPalette(text, format);
      kit.expectOk(r, `팔레트 파일을 불러오지 못했다(${abs}). 팔레트는 그대로다`);
      const after = await t.summary();
      const body: Record<string, unknown> = { ...(await kit.changeInfo(t, before)), path: abs, format, palette: after.palette };
      if (r.message !== undefined) body.message = r.message;
      return kit.ok(acq, body);
    });
  };

  const registrars: Readonly<Record<FileToolName, () => void>> = {
    project_save: () =>
      server.registerTool(
        'project_save',
        {
          ...meta('project_save'),
          description:
            '지금 문서를 프로젝트 파일(.pxe.json)로 저장한다. 레이어·프레임·팔레트·태그를 모두 담아 project_open으로 그대로 다시 연다. ' +
            '돌려주는 값: 절대 경로(path), bytes, 저장 뒤 dirty. 경로는 프로젝트 폴더 기준 상대 경로이고 폴더 밖은 거부한다. ' +
            '헤드리스 문서는 서버가 끝나면 사라지므로 저장해 둔다.',
          inputSchema: {
            path: s.path("'.pxe.json'으로 끝나는 경로(예: 'out/hero.pxe.json')"),
            overwrite: s.overwrite(),
          },
        },
        kit.guard(projectSave),
      ),
    project_open: () =>
      server.registerTool(
        'project_open',
        {
          ...meta('project_open'),
          description:
            '프로젝트 파일(.pxe.json)을 읽어 지금 문서를 통째로 바꾼다. 실행 취소 기록도 새로 시작한다. ' +
            '돌려주는 값: name, width, height, layers(0이 맨 아래), frames. 저장하지 않은 변경(dirty)이 있으면 거부하므로 ' +
            'project_save로 먼저 저장하거나 discard: true를 준다.',
          inputSchema: {
            path: s.path("열 파일 경로(예: 'out/hero.pxe.json')"),
            discard: z.boolean().optional().describe('true면 저장 안 한 변경을 버리고 연다(기본 false)'),
          },
        },
        kit.guard(projectOpen),
      ),
    export_png: () =>
      server.registerTool(
        'export_png',
        {
          ...meta('export_png'),
          description:
            '한 프레임을 PNG 파일로 내보낸다. 보이는 레이어를 합성하고 정수 배율 최근접 확대만 쓴다(번짐 없음). ' +
            'layer를 주면 그 레이어 하나만(숨긴 레이어도) 내보낸다. 돌려주는 값: 절대 경로, bytes, width·height. ' +
            'frame을 생략하면 활성 프레임이다. 모든 프레임을 한 장에 담으려면 export_sheet를 쓴다.',
          inputSchema: {
            path: s.path("'.png'로 끝나는 경로(예: 'out/hero.png')"),
            scale: scaleSchema(),
            frame: s.frame(),
            layer: s.layer().describe('이 레이어만 내보낸다(0이 맨 아래). 생략하면 합성'),
            overwrite: s.overwrite(),
          },
        },
        kit.guard(exportPng),
      ),
    export_sheet: () =>
      server.registerTool(
        'export_sheet',
        {
          ...meta('export_sheet'),
          description:
            '모든 프레임을 스프라이트 시트 PNG와 좌표 JSON(Aseprite 배열 형식, 엔진 가져오기용)으로 내보낸다. ' +
            'JSON은 같은 이름의 .json에 쓰고 meta.image는 PNG 파일 이름이다. ' +
            '돌려주는 값: png·json의 경로와 bytes, 시트 size, 프레임 수. 기본은 가로 한 줄, 배율 1, 간격 0. ' +
            '두 파일 중 하나라도 있으면 overwrite: true가 필요하다.',
          inputSchema: {
            path: s.path("'.png'로 끝나는 시트 경로(예: 'out/run-sheet.png')"),
            scale: scaleSchema(),
            layout: z.enum(['horizontal', 'grid']).optional().describe('horizontal(한 줄, 기본) 또는 grid'),
            columns: z.number().int().min(1).max(1024).optional().describe('grid의 열 수 1~1024. grid에 필수'),
            padding: z.number().int().min(0).max(64).optional().describe('프레임 사이 간격(px) 0~64, 기본 0'),
            overwrite: s.overwrite(),
          },
        },
        kit.guard(exportSheet),
      ),
    palette_save: () =>
      server.registerTool(
        'palette_save',
        {
          ...meta('palette_save'),
          description:
            '지금 팔레트를 .hex(한 줄에 rrggbb) 또는 .gpl(GIMP·Aseprite) 파일로 저장한다. 알파는 버리고 RGB만 쓴다. ' +
            '돌려주는 값: 절대 경로, bytes, 색 수(colors). format을 생략하면 확장자로 정한다. ' +
            '다시 불러오려면 palette_load, 색을 하나씩 고치려면 palette_edit를 쓴다.',
          inputSchema: {
            path: s.path("'.hex' 또는 '.gpl'로 끝나는 경로(예: 'out/hero.gpl')"),
            format: paletteFormatSchema(),
            overwrite: s.overwrite(),
          },
        },
        kit.guard(paletteSave),
      ),
    palette_load: () =>
      server.registerTool(
        'palette_load',
        {
          ...meta('palette_load'),
          description:
            '팔레트 파일(.hex·.gpl)을 읽어 지금 팔레트를 통째로 바꾼다. 중복 색은 한 번만 넣고 그림의 화소는 바꾸지 않는다. ' +
            "실행 취소 한 단계다(edit_undo). 돌려주는 값: 바뀐 palette('#rrggbb' 목록). format을 생략하면 확장자로 정한다. " +
            '색을 하나씩 고치려면 palette_edit를 쓴다.',
          inputSchema: {
            path: s.path("'.hex' 또는 '.gpl' 파일 경로(예: 'palettes/hero.hex')"),
            format: paletteFormatSchema(),
          },
        },
        kit.guard(paletteLoad),
      ),
  };

  // 계약의 묶음 목록이 등록 순서와 범위를 정한다. 목록과 구현이 어긋나면 서버 조립 때 바로 알린다
  for (const name of MCP_TOOL_GROUPS.file) {
    if (!isFileToolName(name)) throw new Error(`file 묶음에 구현이 없는 도구다: ${name}`);
    registrars[name]();
    registered.push(name);
  }
  const extra = FILE_TOOL_NAMES.filter((n) => !MCP_TOOL_GROUPS.file.includes(n));
  if (extra.length > 0) throw new Error(`MCP_TOOL_GROUPS.file에 없는 도구를 구현했다: ${extra.join(', ')}`);
  return registered;
}

const FILE_TOOL_NAMES: readonly FileToolName[] = [
  'project_save',
  'project_open',
  'export_png',
  'export_sheet',
  'palette_save',
  'palette_load',
];

function isFileToolName(name: McpToolName): name is FileToolName {
  return FILE_TOOL_NAMES.some((n) => n === name);
}

export const fileTools: McpToolGroup = { id: 'file', register };
