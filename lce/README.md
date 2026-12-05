# LCE preview

공통 설계와 수용 시험은 [구현 명세](../docs/V2_EXECUTION_CONTRACT.md).

Node.js 22 이상. 외부 패키지나 모델이 필요 없는 정수 연산 수직 시제품이다.

```powershell
node lce/cli.cjs inspect lce/project.fixture.json
node lce/cli.cjs edit lce/project.fixture.json gain 4 edit.json
node lce/cli.cjs inspect edit.json
node --test lce/runtime.test.cjs
$env:RENAT_AI_PRODUCER = (Resolve-Path '../RENAT-AI/genesis/propose.cjs').Path
node --test lce/runtime.test.cjs
```

`apply PROJECT COMMAND NEW_FILE`은 먼저 `preview PROJECT COMMAND`로 확인할 수 있다. 입력은 UTF-8 JSON 파일. 저장 대상 디렉터리는 쓰기와 하드링크를 지원해야 한다. 저장된 스냅샷을 열어 이전 결과를 재현한다. 파일 동기화 뒤에 게시하며, 전원 장애에 대한 디렉터리 내구성 시험은 남아 있다. 게시 이후 임시 파일 정리 실패는 경고로 표시한다.

이 시제품의 해시는 manifest의 JSON 직렬화와 선언형 프로그램을 고정한다. 내장 연산의 실행 코드와 배포물 무결성은 이 해시의 범위 밖이다. 연산의 의미가 바뀌면 ABI 또는 모듈 버전을 올리고 이전 fixture와 기존 실행 보존 여부를 확인한다.
