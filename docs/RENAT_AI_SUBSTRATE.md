# Renat Intelligence Substrate — 자체 AI 네이티브 기반

[AI-native 독자 실행 설계](UNIVERSAL_CREATIVE_ENVIRONMENT.md)의 역할 구분을 적용한다. Table의 관측·실행·UI를 공통 계약으로 제공하고 개방형 진화·역설계·도구 합성은 RENAT AI의 기존 루프에 둔다.

## 목표
Renat Table 전용 MCP, Skills, Harness 등 AI 실행 기술을 개발한다. 외부 에이전트 프레임워크를 그대로 여럿 얹는 대신 검증된 원리·허용된 코드·평가를 흡수하고 Renat의 공통 상태·시간·실험·권한·능력 계약에 맞춘다. 독자적 연구 및 자체 모델 학습도 별도 트랙으로 수행한다.

## 역할 구분
| 층 | 책임 | V2 자체 구현 방향 |
|---|---|---|
| Capability ABI | 실제 수행 가능한 행동의 정본 | typed 입출력, 단위·시간영역·부작용·권한, 상태 스냅샷, 비용·검증·rollback 계약 |
| Renat MCP | 표준 외부 AI 통신 | 도구/자원/프롬프트 노출; 공통 레지스트리에서 생성, 표준 호환 유지 |
| Renat Skills | 절차적 지식 | 설명, 예시, 오류 해결, 실행 가능한 그래프/코드, 수용 테스트와 적용 범위 |
| Renat Code Mode/CLI | 복합 행동 | 같은 typed capability 조합, 격리된 코드, 드라이런·트랜잭션·부분 적용 |
| Renat Harness | 모델을 실제 지능 시스템으로 실행 | 관측→계획→행동→검증→기억, 중단·복구·예산·컨텍스트·권한 관리 |
| Model router | 모델별 역할 배치 | 로컬/원격/전문 모델 선택, 비용/지연/신뢰도, 실패 격리 |
| Context engine | 적절한 지식 제공 | 그래프 구조/이력/문서/실험 검색, 토큰 예산, 근거와 실제 상태 버전 |
| Agent runtime | 협력과 자율 실험 | DAG/이벤트 스케줄링, 작업 소유권, 독립 실험 브랜치, 상태 동기화 |
| Learning engine | 경험→검증된 개선 | 스킬·전략·모듈 진화, 데이터셋/LoRA 연구, 편의/창작 분리 |
| Eval/Trace | 독립 검증 | 실행 증거, 재현·회귀·holdout, 평가기 불변, 성능·비용·오류 |
| Sandbox | 격리 및 복구 | 제한 파일·네트워크·CPU/GPU/시간, 원본 보호, 보안 테스트 |

MCP는 통신 프로토콜이고 Harness는 모델이 행동을 수행하는 실행 환경이다. Skills는 사용 방법·절차 지식이다. 서로 대체재가 아니라 같은 capability를 보는 서로 다른 층이다. 내부 저지연 경로에 MCP 직렬화·LLM 호출을 강제하지 않는다. 외부 AI에는 MCP, 사람에게 UI, 자동화에는 CLI/SDK를 노출하되 실제 변경은 동일 트랜잭션을 통과한다. 모든 노드를 개별 도구로 무작정 공개하지 않고 검색 가능한 스키마와 조합 행동을 제공한다.

## 차용 후보와 연구 질문
- MCP 공식 표준/SDK, Agent Skills 및 Skills over MCP: 상호운용성과 점진적 지식 로딩. https://github.com/modelcontextprotocol/modelcontextprotocol ; https://github.com/modelcontextprotocol/ext-skills
- Nous Hermes Agent 및 self-evolution: 실행 경험에서 스킬 생성, 반복 개선, DSPy/GEPA를 이용한 전략·도구 설명·코드 최적화. https://github.com/NousResearch/hermes-agent ; https://github.com/NousResearch/hermes-agent-self-evolution
- LangChain Deep Agents/LangGraph: 장기 작업 상태, 컨텍스트 압축·파일·스킬·서브에이전트. https://github.com/langchain-ai/deepagents
- OpenHands SDK: 코드 작업 도구, workspace, 이벤트, sandbox, 재개. https://github.com/OpenHands/software-agent-sdk
- GEPA/DSPy: 평가 기반 전략 최적화. https://github.com/gepa-ai/gepa ; https://github.com/stanfordnlp/dspy
- 추가 조사 후보: OpenAI Agents SDK, PydanticAI, Goose, AutoGen/Agent Framework, pi 계열 하네스, Letta/메모리, LiteLLM, OpenTelemetry, tree-sitter, LSP, WASM/WASI, Temporal, Ray, llama.cpp, PEFT, TRL, Agent Lightning, Darwin Gödel Machine/Hyperagents, 구조화 출력·문법 제한 디코딩. 정확한 라이선스/버전/성숙도/가용성 미감사. 필요성별 차용만 하며 중복 runtime을 모두 설치하지 않는다.

