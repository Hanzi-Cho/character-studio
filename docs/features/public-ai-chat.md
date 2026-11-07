# 웹 접속 즉시 공용 AI 채팅

요구 PUB-AI-01 · 2026-10-31 사용자 요청: 방문자가 API 키를 입력하지 않고 웹에서
자유 문장으로 캐릭터를 편집한다. 대회 중 운영자의 Muse/Meta API를 임시 공용으로
사용하는 범위가 승인되었다. 새 카드 등록·자동 충전·무제한 지출 승인은 아니다.

## 구현과 데이터

Pages → HostedAiConnection → 별도 HTTPS Worker → 기존 MetaCommandInterpreter →
검증된 EditPlan → 브라우저 compilePlan/CharacterService → 저장·Three.js 반영.
서버는 캐릭터 저장소를 공유하지 않는다. 예문은 모델 호출 없이 기존 경로로 적용한다.
공용 AI는 텍스트 전용이며 이미지 요청은 전송 전에 거부한다. 이미지·본인 API 연결은
기존 개인 OpenAI 연결을 유지한다. 연결 해제는 공용 AI도 멈추며 다시 연결은 명시한다.
개인 AI를 연결하면 공용 AI보다 우선한다. 연결이 바뀐 뒤 늦은 응답은 적용하지 않는다.

공용 서버에 API 키를 비밀 환경변수로 보관한다. Git/Pages/JSON에는 넣지 않는다.
모델은 운영자가 고정하며 Standard-mode Muse Spark만 허용한다. Contributor 모델은
사용하지 않는다. 클라이언트가 모델·URL·시스템 프롬프트를 지정할 수 없다.

전송: 자유 문장·현재 캐릭터 설정. 저장: 요청 UUID·시각·하루마다 달라지는 접속 주소의
HMAC 식별자만 D1에 기록한다. 원 IP·문장·캐릭터·이미지는 앱 DB에 저장하지 않는다.
호스팅/공급자의 별도 처리·보존 정책까지 앱이 통제한다는 뜻은 아니다.
캐릭터·undo는 기존 localStorage, 채팅 이력은 기존 탭 메모리를 사용한다.

## 사용량과 종료

SQL trigger가 실제 호출 전에 원자적으로 예약한다. 전체 100회, UTC 하루 100회,
접속 주소당 UTC 하루 20회·최근 1분 3회. 실패·취소도 예약을 반환하지 않는다.
worker 재시작·동시 요청으로 전체 한도를 우회하지 않는다. 저장소 장애는 호출을 막는다.
이는 호출 수 제한이며 공급자의 달러 단위 하드 예산이나 환불 보장이 아니다.
공급자 자동 충전·결제 한도는 별도 계정 설정이다.

문장 1,000자, HTTP 본문 24KB, 캐릭터 JSON 16KB, 공급자 요청 48KB,
완성 토큰 4,096, 공급자 deadline 90초. 자동 재시도·다른 유료 공급자 전환 없음.
`PUBLIC_AI_EXPIRES_AT` 이후 및 `PUBLIC_AI_ENABLED`가 true가 아니면 호출 거부.
초기 운영 종료안: 2026-11-26 00:00 KST (`2026-11-25T15:00:00Z`).
한도·운영 중단에도 예문/본인 AI 연결/저장·undo는 유지한다.

## 배포

`public-ai.config.json`은 비밀 없는 공용 gateway 주소만 가진다.
`CHARACTER_PUBLIC_AI_URL` 환경변수로 빌드 주소를 바꿀 수 있다.
`node scripts/build-public-ai.mjs`는 검증한 서버와 도메인을 독립 Worker 번들로 만든다.
배포 checkout `../character-studio-public-ai`는 Sites Worker ESM으로 호스팅한다.
생성 bundle의 원본은 이 저장소이며 SQL migration은 `public-ai/drizzle/`에 둔다.
완전한 재현에는 이 repo의 commit과 배포 Sites source commit을 함께 기록한다.

## 검증 기준

- PUB-AI-01: 실제 공개 페이지 → 비예문 한국어 → 실제 Meta → 부위만 수정 → undo → 새로고침·재열기.
- PUB-AI-02: 키/문장/캐릭터가 정적 번들·DB·감사 정보에 유출되지 않음.
- PUB-AI-03: 잘못된 입력/이미지/Origin/미지원 모델/만료는 호출 0회.
- PUB-AI-04: 동시 요청·재시작·중복 UUID·저장소 장애에서 quota 및 무변경.
- PUB-AI-05: 잘린/무효 응답·연결 변경 뒤 늦은 응답은 저장하지 않음.
- PUB-AI-06: 개인 AI 우선/연결 해제/공용 재연결·예문·복구 회귀.

`tests/publicAi.test.ts`는 실제 SQLite trigger와 브라우저 저장 서비스를 사용하고,
공급자만 fixture로 대체한다. 자동 시험은 실제 Meta 수용 근거가 아니다.
실제 Muse Spark 1.3으로 부분 편집과 복합 편집을 확인했다. 공개 게이트웨이
Sites 버전 1 (`c19fab2`)의 서버 응답·Pages Origin·D1 한도 테이블을 확인했다.
공개 페이지의 최종 시험 결과는 [검증 기록](../TESTING.md)을 참고한다.
