// 문서 하나의 실행 취소 기록과 셀 화소 트랜잭션.
// 구조 변경은 Command를 execute하고, 화소 변경은 트랜잭션이 실제 셀을 고치게 한 뒤
// commit에서 바뀐 영역의 before·after만 담은 명령 하나로 기록한다.
import { bufferApi } from './buffer';
import { HISTORY_LIMIT } from './types';
import type {
  Cel,
  CelRegion,
  Command,
  DocChange,
  FrameId,
  History,
  HistoryApi,
  HistoryListener,
  HistorySource,
  LayerId,
  PixelBuffer,
  PixelDocument,
  Rect,
  Transaction,
} from './types';

/** documentApi는 같은 웨이브 항목이라 쓰지 않고 레이어 id와 셀 Map으로 직접 찾는다 */
function findCel(doc: PixelDocument, layerId: LayerId, frameId: FrameId): Cel {
  const layer = doc.layers.find((l) => l.id === layerId);
  if (layer === undefined) throw new Error(`레이어 '${layerId}'가 문서에 없습니다`);
  const cel = layer.cels.get(frameId);
  if (cel === undefined) throw new Error(`레이어 '${layerId}'에 프레임 '${frameId}'의 셀이 없습니다`);
  return cel;
}

interface PixelPatch {
  readonly layerId: LayerId;
  readonly frameId: FrameId;
  readonly rect: Rect;
  readonly before: PixelBuffer;
  readonly after: PixelBuffer;
}

function createPatchCommand(label: string, patches: readonly PixelPatch[]): Command {
  const regions: CelRegion[] = patches.map((p) => ({ layerId: p.layerId, frameId: p.frameId, rect: p.rect }));
  const write = (doc: PixelDocument, pick: (p: PixelPatch) => PixelBuffer): void => {
    // 셀을 모두 찾은 뒤에 쓴다. 중간에 셀이 없어 실패해도 문서 일부만 바뀐 채로 남지 않게 하기 위해서다.
    // 셀 객체 대신 id로 찾는 이유: 레이어·프레임 명령이 셀을 새 객체로 되돌려 넣어도 같은 칸을 가리키게 하려는 것이다.
    const targets = patches.map((p) => findCel(doc, p.layerId, p.frameId));
    patches.forEach((p, i) => {
      bufferApi.paste(targets[i], pick(p), p.rect.x, p.rect.y, 'replace');
    });
  };
  return {
    label,
    change: { kinds: ['pixels'], regions },
    apply(doc: PixelDocument): void {
      write(doc, (p) => p.after);
    },
    revert(doc: PixelDocument): void {
      write(doc, (p) => p.before);
    },
  };
}

interface CelEntry {
  readonly layerId: LayerId;
  readonly frameId: FrameId;
  /** cel()로 내준 실제 셀. snapshot()만 부른 셀이면 null이고 되돌리기·기록 대상이 아니다 */
  cel: Cel | null;
  readonly snap: PixelBuffer;
}

interface Subscription {
  readonly listener: HistoryListener;
}

