import { useEffect, useRef, useState } from "react";
import type {
  AiConnection,
  AiStatus,
  KeyProvider,
} from "../application/aiConnection.js";
import { Icon } from "./Icon.js";

export function AiConnectionDialog({
  open,
  onClose,
  connection,
  onChanged,
}: {
  open: boolean;
  onClose: () => void;
  connection: AiConnection;
  onChanged: () => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [info, setInfo] = useState<AiStatus>();
  const [key, setKey] = useState("");
  const [provider, setProvider] = useState<KeyProvider>("openai");
  const [consent, setConsent] = useState(false);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState("");
  useEffect(() => {
    if (open) {
      dialog.current?.showModal();
      void connection
        .status()
        .then(setInfo)
        .catch(() => setError("연결 상태를 읽지 못했어요."));
    } else {
      dialog.current?.close();
      setKey("");
      setConsent(false);
    }
  }, [open, connection]);
  async function run(operation: () => Promise<AiStatus>) {
    setPending(true);
    setError("");
    try {
      setInfo(await operation());
      setKey("");
      onChanged();
    } catch (error) {
      setError(
        error instanceof Error && error.message.length < 200
          ? error.message
          : "연결을 완료하지 못했어요.",
      );
    } finally {
      // A failed remote revocation can still clear the local session.
      await connection
        .status()
        .then(setInfo)
        .catch(() => {});
      onChanged();
      setPending(false);
    }
  }
  return (
    <dialog
      ref={dialog}
      className="help-dialog ai-dialog"
      aria-labelledby="ai-heading"
      onCancel={onClose}
    >
      <div className="help-content">
        <button
          className="icon-button dialog-close"
          onClick={onClose}
          aria-label="AI 연결 닫기"
        >
          <Icon name="close" />
        </button>
        <span className="eyebrow">YOUR AI CONNECTION</span>
        <h2 id="ai-heading">내 AI 연결</h2>
        <p>
          채팅과 현재 캐릭터 설정을 연결한 AI로 보내 편집안을 만듭니다. 이미지
          지원 연결에서는 선택한 참고 이미지도 전송합니다. 캐릭터 파일에는 키나
          원본 이미지를 넣지 않습니다.
        </p>
        {info?.mode !== "none" && info && (
          <div className="ai-connected">
            <strong>
              {info.mode === "shared"
                ? "공용 AI 체험 연결됨"
                : info.mode === "meta"
                  ? "Meta API 키 연결됨"
                  : info.mode === "chatgpt"
                    ? "ChatGPT 연결됨"
                    : "OpenAI API 연결됨"}
            </strong>
            {info.account && <p>{info.account}</p>}
            {info.mode === "shared" ? (
              <p>Meta · {info.model} · 텍스트 편집</p>
            ) : (
              <label>
                사용 모델
                <select
                  value={info.model}
                  disabled={pending}
                  onChange={(e) =>
                    void run(() => connection.selectModel(e.target.value))
                  }
                >
                  {!info.model && <option value="">모델을 선택하세요</option>}
                  {info.models.map((m) => (
                    <option key={m.id} value={m.id}>
                      {m.label}
                    </option>
                  ))}
                </select>
              </label>
            )}
            <button
              disabled={pending}
              onClick={() => void run(() => connection.disconnect())}
            >
              연결 해제
            </button>
          </div>
        )}
        {info?.shared && (
          <section className="ai-choice">
            <h3>키 없이 공용 AI 체험</h3>
            <p>{info.shared.message}</p>
            <p>
              텍스트 요청과 현재 캐릭터 설정을 운영자의 서버를 거쳐 Meta로
              전송합니다. 체험 비용은 운영자가 부담하며 캐릭터·변경 이력은 이
              브라우저에 저장돼요. 공용 서버에는 요청 본문을 저장하지 않고
              사용량과 하루 단위 익명 접속 식별자만 기록합니다. 이미지는 본인 AI
              연결에서 이용해 주세요.
            </p>
            {info.mode !== "shared" && connection.useShared && (
              <button
                className="help-done"
                disabled={pending}
                onClick={() => void run(() => connection.useShared!())}
              >
                공용 AI 다시 연결
              </button>
            )}
          </section>
        )}
        {info?.mode === "meta" && (
          <p>
            계정 목록에서 텍스트 Chat Completions·구조화 출력을 지원하는 모델을
            선택하세요. 목록 조회 성공은 실제 편집 성공을 보장하지 않습니다.
            현재 Meta 연결은 텍스트 편집만 지원하며 무료 크레딧은 자동 확인하지
            않습니다.
          </p>
        )}
        <section className="ai-choice">
          <h3>ChatGPT 계정으로 연결</h3>
          {info?.canSignIn ? (
            <>
              <p>
                지원되는 ChatGPT 플랜과 앱 사용 권한이 필요합니다. 공식 로그인
                화면에서 계정을 선택하세요. 서버를 종료하면 다시 로그인해야
                합니다.
              </p>
              <button
                className="help-done"
                disabled={pending}
                onClick={async () => {
                  setPending(true);
                  setError("");
                  try {
                    location.assign(await connection.signIn!());
                  } catch {
                    setError("로그인을 시작하지 못했어요.");
                    setPending(false);
                  }
                }}
              >
                Continue with ChatGPT
              </button>
              {(
                (
                  info as AiStatus & {
                    registrations?: { clientId: string; label: string }[];
                  }
                ).registrations ?? []
              ).map((r, i) => (
                <button
                  className="saved-account"
                  key={r.clientId}
                  disabled={pending}
                  onClick={async () => {
                    setPending(true);
                    try {
                      location.assign(await connection.signIn!(r.clientId));
                    } catch {
                      setError("계정 연결을 시작하지 못했어요.");
                      setPending(false);
                    }
                  }}
                >
                  {r.label} · 연결 {i + 1} 다시 사용
                </button>
              ))}
            </>
          ) : (
            <p>
              ChatGPT 로그인은 현재 로컬 실행에서 지원합니다.{" "}
              <a
                href="https://github.com/Hanzi-Cho/character-studio#자신의-codex로-자유롭게-채팅하기"
                target="_blank"
                rel="noreferrer"
              >
                로컬 실행 안내 ↗
              </a>{" "}
              웹에서는 공용 AI 체험 또는 아래 API 키 방식을 이용하세요.
            </p>
          )}
          <a
            href="https://chatgpt.com/settings/usage"
            target="_blank"
            rel="noreferrer"
          >
            ChatGPT 사용량·앱 권한 관리 ↗
          </a>
        </section>
        <form
          className="ai-choice"
          onSubmit={(e) => {
            e.preventDefault();
            if (consent) void run(() => connection.connectKey(key, provider));
          }}
        >
          <h3>내 API 키로 연결</h3>
          <label>
            AI 공급자
            <select
              value={provider}
              disabled={pending}
              onChange={(event) => {
                setProvider(event.target.value as KeyProvider);
                setKey("");
                setConsent(false);
                setError("");
              }}
            >
              {(info?.keyProviders ?? ["openai"]).map((value) => (
                <option key={value} value={value}>
                  {value === "meta"
                    ? "Meta Model API · 로컬 실행"
                    : "OpenAI API"}
                </option>
              ))}
            </select>
          </label>
          <p>
            {provider === "meta"
              ? "Meta 계정의 API 접근 권한과 크레딧·과금 설정을 먼저 확인하세요. 연결은 모델 목록을 조회하고, 편집 요청부터 모델을 호출합니다. 현재 로컬 실행에서만 지원하며 실제 Meta API 편집은 아직 미검증입니다."
              : "API 사용료는 본인 OpenAI 계정에 청구되며 ChatGPT 구독과 별도입니다."}
            키는 실행 중인 메모리에만 보관하고, 연결을 해제하면 지웁니다.
          </p>
          <label>
            API 키
            <input
              type="password"
              autoComplete="off"
              spellCheck={false}
              value={key}
              onChange={(e) => setKey(e.target.value)}
              placeholder={provider === "meta" ? "Meta Model API 키" : "sk-…"}
              maxLength={512}
            />
          </label>
          <label className="consent">
            <input
              type="checkbox"
              checked={consent}
              onChange={(e) => setConsent(e.target.checked)}
            />
            AI 전송과 내 계정의 API 사용에 동의합니다.
          </label>
          <button
            className="help-done"
            disabled={pending || !consent || !key.trim()}
          >
            {pending ? "연결 확인 중…" : "API 키 연결"}
          </button>
        </form>
        <p className="help-fineprint">
          공용 AI는 운영자가 연결한 Meta의 텍스트 편집입니다. 본인 Meta 키
          연결은 로컬 실행에서 지원합니다. Google 계정 로그인만으로 모델 사용
          권한이 생기지는 않습니다.
        </p>
        {error && (
          <p role="alert" className="error">
            {error}
          </p>
        )}
      </div>
    </dialog>
  );
}
