# Meta Model API 텍스트 편집

> 이 문서는 로컬 개인 Meta 키 연결과 당시 검증을 설명합니다. 별도 서버를 사용하는 웹 공용 연결은 [공용 AI 채팅](public-ai-chat.md)을 참고하세요.

2026-10-31. 11월 5일 Meta 해커톤을 위한 최소 통합 범위. 로컬 서버에 별도 Meta 어댑터와 공급자 선택을 추가했다. 기존 OpenAI/Codex/ChatGPT 로그인·예문·저장·undo/redo·revision 검증은 같은 경로를 재사용한다. 이 문서는 API 호출 성공이나 해커톤 제출 완료의 증거가 아니다.

## 지원 범위

- 로컬 실행의 내 AI 연결에서 공급자를 Meta Model API로 선택한다.
- 사용자가 본인 키를 연결하면 공식 모델 목록을 조회한다. 키는 서버 메모리에만 보관하며 캐릭터·보관함·브라우저 저장소·감사 정보에 넣지 않는다.
- 모델 ID는 계정 목록에서 사용자가 직접 선택한다. 모델을 자동 선택하지 않으며, 목록 조회 성공과 실제 모델 편집 성공을 구분한다.
- 자유 텍스트와 현재 캐릭터 설정을 Meta에 전송한다. 이미지 첨부는 요청 전에 명시적으로 거부한다.
- JSON 편집안 전체를 검증하고 기존 CharacterService에서 원자적으로 저장한다. 늦게 도착한 응답·모델/공급자 변경·revision 충돌은 현재 모습을 덮어쓰지 않는다.
- 추천 예문은 기존과 같이 로컬에서 적용한다. 자유 문장 검증에는 예문과 다른 요청을 사용한다.
- 공개 GitHub Pages의 Meta 연결, 이미지 이해, Blender 조형, 음성, 학습·파인튜닝은 이번 범위에 포함하지 않는다.

## 실행 방법

1. 기존 절차대로 의존성을 설치하고 `pnpm build`, `pnpm demo`로 로컬 앱을 실행한다. Codex CLI가 있으면 기존 `pnpm start`도 사용할 수 있다.
2. Meta 계정의 API 접근 권한·지역 지원·크레딧·과금 설정을 먼저 확인한다. 참가 승인이나 무료 크레딧 표시만으로 API 요청 가능 여부를 판단하지 않는다. 앱은 크레딧/결제 설정을 자동 확인하거나 변경하지 않는다.
3. 내 AI 연결 → AI 공급자 → Meta Model API · 로컬 실행을 선택한다. 전송과 본인 계정 사용에 동의한 뒤 본인 키를 연결한다. 키는 채팅·스크린샷·저장소에 붙여넣지 않는다.
4. 조회된 목록에서 텍스트 Chat Completions·구조화 출력을 지원하는 모델을 선택한다. 이 목록은 생성한 모델 ID가 아니라 계정에 반환된 카탈로그이며, 모든 항목이 이 작업을 지원한다는 보장은 없다.
5. 예문과 다른 자유 문장을 입력하고 응답을 기다린다. 대화의 감사 정보에서 `provider: meta`, 선택한 모델과 편집안을 확인한다.
6. undo, redo, 저장, 새로고침·보관함 재열기로 결과를 확인한다. 연결 해제는 실행 중 요청을 취소하고 늦은 응답의 적용을 막는다. 이미 공급자에 전달된 요청의 과금이나 보존을 소급 취소한다는 뜻은 아니다.

키 연결은 모델 목록만 조회한다. 실제 생성 요청은 사용자가 자유 편집을 보낼 때 발생한다. 공개 Pages에 공유 키나 서버 코드를 포함하지 않는다. 현재 로컬 서버는 loopback 전용이며 다중 사용자 공개 서버로 노출하는 변경은 하지 않았다. Meta 계정의 크레딧·Billing 화면과 데이터 처리 정책을 확인하고 민감한 입력은 보내지 않는다. 앱의 `store: false` 옵션이 공급자의 전체 정책을 대체하지 않는다.

## 확인한 공식 API 계약

공식 문서 확인일: 2026-10-31. 모델 ID를 고정하지 않는다.

