# 모델 연결

[영문 안내](models.md)가 정본이다.

**설정 → 모델 → 연결 → 공급자 추가**에서 공급자, OpenAI 호환 주소 또는 외부 ACP 에이전트를 고른다. 연결한 모델은 입력창에서 선택한다. 대부분 별도 프로필 없이 바로 쓸 수 있다.

[소스에서 실행](../../README.ko.md#소스에서-빌드)할 때는 `pnpm serve`로 새로 빌드하거나 `pnpm corral dev`로 기존 빌드를 연다. 화면 변경을 바로 확인하려면 `pnpm dev --live`를 실행하고 터미널의 `http://localhost:5173/#bootstrap=…` 링크를 연다. 이 링크는 공유하지 않는다. `pnpm dev`만 실행하면 모의 응답을 쓴다.

모델 선택기는 직접 저장한 프로필을 먼저 보여 주고, 공급자별로 최신 모델을 앞에 둔다. 출시일을 알 수 없으면 같은 계열의 버전과 날짜 표기를 참고한다. 저장한 기본값과 즐겨찾기 순서는 그대로 유지한다.

## 연결 방법

| 방법 | 연결 절차 |
| --- | --- |
| 구독 | ChatGPT, Claude, GitHub Copilot 등 지원하는 로그인 방식을 고른 뒤 공급자 페이지에서 로그인한다. 이용 약관과 사용 가능한 모델을 확인한다. Corral은 직접 저장한 로그인을 갱신할 수 있다. |
| Codex CLI | `openai-codex` 연결에 `$CODEX_HOME/auth.json` 또는 `~/.codex/auth.json`을 읽어 쓸 수 있다. Corral은 이 파일을 수정하거나 갱신하지 않는다. 만료되면 Codex에서 다시 로그인한다. |
| API 키 | 연결 창에 입력한다. 표준 키 인증을 쓰는 내장 공급자는 서버 환경 변수(`OPENAI_API_KEY`, `ANTHROPIC_API_KEY` 등)보다 저장한 키를 우선한다. |

Corral은 직접 받은 자격 증명을 `credentials.json`에 권한 `0600`으로 저장한다. 저장 위치를 바꾸려면 `CORRAL_CONFIG_DIR`에 작업공간 밖의 디렉터리를 지정한다. Unix 기본값은 `$XDG_CONFIG_HOME/corral/playbook-profile` 또는 `~/.config/corral/playbook-profile`이다. Windows에서 `APPDATA`가 있으면 `%APPDATA%\corral\playbook-profile`을 쓴다. 연결을 해제해도 환경 변수와 외부 로그인은 남는다.

## 회의 판정 모델

**설정 → 모델 → 회의 판정 모델**에서 방식을 고르고 **회의 기본값 저장**을 누른다. Studio에서 참가자가 둘 이상인 새 회의에 적용한다. 회의를 만들 때 바꾸거나 기존 회의의 **참가자**에서 그 회의만 변경할 수 있다.

| 방식 | 선택 방법 |
| --- | --- |
| 로컬 · EmbeddingGemma 2 | 처음 쓰는 기본값이다. 로컬 AI를 설치하면 기기에서 판정한다. 미설치 시 최근 발언과 순서로 응답자를 고르고 비서가 답변을 직접 검토한다. |
| 연결한 채팅 모델 | 최신 모델부터 보거나 **입력 단가 낮은 순**으로 바꿔 비교한다. 같은 이름이어도 공급자와 구독 표시를 확인한다. Codex 구독으로 Luna를 쓰려면 **OpenAI Codex · 구독 연결**을 고른다. |
| 전용 판정 모델 | OpenAI 또는 Google API 키를 연결하고 GPT-6 Luna 또는 Gemini Decision 2를 고른다. |

외부 모델은 응답자를 고를 때 메시지, 최근 발언, 후보의 이름과 역할을 받는다. **실시간 정리**를 켜면 답변 후 질문·답변과 결정판 일부를 보고 지금 정리할 내용이 있는지 따로 판단한다. 두 판정에는 각각 사용량이 발생할 수 있다. **지금 정리하기**는 판정을 기다리지 않고 비서에게 직접 맡긴다.

## 프로필

CLI에서 쓸 이름이나 별도 컨텍스트 설정이 필요하면 **설정 → 모델 → 프로필 → 프로필 추가**에서 모델을 고른 뒤 저장한다. 변경 사항은 이후 실행부터 적용된다. 다른 곳에서 프로필을 변경했다면 편집 중인 내용이 화면에 남는다. **최신 설정에서 다시 시작**을 누르기 전에 옮길 내용을 확인한다.

작업공간의 `.corral-state/config.json`에서 지정할 수도 있다. `modelProfiles` 배열이 있으면 빈 배열 `[]`도 그대로 따른다. 이 필드가 없을 때만 아래 기본값을 쓴다.

| 자격 증명 | 기본 프로필 |
| --- | --- |
| Corral이 저장한 OpenAI 자격 증명이 있음 | `openai`의 `model-a`와 `model-b` |
| 그 자격 증명이 없고 Codex CLI 로그인이 있음 | `openai-codex`의 같은 두 프로필 |
| 둘 다 없음. 환경 변수 키만 있는 경우도 포함 | 기본 프로필 없음. 연결한 모델을 고르거나 `--model-profile`에 지정할 프로필을 만든다. |

대화에 저장한 모델과 새 대화의 기본 모델은 별도다. 저장한 선택을 쓸 수 없으면 전송 전에 사용 가능한 모델을 다시 고른다.

## OpenAI 호환 엔드포인트 (Ollama, LM Studio, OpenRouter)

1. **공급자 추가 → OpenAI 호환 주소**에서 `http://127.0.0.1:11434/v1` 같은 API 기본 주소를 입력한다. Studio가 연결 ID를 만든다. 이름을 비우면 호스트를 표시 이름으로 쓴다.
2. 주소는 HTTPS를 쓴다. `localhost`, `127.0.0.1`, `[::1]`에만 HTTP를 허용한다. 사용자 정보, 쿼리와 프래그먼트는 넣지 않는다.
3. **API 키** 또는 **키 없음**을 선택하고 새 주소는 **연결**, 수정한 주소는 **저장**을 누른다. `access: "none"`이면 고정 대체값 `no-key`만 보낸다. `api_key`는 키를 입력한 origin에 묶인다. 프로토콜, 호스트 또는 포트가 바뀌면 키를 다시 입력한다.
4. `/models`에서 가져온 목록을 확인한다. 주소, 키 순서로 저장한 뒤 목록을 가져온다. **API 키** 방식에서 키를 비워 두려면 같은 origin에 이미 저장한 키가 있어야 한다. 오류가 나면 창에서 다시 시도하고 필요하면 키를 다시 입력한다. API 오류 응답을 받으면 입력한 키를 지운다. 저장 전 통신이 끊기면 입력값이 남을 수 있다.

직접 설정할 때는 아래에서 필요한 항목만 기존 배열에 추가한다. 내장 공급자와 겹치지 않는 고유한 ID를 쓴다. 엔드포인트는 최대 10개, 각 엔드포인트에 직접 적는 모델은 최대 50개다. **설정 파일이나 채팅에 키를 적지 않는다.** 키는 연결 화면에서 저장한다. 아래 한도는 예시다.

```json
{
  "schemaVersion": "0.1",
  "modelProviders": [
    {
      "id": "local-ollama",
      "name": "Ollama",
      "baseUrl": "http://127.0.0.1:11434/v1",
      "access": "none",
      "models": [{ "id": "llama3.2", "contextWindow": 128000, "maxOutput": 4096 }]
    },
    {
      "id": "hive",
      "name": "Hive",
      "baseUrl": "https://api-cdn.thehive.ai/api/v3",
      "access": "api_key",
      "models": [{ "id": "deepseek-ai/deepseek-v4.1-flash-1017" }]
    }
  ],
  "modelProfiles": [
    { "id": "local-chat", "provider": "local-ollama", "model": "llama3.2" },
    {
      "id": "deepseek-hive",
      "provider": "hive",
      "model": "deepseek-ai/deepseek-v4.1-flash-1017",
      "contextWindow": 120000,
      "compaction": { "reserveTokens": 16384, "keepRecentTokens": 20000 }
    }
  ]
}
```

한도와 기능은 항목별로 모델에 직접 적은 값 → 알려진 주소와 모델 조합 → `/models` 응답 → models.dev 카탈로그 → 기본값 순으로 정한다. 기본값은 컨텍스트 32,000토큰, 출력 4,096토큰, 텍스트 입력, 추론 꺼짐이다. 가져온 목록을 설정 파일에 쓰지 않는다.

Pi가 인식하지 못하는 호스트의 추론 모델에는 `low`, `medium`, `high`를 `reasoning_effort`로 보낸다. 서버가 이 형식을 거절하면 해당 모델에 `"reasoning": false`를 지정한다. 알려진 호스트는 Pi의 매핑을 따르며 공급자 기본값만 제공하는 곳도 있다. 자세한 규칙은 [모델 실행 명세](../specs/llm-runtime.md)를 따른다.

## Hive의 DeepSeek V4.1 Flash

Hive API 키와 `https://api-cdn.thehive.ai/api/v3`를 쓴다. VA1 계정이면 `https://api-va1.thehive.ai/api/v3`를 쓴다. 아래 설정은 이 두 주소에서 모델 ID까지 일치할 때만 적용된다.

[DeepSeek V4.1 Flash](https://docs.thehive.ai/docs/deepseek-v41-flash)는 `deepseek-ai/deepseek-v4.1-flash-1017`을 고른다. Corral에 등록된 값은 컨텍스트 1,000,000토큰, 출력 4,096토큰, 이미지 입력 지원이다. 위 예시 프로필은 창을 120,000토큰으로 줄였다. 추론은 `off`(`none`으로 전송), `low`, `high`, `max`를 고를 수 있다.

## Hive의 GLM 5.3 Flash

같은 연결에서 `zai-org/glm-5.3-flash`를 고른다. [GLM 5.3 Flash](https://docs.thehive.ai/docs/glm-53-flash)는 추론 `low`, `high`, `max`를 지원한다. `off`는 없다. 한도는 모델에 직접 적은 값 → `/models` 응답 → 카탈로그 → 기본값 순으로 정한다.

두 모델 모두 공급자 기본값을 고르면 추론 수준을 보내지 않는다. [Hive 채팅 API](https://docs.thehive.ai/docs/chat-completions-openai-compatible-llms)에 SSE와 `max_completion_tokens`를 쓰고 `developer` 역할은 보내지 않는다.

## 사용량과 비용

실행과 회의에는 기본 사용량 예산이 없다. 진행이 없다는 경고만으로는 비용 발생이 멈추지 않는다. 실제 실행을 지켜보고 필요하면 취소한다. 공급자의 한도와 과금은 그대로 적용된다. 사용량이나 요금 정보가 없다고 무료로 보지 않는다. 동시 모델 요청 6개와 상주 실행 12개는 동시성 기본값이다.

## 프로필 컨텍스트와 압축

**프로필**에서 고급 설정을 연다. **컨텍스트 창**에는 1~10,000,000토큰, **요약 여유**와 **최근 기록**에는 0 이상의 안전한 정수를 넣는다. 비우면 상속한다. 압축 설정에 입력한 0은 명시한 값으로 쓴다.

- 컨텍스트는 프로필에 직접 적은 값 → 공급자와 모델 조합에 적은 값 → 모델 자체 한도 순으로 정한다. **연결** 화면이나 `/autocompaction 200k`로 바꿀 때 프로필에 직접 적은 값이 있으면 해당 프로필을 고친다. 없으면 공급자와 모델 조합에 적용하므로 프로필 없이 고른 모델에도 쓰인다.
- 압축 기본값은 창 크기와 출력 한도에 맞춰 정한다. `reserve < context`와 `keep < context - reserve`를 지킨다. 편집 화면에는 실제 적용값과 출처가 나온다. 창을 늘려도 공급자의 실제 한도는 늘어나지 않는다.
- 일반적인 입력 기준은 `max(1, floor((context - reserve) × 0.9))`다. 측정한 입력이 이 값을 넘으면 자동 압축할 수 있다. 이력 관리나 공급자의 한도 초과로도 별도 압축이 일어날 수 있다. 요약 여유 0은 압축을 끄지 않고 최근 기록 0은 원문 전체 삭제를 보장하지 않는다. 요약 여유로 답변 길이를 정할 수는 없다.
- 실행 중에는 병렬 작업까지 시작 때의 정책을 유지한다. 새 값은 이후 실행부터 적용한다. 대기 중인 요청은 실제로 시작할 때 적용한다.
