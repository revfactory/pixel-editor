// 외곽선·색 교체를 범위(EffectScope)의 여러 셀에 적용한다. 계약 밖 내부 모듈이며 actions.ts만 쓴다(결정 D16).
// 범위 전체를 트랜잭션 하나에서 처리해야 실행 취소 한 번으로 모든 셀이 함께 돌아간다.
import { outlineApi } from './outline';
import type {
  Cel,
  Command,
  EffectScope,
  FrameId,
  History,
  LayerId,
  OutlineOptions,
  PixelDocument,
  RGBA,
  Rect,
} from './types';

/** 효과를 적용할 셀 하나 */
export interface CelTarget {
  readonly layerId: LayerId;
  readonly frameId: FrameId;
}

export interface OutlineEffectResult {
  /** 모든 셀에서 칠한 화소 수의 합 */
  readonly painted: number;
  /** 모든 셀에서 캔버스 밖으로 잘린 위치 수의 합 */
  readonly clipped: number;
  /** 기록한 명령. 바뀐 화소가 없으면 null(기록도 없다) */
  readonly command: Command | null;
}

export interface ReplaceEffectResult {
  /** 모든 셀에서 바꾼 화소 수의 합 */
  readonly count: number;
  readonly command: Command | null;
}

export interface EffectsApi {
  /**
   * 범위에 해당하는 셀 목록. cel: 활성 레이어×활성 프레임, layer: 활성 레이어×모든 프레임(재생 순서),
   * frame: 모든 레이어(아래부터)×활성 프레임, all: 모든 레이어×모든 프레임.
   * 활성 레이어나 활성 프레임이 문서에 없으면 Error
   */
  scopeTargets(doc: PixelDocument, scope: EffectScope, activeLayerId: LayerId, activeFrame: number): CelTarget[];
  /** 셀마다 outlineApi.outline을 실행하고 트랜잭션 하나로 commit한다. 예외가 나면 손댄 셀을 되돌리고 다시 던진다 */
  applyOutline(history: History, targets: readonly CelTarget[], opts: OutlineOptions, label?: string): OutlineEffectResult;
  /** 셀마다 outlineApi.replaceColor를 실행하고 트랜잭션 하나로 commit한다 */
  applyColorReplace(
    history: History,
    targets: readonly CelTarget[],
    from: RGBA,
    to: RGBA,
    clip: Rect | null,
    label?: string,
  ): ReplaceEffectResult;
}

export const OUTLINE_LABEL = '외곽선';
export const REPLACE_LABEL = '색 교체';

function scopeTargets(doc: PixelDocument, scope: EffectScope, activeLayerId: LayerId, activeFrame: number): CelTarget[] {
  const frame = Number.isInteger(activeFrame) ? doc.frames[activeFrame] : undefined;
  if (frame === undefined) throw new Error(`활성 프레임 ${activeFrame}이 문서에 없습니다.`);
  if (!doc.layers.some((l) => l.id === activeLayerId)) throw new Error(`활성 레이어 '${activeLayerId}'가 문서에 없습니다.`);

  switch (scope) {
    case 'cel':
      return [{ layerId: activeLayerId, frameId: frame.id }];
    case 'layer':
      return doc.frames.map((f) => ({ layerId: activeLayerId, frameId: f.id }));
    case 'frame':
      return doc.layers.map((l) => ({ layerId: l.id, frameId: frame.id }));
    case 'all': {
      const out: CelTarget[] = [];
      for (const l of doc.layers) {
        for (const f of doc.frames) out.push({ layerId: l.id, frameId: f.id });
      }
      return out;
    }
    default: {
      const unknownScope: never = scope;
      throw new Error(`알 수 없는 범위입니다: ${String(unknownScope)}`);
    }
  }
}

/**
 * 트랜잭션 하나를 열어 셀마다 run을 부르고 commit한다.
 * 셀마다 tx.cel을 처음 부를 때 스냅샷을 뜨므로, outlineApi가 셀별로 호출 시점 버퍼를 기준으로 판정한다.
 */
function runInTransaction<R>(
  history: History,
  label: string,
  targets: readonly CelTarget[],
  run: (cel: Cel) => R,
): { readonly results: R[]; readonly command: Command | null } {
  const tx = history.beginTransaction(label);
  try {
    const results = targets.map((t) => run(tx.cel(t.layerId, t.frameId)));
    const command = tx.commit();
    return { results, command };
  } catch (err) {
    // 일부 셀만 바뀐 채로 남지 않게 되돌리고 기록 없이 끝낸다
    tx.cancel();
    throw err;
  }
}

function applyOutline(
  history: History,
  targets: readonly CelTarget[],
  opts: OutlineOptions,
  label: string = OUTLINE_LABEL,
): OutlineEffectResult {
  const { results, command } = runInTransaction(history, label, targets, (cel) => outlineApi.outline(cel, opts));
  let painted = 0;
  let clipped = 0;
  for (const r of results) {
    painted += r.painted;
    clipped += r.clipped;
  }
  return { painted, clipped, command };
}

function applyColorReplace(
  history: History,
  targets: readonly CelTarget[],
  from: RGBA,
  to: RGBA,
  clip: Rect | null,
  label: string = REPLACE_LABEL,
): ReplaceEffectResult {
  const { results, command } = runInTransaction(history, label, targets, (cel) =>
    outlineApi.replaceColor(cel, from, to, clip),
  );
  let count = 0;
  for (const r of results) count += r.count;
  return { count, command };
}

export const effectsApi: EffectsApi = { scopeTargets, applyOutline, applyColorReplace };