- [API reference](https://dev.meta.ai/docs/api-reference): 기본 주소 `https://api.meta.ai/v1`, `Authorization: Bearer`.
- [List models](https://dev.meta.ai/docs/api-reference/models/list-models), [모델 스키마](https://dev.meta.ai/docs/api-reference/models/schemas): `GET /models`, `data[].id`.
- [Chat Completions](https://dev.meta.ai/docs/api-reference/chat-completions/create-chat-completion), [응답 스키마](https://dev.meta.ai/docs/api-reference/chat-completions/schemas): messages 요청과 `choices[0].message.content`, `finish_reason`.
- [Structured output](https://dev.meta.ai/docs/structured-output): `response_format.json_schema`에 strict schema를 전달한다. Responses 전용 `text.format`을 사용하지 않는다.
- [모델과 이용 가능성](https://dev.meta.ai/docs/models): 계정·모델·지역별 조건이 다르다. 문서의 모델명 예시는 실제 계정의 사용 성공 근거가 아니다.

단일 편집안만 받으며 생성 중간값을 적용하지 않는다. `finish_reason: stop`과 텍스트 JSON을 요구한다. 길이 제한·거절·도구 호출·빈 응답·잘못된 JSON/편집값은 거절하고 모습을 보존한다. 자동 재시도나 다른 유료 모델로 전환하지 않는다. 요청에 `store: false`, 응답 크기 상한, 시간 제한을 적용한다.

## 검증과 남은 작업

자동 테스트는 외부 API 대신 주입한 응답을 사용하며 실제 계정·키·잔여 한도를 읽거나 사용하지 않는다. `tests/metaInterpreter.test.ts`가 공식 요청 형식, 모델 명시 선택, 오류·권한·한도·응답 크기, 이미지 거부, 불완전 응답, 동시 revision, 늦은 응답, 기존 공급자 전환, 실제 loopback HTTP와 저장/undo를 검증한다.

2026-10-31 로컬 검증: 기존 44개와 새 9개를 합쳐 **53/53 통과**, TypeScript 타입 검사, 로컬/정적 웹 빌드, `git diff --check` 통과. 정적 `dist-web`과 source map에 Meta API 주소·서버 어댑터·공급자 라우터가 포함되지 않음을 확인했다. 실행 명령은 `node --import tsx --test tests/*.test.ts`, `node node_modules/typescript/bin/tsc --noEmit`, `node scripts/build.mjs`, `node scripts/build.mjs --web-demo`다. 파일 rename·loopback 연결을 제한하는 샌드박스에서는 회귀 시험을 실행할 수 없어 해당 시험은 승인된 로컬 실행으로 검증했다. 실제 모델 대신 fixture를 주입한 시험이며 API 통합 통과로 보고하지 않는다.

같은 날 실제 로컬 브라우저 UI를 `http://127.0.0.1:4328`, `--demo`, 별도 임시 데이터 저장소에서 확인했다. Meta 공급자 선택과 텍스트 전용·로컬 지원 한계·실제 API 미검증 안내를 관찰했다. 실제 키 대신 시험용 UI 문자열을 입력한 후 OpenAI 공급자로 바꾸자 키 입력 DOM 값이 빈 문자열로 지워졌다. 연결 버튼은 제출하지 않았으며 외부 API 호출은 0회였다. 기존 추천 예문의 몸·귀 민트색/새싹 적용, 새로고침 후 저장 상태와 undo 가능 유지, undo 복원 및 redo 활성화를 확인했다. 화면 증거는 로컬 전용 `character-meta-ui-2026-10-31.jpg`이며 저장소에는 포함하지 않았다. 기존 사용자 저장소와 인증 정보는 사용하지 않았다. 이 관찰은 실제 Meta 모델 편집이나 공개 웹·물리 모바일 검증이 아니다.

실제 Meta API 호출, 실제 계정의 모델별 스키마 지원, 한국어 편집 품질, 실제 모델 응답을 적용한 다각도 결과 관찰, 취소 시 공급자 과금 동작, 공개 웹의 Meta CORS는 미검증이다. 이를 통과하기 전 실제 통합 완료·출시 완료라고 표시하지 않는다. 실제 연결에는 별도 승인과 계정·과금 준비가 필요하다.

## 대회 제출에서 기존 기능과 신규 기능 구분

확인한 대회 요강은 3분 영상과 공개 저장소를 요구하며 기존 코드의 사용을 허용하되 대회 기간에 추가한 기능만 시연하고 신규 범위를 구분하도록 한다. 기준 코드 `7837a9f`(2026-10-25)에 있던 캐릭터·장식 편집, 보관함, OpenAI/Codex/ChatGPT 연결, 예문·저장·undo/redo는 기존 기능으로 표시한다.

이번 신규 범위는 Meta 전용 텍스트 어댑터, 계정 모델 목록의 명시적 선택, 공급자 표시·전환, Meta 응답 검증·취소/경합 처리와 그 회귀 근거다. 기존 편집기 화면과 저장/undo는 신규 Meta 기능의 결과를 보여주는 기반으로만 설명한다. 아직 실제 Meta 호출이 없으므로 가짜 응답 시험이나 기존 예문의 실행을 신규 Meta 추론 성공처럼 시연하지 않는다. 3분 영상은 실제 Meta 호출 검증을 통과한 뒤 신규 기능 중심으로 제작한다.

제출용 최소 시나리오: 기존 장식을 보존하면서 자유 문장으로 색·표정 복합 변경 → 장식 추가/수정/삭제 → 감사 정보 확인 → undo/redo → 저장·재열기. 실패 시 현재 모습이 유지되는 장면도 포함한다. Blender/CLI-Anything 확장은 별도 후속이다.