## Renat 특화 능력의 예
inspect_graph, trace_causal_path, simulate_branch, perturb_rule, compare_observations, capture_closure, compile_capability, test_capability, stage_adoption, render_preview, apply_at_time, rollback. 명칭/ABI 초안이며 실제 API 존재를 주장하지 않는다. 반환에는 실제 관측 vs 예측 vs 추정, 출처, 스냅샷 버전, 실패 이유를 포함한다. 외부 스킬 문서는 신뢰되지 않은 데이터로 취급하고 자동 스크립트 실행 금지. 스킬이 도구 권한을 새로 부여하지 못한다.

## 독자 연구
1. 공통 창작 IR의 문법을 AI가 직접 조작하도록 구조화 생성/타입 검사를 연구. 코드 모드와 MCP를 동일 과제로 비교하고 필요시 혼합.
2. 다매체 실행 로그와 검증된 실험을 통해 창작 엔진 사용법·가설·실패 해결 데이터를 만든다. 실제 원인/추정/예측 분리.
3. 공개 라이선스 데이터와 동의한 로컬 데이터에서 자체 오픈 웨이트 모델 학습 후보 평가. 작은 모델·LoRA부터 시작, 데이터 누출/과적합/기존 능력 망각 측정.
4. 세계 상태에서 다음 관측을 예측하는 분야별 world model, 공통 임베딩 및 실제 latent reasoning을 별개 연구. 예측과 결정론적 실제 실행을 혼동하지 않는다.
5. 사용자마다 다른 능력 모듈·하네스 전략이 진화하되 공통 런타임 계약을 유지한다. 자기개선/학습 후보는 독립 평가와 rollback.

## 검증 HARNESS-001
- 동일 모델·동일 자원으로 V1식 MCP, 단순 Code Mode, 차용 하네스, Renat 하네스 비교. 실제 음향/3D/GPU 다매체 작업, 장기 복구, 오류 주입, 원본 보존, 사용자 직접 편집, 신규 능력 생성/재사용, held-out 과제.
- 모델 자체 성능과 하네스 성능을 분리. 툴 호출·토큰·실행 시간·복구·정확성·미확인 오류 측정; 개발자가 미리 만든 예제만 통과하는 데 최적화하지 않는다.
- 동일 capability를 UI, MCP, CLI, Code Mode로 실행했을 때 상태·Undo·권한 계약 동일. 실패/오류 메시지 일관성. 권한 상승·데이터 유출·외부 프롬프트 주입 방어 시험.
- 기존 제품의 실시간 오디오/GPU 렌더링 성능을 저하시키지 않는지 측정. 신경 입력은 옵트인·로컬 우선이며 모델 학습과 결합은 별도 동의.

## 첫 구현 단위
단일 capability registry + typed action + snapshot/transaction, 최소 harness loop + trace, MCP/CLI 어댑터, 스킬 로더/버전 관리, 격리 실행·검증기, 그래프 실험 및 능력 등록 순환. 기존 V1 코드 감사 후 실제 경로와 대응표 작성. 도입/실행/성능 검증은 아직 하지 않았다.

## 2026-12-05 책임 재정의 (현행 우선)
[공통 LCE 계약](LIVE_CREATIVE_EXTENSIBILITY.md). 위 Harness/Model router/Context/Agent/Learning은 논리 역할이며 별도 Table 내 지능 시스템을 구축하지 않는다. RENAT AI의 단일 Genesis 코어/Capability Synthesis Loop와 기존 경험 루프가 이를 수행한다. Table은 공통 Capability ABI, 실행/관측, 권한/transaction, UI와 독립 검증의 경계를 제공한다. 작업별 필요 시 독립 worker 병렬 실행은 허용하나 여러 외부 추론 프레임워크나 상시 조직은 기본 구성에서 제외. HARNESS-001에 LCE-001을 연계한다. MCP/CLI/Code Mode는 공통 typed action의 표면이며 별도 registry가 아니다.