function create(doc: PixelDocument, limit: number = HISTORY_LIMIT): History {
  if (!Number.isInteger(limit) || limit < 1) {
    throw new RangeError(`히스토리 한도는 1 이상의 정수여야 합니다: ${limit}`);
  }
  const undoStack: Command[] = [];
  const redoStack: Command[] = [];
  const subs: Subscription[] = [];
  let active: Transaction | null = null;

  function notify(change: DocChange, source: HistorySource): void {
    // 한 구독자가 예외를 던져도 나머지 구독자는 알림을 받게 하고, 첫 예외를 마지막에 다시 던진다
    let failed = false;
    let firstError: unknown = null;
    for (const sub of subs.slice()) {
      if (!subs.includes(sub)) continue;
      try {
        sub.listener(change, source);
      } catch (err) {
        if (!failed) {
          failed = true;
          firstError = err;
        }
      }
    }
    if (failed) throw firstError;
  }

  function record(cmd: Command): void {
    undoStack.push(cmd);
    redoStack.length = 0;
    while (undoStack.length > limit) undoStack.shift();
  }

  function cancelActive(): void {
    if (active !== null) active.cancel();
  }

  function push(cmd: Command, source: HistorySource = 'commit'): void {
    record(cmd);
    notify(cmd.change, source);
  }

  function createTransaction(label: string): Transaction {
    let open = true;
    const entries = new Map<LayerId, Map<FrameId, CelEntry>>();
    const order: CelEntry[] = [];

    const lookup = (layerId: LayerId, frameId: FrameId): CelEntry | undefined => entries.get(layerId)?.get(frameId);
    const add = (entry: CelEntry): void => {
      let byFrame = entries.get(entry.layerId);
      if (byFrame === undefined) {
        byFrame = new Map<FrameId, CelEntry>();
        entries.set(entry.layerId, byFrame);
      }
      byFrame.set(entry.frameId, entry);
      order.push(entry);
    };
    const restoreTouched = (): void => {
      for (const e of order) {
        if (e.cel !== null) bufferApi.paste(e.cel, e.snap, 0, 0, 'replace');
      }
    };
    const finish = (): void => {
      open = false;
      if (active === tx) active = null;
    };

    const tx: Transaction = {
      label,
      isActive(): boolean {
        return open;
      },
      cel(layerId: LayerId, frameId: FrameId): Cel {
        if (!open) throw new Error(`트랜잭션 '${label}'은 이미 끝났습니다`);
        const found = lookup(layerId, frameId);
        if (found !== undefined && found.cel !== null) return found.cel;
        const cel = findCel(doc, layerId, frameId);
        if (found !== undefined) {
          // snapshot()으로 먼저 뜬 사본을 그대로 쓴다. 트랜잭션이 활성인 동안 셀은 이 트랜잭션으로만 바뀌므로 내용이 같다
          found.cel = cel;
          return cel;
        }
        add({ layerId, frameId, cel, snap: bufferApi.clone(cel) });
        return cel;
      },
      snapshot(layerId: LayerId, frameId: FrameId): PixelBuffer {
        // 펜이 획 도중 매번 부르므로 사본을 새로 만들지 않고 보관한 스냅샷을 돌려준다(읽기 전용으로 쓴다)
        const found = lookup(layerId, frameId);
        if (found !== undefined) return found.snap;
        const snap = bufferApi.clone(findCel(doc, layerId, frameId));
        add({ layerId, frameId, cel: null, snap });
        return snap;
      },
      restore(): void {
        // 끝난 트랜잭션에서 되돌리면 이미 기록한 변경이 문서에서 사라지므로 아무것도 하지 않는다
        if (!open) return;
        restoreTouched();
      },
      commit(): Command | null {
        if (!open) return null;
        finish();
        const patches: PixelPatch[] = [];
        for (const e of order) {
          if (e.cel === null) continue;
          const rect = bufferApi.diffRect(e.snap, e.cel);
          if (rect === null) continue;
          patches.push({
            layerId: e.layerId,
            frameId: e.frameId,
            rect,
            before: bufferApi.crop(e.snap, rect),
            after: bufferApi.crop(e.cel, rect),
          });
        }
        if (patches.length === 0) return null;
        const cmd = createPatchCommand(label, patches);
        push(cmd, 'commit');
        return cmd;
      },
      cancel(): void {
        if (!open) return;
        restoreTouched();
        finish();
      },
    };
    return tx;
  }

  const history: History = {
    doc,
    limit,
    execute(cmd: Command): void {
      cancelActive();
      cmd.apply(doc);
      record(cmd);
      notify(cmd.change, 'execute');
    },
    push,
    undo(): boolean {
      // 획 도중 실행 취소: 진행 중인 획을 먼저 스냅샷으로 되돌린 뒤 직전 기록을 되돌린다
      cancelActive();
      if (undoStack.length === 0) return false;
      const cmd = undoStack[undoStack.length - 1];
      // revert가 실패하면 기록을 옮기지 않는다
      cmd.revert(doc);
      undoStack.pop();
      redoStack.push(cmd);
      notify(cmd.change, 'undo');
      return true;
    },
    redo(): boolean {
      cancelActive();
      if (redoStack.length === 0) return false;
      const cmd = redoStack[redoStack.length - 1];
      cmd.apply(doc);
      redoStack.pop();
      undoStack.push(cmd);
      while (undoStack.length > limit) undoStack.shift();
      notify(cmd.change, 'redo');
      return true;
    },
    canUndo(): boolean {
      return undoStack.length > 0;
    },
    canRedo(): boolean {
      return redoStack.length > 0;
    },
    undoDepth(): number {
      return undoStack.length;
    },
    redoDepth(): number {
      return redoStack.length;
    },
    clear(): void {
      undoStack.length = 0;
      redoStack.length = 0;
    },
    beginTransaction(label: string): Transaction {
      cancelActive();
      const tx = createTransaction(label);
      active = tx;
      return tx;
    },
    activeTransaction(): Transaction | null {
      return active;
    },
    onChange(listener: HistoryListener): () => void {
      const sub: Subscription = { listener };
      subs.push(sub);
      return () => {
        const i = subs.indexOf(sub);
        if (i >= 0) subs.splice(i, 1);
      };
    },
  };
  return history;
}

export const historyApi: HistoryApi = { create };
