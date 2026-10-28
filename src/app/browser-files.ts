// 브라우저 파일 입출력(app-file-actions). 내려받기와 텍스트 파일 고르기만 맡는다.
// 모듈 최상위에서 document·window에 접근하지 않는다(Node 테스트에서 import할 수 있게).
import type { ExportedFile } from '../io/types';
import type { BrowserFiles, BrowserFilesApi, PickedFile } from './types';

/**
 * 클릭 직후 object URL을 해제하면 Firefox·Safari가 아직 Blob을 읽기 전이라 내려받기가 실패할 수 있다.
 * 파일이 수 KB~수 MB라 잠시 붙잡아 두어도 메모리 부담이 작다
 */
const REVOKE_DELAY_MS = 30_000;

function download(file: ExportedFile): void {
  // 계약의 bytes는 SharedArrayBuffer 위의 뷰일 수도 있는 Uint8Array라 Blob이 받는 ArrayBuffer 뷰로 복사한다
  const bytes = new Uint8Array(file.bytes.length);
  bytes.set(file.bytes);
  const url = URL.createObjectURL(new Blob([bytes], { type: file.mime }));
  const a = document.createElement('a');
  a.href = url;
  a.download = file.filename;
  a.style.display = 'none';
  // 문서에 붙이지 않은 링크의 click을 무시하는 브라우저가 있어 잠깐 붙였다가 뗀다
  document.body.append(a);
  try {
    a.click();
  } finally {
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), REVOKE_DELAY_MS);
  }
}

function pickText(accept: string): Promise<PickedFile | null> {
  return new Promise<PickedFile | null>((resolve, reject) => {
    const input = document.createElement('input');
    input.type = 'file';
    input.accept = accept;
    input.style.display = 'none';
    let settled = false;

    function finish(): boolean {
      if (settled) return false;
      settled = true;
      input.remove();
      return true;
    }

    input.addEventListener('change', () => {
      const file = input.files?.item(0) ?? null;
      if (file === null) {
        if (finish()) resolve(null);
        return;
      }
      file.text().then(
        (text) => {
          if (finish()) resolve({ name: file.name, text });
        },
        (err: unknown) => {
          if (finish()) reject(err instanceof Error ? err : new Error(String(err)));
        },
      );
    });
    // 파일 선택 창을 닫으면 change 대신 cancel이 온다. 이것을 받지 않으면 Promise가 끝나지 않는다
    input.addEventListener('cancel', () => {
      if (finish()) resolve(null);
    });
    document.body.append(input);
    input.click();
  });
}

function create(): BrowserFiles {
  return { download, pickText };
}

export const browserFilesApi: BrowserFilesApi = { create };
