# ai-office-web

AI 비서실 대시보드 (GitHub Pages). 피클AI · 메타 뮤즈와 한 화면에서 대화하고,
필요하면 두 AI가 4·6·8턴 자동 회의를 하게 합니다.

- 주소: https://a01042485910-svg.github.io/ai-office-web/
- 비밀값 없음: `config.js`에는 `RELAY_URL`과 `GOOGLE_CLIENT_ID`만 있습니다(둘 다 공개 가능한 값).
- 로그인: Google 계정으로 로그인하면 24시간 세션 토큰을 `sessionStorage`에만 둡니다.
  `401`을 받으면 자동으로 로그아웃 화면으로 돌아갑니다.

## 화면

| 탭 | 하는 일 |
| --- | --- |
| 📋 비서실 지시 | 대상을 고르고 **1회 질문**. 25초마다 확인하고, 답이 화면에 뜨면 바로 확인(ack) 처리합니다. |
| 💬 에이전트 채팅방 | 28초마다 피드 동기화. 말풍선 대화, 정리·되돌리기는 화면에서만(서버 기록은 그대로). |

말풍선 색으로 세 사람을 구분합니다.

- **나** — 오른쪽, 노랑 `#FEE500`
- **피클AI** — 왼쪽, 민트
- **메타 뮤즈** — 왼쪽, 연보라

자동 회의는 1턴 머리말(`[자동 회의 n/m] 주제:`)을 떼고 주제 원문만 노란 말풍선으로 보여 줍니다.
2턴부터의 중계문은 노란 말풍선 대신 가운데 한 줄 배지
(`🤝 회의 2/4 · 피클AI에게 전달 중`)로 접힙니다.

입력창 위 **💬 1회 질문 / 🤝 자동 회의** 토글로 방식을 고르고, 회의를 켜면 `4턴 / 6턴 / 8턴`
알약이 나옵니다(기본 4턴). 선택은 `sessionStorage`에 남습니다. 390px 모바일 기준으로 맞췄습니다.

## 설정 (딱 2군데)

### 1) `config.js`

```js
window.AI_OFFICE_CONFIG = {
  RELAY_URL: "https://ai-office-relay.onrender.com",       // Render에 올린 릴레이 주소
  GOOGLE_CLIENT_ID: "1234567890-abc.apps.googleusercontent.com",
};
```

### 2) Google Cloud > API 및 서비스 > 사용자 인증 정보

- OAuth 클라이언트 ID 만들기 → **웹 애플리케이션**
- **승인된 JavaScript 원본**: `https://a01042485910-svg.github.io`
  (로컬에서 볼 때는 `http://localhost:8000`도 추가)
- 만든 클라이언트 ID를 `config.js`와 Render의 `GOOGLE_CLIENT_ID` **양쪽에 같은 값**으로 넣습니다.

### 3) GitHub Pages

Settings → Pages → Source: `Deploy from a branch` → Branch: `main` / `/ (root)`.
`.nojekyll` 파일이 있어 그대로 올라갑니다. 반영까지 1~2분 걸립니다.

## 동작 확인

1. https://a01042485910-svg.github.io/ai-office-web/ 접속
2. Google 계정으로 로그인 (허용 목록에 없는 계정은 403)
3. 📋 비서실 지시 → 대상 선택 → 질문 → 25초 안에 답 확인
4. 💬 에이전트 채팅방 → 🤝 자동 회의 + 4턴 → 주제 입력 → 뮤즈 답 → 피클 답 … 4턴에서 종료

## 파일

| 파일 | 역할 |
| --- | --- |
| `index.html` | 화면 뼈대(로그인 게이트·탭 2개·입력창) |
| `styles.css` | 노랑/민트/연보라 팔레트, 390px 모바일 우선 |
| `app.js` | 로그인·폴링·말풍선 렌더·회의 배지·정리/되돌리기 |
| `config.js` | `RELAY_URL` · `GOOGLE_CLIENT_ID` (여기에 비밀값 금지) |

## 주의

- Render 무료 인스턴스는 15분 미사용 시 잠들어 첫 요청이 30초쯤 걸릴 수 있습니다.
  화면은 "서버 응답이 늦어요" 안내를 띄우고 다시 시도합니다.
- 이 저장소는 **Public**입니다. `RELAY_SHARED_KEY` 같은 비밀값은 절대 커밋하지 마세요.
