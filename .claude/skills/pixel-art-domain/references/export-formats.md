# 내보내기 형식과 게임 엔진 설정

## 목차

1. PNG
2. 스프라이트 시트 배치
3. 스프라이트 시트 JSON
4. GIF
5. 프로젝트 파일
6. 팔레트 파일
7. 게임 엔진 가져오기 설정

## 1. PNG

- 8비트 RGBA(색 형식 6)로 저장한다. 문서 RGBA 버퍼에서 바로 인코딩한다. `fast-png`처럼 브라우저와 Node에서 똑같이 동작하는 순수 JS 인코더를 쓰면 같은 코드로 테스트할 수 있다.
- `gAMA`, `iCCP`, `sRGB` 청크를 넣지 않는다. 일부 엔진과 이미지 뷰어가 이 값을 보고 색을 보정해 팔레트 색이 달라지기 때문이다.
- 파일 이름 기본값은 `{문서이름}.png`, 배율이 1이 아니면 `{문서이름}@{배율}x.png`.

## 2. 스프라이트 시트 배치

| 배치 | 규칙 | 쓰는 경우 |
| --- | --- | --- |
| 가로 한 줄 | 프레임 0..n-1을 왼쪽부터 놓는다. 크기 (w×n)×h | 프레임 수가 적은 캐릭터 동작 |
| 격자 | 열 수 c를 받아 왼쪽 위부터 행 우선으로 놓는다 | 프레임이 많을 때 |
| 태그별 행 | 태그마다 한 줄을 쓴다. 태그가 없는 프레임은 마지막 줄 | 엔진에서 동작별로 잘라 쓸 때 |

- 프레임 사이 간격(padding)과 가장자리 반복(extrude)은 옵션이며 기본값은 0이다. 간격을 넣으면 JSON 좌표에 반영한다.
- 각 프레임은 보이는 레이어를 합성한 결과다. 어니언 스킨, 격자, 선택 표시는 들어가지 않는다.

## 3. 스프라이트 시트 JSON

Aseprite가 내보내는 JSON(배열 형식)과 같은 구조를 쓴다. Phaser의 `load.aseprite`, TexturePacker 형식을 읽는 Pixi·Godot 플러그인이 그대로 읽을 수 있기 때문이다.

```json
{
  "frames": [
    {
      "filename": "hero 0.png",
      "frame": { "x": 0, "y": 0, "w": 32, "h": 32 },
      "rotated": false,
      "trimmed": false,
      "spriteSourceSize": { "x": 0, "y": 0, "w": 32, "h": 32 },
      "sourceSize": { "w": 32, "h": 32 },
      "duration": 100
    }
  ],
  "meta": {
    "app": "pixel-editor",
    "version": "1",
    "image": "hero.png",
    "format": "RGBA8888",
    "size": { "w": 192, "h": 32 },
    "scale": "1",
    "frameTags": [{ "name": "run", "from": 0, "to": 5, "direction": "forward" }],
    "layers": [{ "name": "body", "opacity": 255, "blendMode": "normal" }]
  }
}
```

- `frame`은 PNG 안 좌표이고, 배율을 적용한 값이다. `duration`은 ms 단위 정수다.
- `meta.size`는 PNG 실제 크기와 같아야 한다. 검증 담당은 PNG를 디코딩해 이 값을 대조한다.
- `direction`은 `forward`, `reverse`, `pingpong` 중 하나다.

## 4. GIF

- `gifenc`처럼 작은 순수 JS 인코더를 쓴다.
- GIF는 프레임마다 최대 256색, 투명도는 켜고 끄는 1비트뿐이다. 알파 128 미만은 투명으로, 그 이상은 불투명으로 바꾼다.
- 프레임 지연은 1/100초 단위다. `round(duration / 10)`으로 바꾸고, 2 미만이면 2로 올린다. 많은 브라우저가 0~1을 10으로 바꿔 재생하기 때문이다.
- 반복 횟수 기본값은 무한(0)이다.

## 5. 프로젝트 파일

에디터 상태를 그대로 다시 열기 위한 형식이다. 확장자는 `.pxe.json`을 기본으로 한다.

```json
{
  "format": "pixel-editor-project",
  "version": 1,
  "width": 32,
  "height": 32,
  "palette": ["#080808", "#08f8f8"],
  "layers": [{ "id": "l1", "name": "body", "visible": true, "opacity": 1 }],
  "frames": [{ "duration": 100 }],
  "tags": [{ "name": "run", "from": 0, "to": 5, "direction": "forward" }],
  "cels": [{ "layer": "l1", "frame": 0, "png": "<base64 PNG>" }]
}
```

- 빈 셀은 `cels`에 넣지 않는다.
- 저장 → 불러오기를 거친 문서는 원래 문서와 화소·메타데이터가 모두 같아야 한다. 이 왕복 테스트를 반드시 둔다.
- `version`이 더 높은 파일을 열면 오류 메시지를 보여 주고 아무것도 바꾸지 않는다.

## 6. 팔레트 파일

- `.hex`: 한 줄에 `rrggbb` 하나(앞의 `#` 없음). Lospec에서 내려받는 형식이다.
- `.gpl`(GIMP): 첫 줄 `GIMP Palette`, `#`으로 시작하는 줄은 주석, 색 줄은 `R G B 이름`(공백 구분 10진수).
- 불러올 때 중복 색은 처음 것만 남기고, 몇 개를 건너뛰었는지 알려 준다.

## 7. 게임 엔진 가져오기 설정

에디터 도움말이나 내보내기 대화상자에서 안내할 내용이다. 이 설정을 빠뜨리면 엔진에서 스프라이트가 흐리게 보인다.

| 엔진 | 설정 |
| --- | --- |
| Unity | Texture Type: Sprite (2D and UI), Filter Mode: Point (no filter), Compression: None, Pixels Per Unit: 게임 타일 크기(예: 32), Sprite Mode: Multiple 후 Sprite Editor에서 Grid By Cell Size로 자르기 |
| Godot 4 | 프로젝트 설정 Rendering → Textures → Default Texture Filter를 Nearest로 지정. `Sprite2D`의 hframes·vframes 또는 `AnimatedSprite2D`의 SpriteFrames에서 시트를 자른다 |
| Phaser 3 | 게임 설정에 `pixelArt: true`. `this.load.aseprite(key, png, json)`로 읽는다. 태그가 있으면 `this.anims.createFromAseprite(key)`가 태그별 애니메이션을 만든다. 태그가 없으면 이 함수는 아무것도 만들지 않으므로 `this.anims.create({ key: 'run', frames: this.anims.generateFrameNames(key, { prefix: '{문서이름} ', suffix: '.png', start: 0, end: n - 1 }), frameRate: 10, repeat: -1 })`처럼 프레임 이름으로 만든다 |
| PixiJS 8 | `TextureStyle.defaultOptions.scaleMode = 'nearest'`, 시트 JSON은 `Assets.load`로 읽는다 |
