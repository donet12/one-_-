# ONE마켓 연동 (웹 버전)

당근이지처럼 **우리 주소로 들어가는 멀티계정 관리 웹**이에요.
화면·서버·데이터베이스·알림은 전부 만들어져 있고, **당근과 실제로 주고받는 "엔진" 부분만 개발자분이 붙이면** 됩니다.

- **대표**: 처음 접속 때 대표 아이디를 만들어요. 직원관리에서 직원 아이디를 만들고/지우고/비밀번호를 초기화해요. 대시보드에서 프로필(연동 계정)마다 담당 직원을 정해요.
- **직원**: 대표가 준 아이디로 로그인하면 **자기 담당 프로필·채팅·알림만** 보여요.
- **알림**: 각자 로그인한 기기에서 "알림 켜기"만 누르면, 담당 계정에 채팅이 오면 **그 사람 폰에만** 알림이 와요 (웹 푸시 — 앱 설치·토픽 설정 필요 없음, 폰 화면이 꺼져 있어도 옴).
- **대표 알림**: 내 설정의 "모든 프로필 알림 받기"를 켜면 대표 기기로 전체 알림이 와요.
- **다시 알림**: 답장 안 한 채팅이 남아 있으면 각자 정한 분마다 다시 알려 줘요.

구성: Cloudflare Workers(서버) + D1(데이터베이스) + `public/`(화면). 작은 규모는 무료 한도 안에서 돌아가요.

```
one-market/
├─ wrangler.toml        설정 (database_id, 환경변수, 1분 크론)
├─ schema.sql           데이터베이스 표
├─ migrations/          표 변경 기록 (설치 시 자동 적용)
├─ src/index.js         서버 (/api/*)
└─ public/index.html    화면 (+ sw.js, manifest.json = 웹푸시/홈추가)
```

---

## 처음 올리기 (한 번만)

PC에 Node.js가 있어야 해요. 이 폴더에서 `설치하기.bat`를 더블클릭하면 아래가 자동으로 돌아가요 (처음엔 Cloudflare 로그인 창이 한 번 떠요). 수동으로 하려면:

```bash
npm install
npx wrangler login
npx wrangler d1 create one-market        # 나온 database_id 를 wrangler.toml 에 붙여넣기
npx wrangler d1 execute one-market --remote --file schema.sql
npx wrangler d1 migrations apply one-market --remote
npx wrangler secret put NOTIFY_KEY       # 개발자 연결용 비밀값 (아무도 못 맞힐 긴 문자열)
npx wrangler deploy
```

`deploy`가 끝나면 `https://one-market.<내계정>.workers.dev` 주소가 나와요.
1. 그 주소를 `wrangler.toml`의 `SITE_URL`에 넣고 다시 `deploy` → 알림을 눌렀을 때 그 주소가 열려요.
2. 주소로 들어가면 **대표 아이디 만들기** 화면이 떠요. (대표는 한 번만 만들 수 있어요.)

화면·서버를 고친 뒤에는 `설치하기.bat`(또는 `npx wrangler deploy`)만 다시 하면 돼요.

## 폰 알림 받기 (쓰는 사람용 — 설정 없음)

1. 폰 브라우저로 사이트에 로그인 → 브라우저 메뉴에서 **홈 화면에 추가**.
2. ⚙️ 내 설정 → **🔔 이 기기에서 알림 켜기** 한 번.
   → 끝. 담당 계정에 채팅이 오면 그 폰에만 알림이 와요. (ntfy 같은 별도 앱·토픽 없음)

---

# 📌 개발자분께 — 여기만 붙이면 됩니다

## 구조 — 2층으로 보면 명확해요

```
┌─────────────────────────────────────────────┐
│  윗층:  브라우저 ↔ 우리 서버      ✅ 이미 완성 (건드릴 것 없음) │
│   - 로그인, 세션 토큰, 채팅 화면, 실시간 갱신(15초), 알림 등     │
│   - 당근이지와 동일한 구조. (세션토큰은 만료 시 재로그인, 갱신 없음) │
├─────────────────────────────────────────────┤
│  아랫층: 우리 서버 ↔ 당근 본사    ⬅ ★ 개발자가 채울 "유일한" 부분  │
│   - 당근 토큰 자동 갱신(access/refresh, 회전), 요청 서명        │
│   - 실제 글올리기 · 채팅 전송 · 동네인증 등                    │
│   - 당근이지는 이 통로가 이미 뚫려 있어 작동함.                 │
│     우리는 서버 연결 시 "이 엔진"을 넣어야 완성됨 (지금은 비어 있음). │
└─────────────────────────────────────────────┘
```

**즉, 윗층은 쌍둥이처럼 같고, 아랫층 "당근 연결 통로(엔진)" 하나만 채우면 돼요.**
그 엔진이 맞춰야 할 3개 연결점이 아래 ①②③ 입니다.

> ⚠️ 윗층 세션토큰(브라우저용)과 아랫층 당근토큰을 헷갈리지 마세요.
> - **윗층 세션토큰** = 우리 서버 로그인용. 만료되면 그냥 재로그인(갱신 없음). (이미 구현됨)
> - **아랫층 당근토큰(refreshToken)** = 계속 자동 갱신·회전해서 유지해야 하는 것. ← 엔진이 담당.

---

우리 쪽(화면·로그인·담당자·알림·채팅함·예약·대시보드)은 **다 됐어요.**
개발자분은 **당근과 실제로 통신하는 엔진**만 만들어서, 아래 3개 연결점에 맞춰 주면 됩니다.

연결은 **환경변수(훅 주소)** 로 합니다. `wrangler.toml`의 `[vars]`에 넣고 `deploy` 하세요.
모든 호출에는 `X-Notify-Key: <NOTIFY_KEY>` 헤더가 붙으니, 엔진에서 이 값을 확인해 주세요.

```toml
[vars]
SITE_URL   = "https://one-market.<계정>.workers.dev"
ACTION_HOOK = "https://<개발자서버>/action"   # 글올리기·끌올·동작·토큰갱신 (필수)
SEND_HOOK   = "https://<개발자서버>/send"     # 채팅 답장 전송 (선택)
```

## 해야 할 일 요약

1. **토큰 갱신 (로그인 유지)** — 저장된 토큰(`ONE1~...` 안의 refreshToken)으로, 접속토큰(30분)이 만료되기 전에 **주기적으로 갱신**하고, 갱신 때 새로 받은 refreshToken을 우리 서버에 `PATCH /api/profiles/:id`로 저장. (당근이지와 같은 구조 — 아래 ① 참고)
2. **ACTION_HOOK** — 우리 화면에서 글올리기/끌올/판매완료/삭제/동네인증 등을 누르면 우리 서버가 이 주소로 넘겨요. 엔진이 실제 당근에 반영.
3. **새 채팅 알림(notify) + 채팅 답장(SEND_HOOK)** — 당근에 새 채팅이 오면 우리 `POST /api/notify`로 넣어 주고, 우리 화면에서 보낸 답장은 `SEND_HOOK`으로 받아 실제 당근으로 전송.

---

> **엔진 인증 (중요):** 엔진은 사람이 아니라 24시간 도는 서버라, 로그인 쿠키 대신
> **`X-Notify-Key: <NOTIFY_KEY>` 헤더만으로** 아래 프로필 API를 쓸 수 있게 열어 놨어요.
> - `GET /api/profiles` → **전체 프로필 + 토큰** 한 번에 (갱신 대상 목록)
> - `GET /api/profiles/:id` → 그 프로필 토큰
> - `PATCH /api/profiles/:id` → 새 토큰·상태·당근정보 저장
> 삭제·직원배정·대표기능은 엔진 키로 안 돼요 (사람만). 쿠키 로그인도 그대로 됩니다.

### ① 토큰 갱신 (로그인 유지)

**구조 (당근이지와 동일한 방식):** 사용자가 폰에서 뽑은 **1년짜리 refreshToken(갱신 토큰) 하나만** 넣으면,
엔진이 그 뒤로는 **접속 토큰(30분)이 만료되기 직전에 새로 받아 갈아끼우기를 30분마다 무한 반복**해서
로그인이 끊기지 않게 유지해요.

- **입력 = refreshToken 하나면 충분.** 그 안에 `device_id`·`sub`(계정번호)가 이미 들어 있어서, 30분짜리 접속 토큰은 넣을 필요 없이 refreshToken으로 언제든 다시 받아요.

**연동칸에 들어오는 토큰 형식 = `ONE1~...` (추출기가 이 형식으로 복사해 줌):**
```
ONE1~<base64url(JSON)>      예) ONE1~eyJydCI6ImV5Si4uLiIsInN1YiI6Ii4uLiIsIm5pY2siOiIuLi4ifQ
```
- `ONE1~` 뒤는 **base64url(패딩 없음)** 로 인코딩된 JSON: `{ "rt": "<refreshToken(JWT)>", "sub": "<계정번호>", "nick": "<닉네임>" }`
- **엔진이 풀는 법:** `ONE1~` 접두사를 떼고 → base64url 디코드(길이가 4의 배수가 되게 `=` 패딩 보충) → JSON 파싱 → **`rt` 값(refreshToken)으로 갱신**. `sub`·`nick`은 표시/식별용.
- `token` 칸에는 이 `ONE1~...` 문자열이 그대로 저장돼요. (당근은 이 포장을 못 봄 — 엔진이 풀어서 알맹이만 당근에 보냄)
- **갱신 주기 = 30분(접속 토큰 수명)에 맞춰** 한 번씩. 1~3분처럼 너무 자주 하면 불필요하고 봇 탐지 위험이 커져요.

**⭐ 회전(rotation) — 제일 중요:** 당근이 갱신할 때 **새 refreshToken을 같이 내려주면**, 엔진은 그 **새 refreshToken을 반드시 `PATCH /api/profiles/:id`로 저장**해야 해요. 그러면 1년 수명이 매번 리셋돼서 **엔진이 계속 도는 한 토큰이 사실상 안 죽어요.**

**⚠️ 엔진 생존 수칙 (토큰을 절대 죽이지 않기 — 최우선):**
> 한 번 죽으면 사용자가 그 계정을 폰에 **다시 로그인해서 재추출**해야 하는데, 계정이 많아 이게 매우 번거롭고 어려워요. 그래서 **"죽으면 복구"가 아니라 "애초에 안 죽게 서버 안에서 확실히 살려두기"** 가 이 시스템의 핵심 목표입니다. 엔진은 아래를 반드시 지켜 주세요:
> 1. **24시간 계속 가동**, 죽으면 **자동 재시작** → 마지막 저장된 토큰부터 이어가기.
> 2. **여유 갱신** — 만료(30분) 직전이 아니라 조금 일찍(예: 25분쯤). 단 이건 하드 데드라인이 아님: **그 시점을 놓쳐 접속토큰이 만료돼도 계정은 안 죽어요** (갱신토큰이 살아 있으면 나중에 아무 때나 복구 가능). 그동안은 "일시 정지" 상태일 뿐이니 **짧은 간격(수십 초~1분)으로 성공할 때까지 재시도**하면 자동 복구됩니다.
> 3. 새 refreshToken을 받으면 **즉시 저장(PATCH)**, **저장 성공을 확인하기 전엔 옛 토큰을 버리지 않기.**
> 4. 갱신·네트워크 **실패 시 재시도**. 실패했다고 토큰을 **빈 값/깨진 값으로 덮어쓰지 말 것** (정상 토큰 보존).
> 5. **직전 정상 토큰 1개는 백업** 보관 — 잘못 저장돼도 되돌릴 수 있게.
> 6. **밴 방지(프록시·자연스러운 주기)도 생존의 일부** — 이용정지 당하면 토큰이 아무리 신선해도 죽어요.

이 수칙대로면 **엔진이 도는 한 사실상 재추출할 일이 거의 없어요.** (회전을 바르게 + 항상 가동 = 영구 유지에 가까움)

**그래도 완전히 죽는 경우 & 복구:** 엔진이 오래 꺼져 토큰이 만료됐거나 · 폰에서 그 계정 재로그인 · **이용정지** 당하면 그 계정만 끊겨요. 이땐 `state`를 `out`/`sus`로 저장 → 대시보드 점(회색/빨강)에 바로 보이고 → 사용자가 **그 계정만** 폰 재로그인 후 재추출. (죽은 토큰은 폰 재로그인 없이는 못 살림 — 그래서 위 생존 수칙이 중요.)

- 갱신할 계정 목록과 현재 토큰을 한 번에 읽기:
  ```
  GET /api/profiles                 (헤더 X-Notify-Key)
  → { "profiles": [ { "id":1, "no":"1번", "token":"<refreshToken>", "state":"in", ... }, ... ] }
  ```
- 엔진이 갱신한 **새 refreshToken·상태를 다시 저장** (⭐ 회전 대응 — 새 토큰 오면 꼭 저장):
  ```
  PATCH /api/profiles/:id           (헤더 X-Notify-Key)
  { "token": "<새 refreshToken>", "state": "in" }
  ```
- `state`: `in` 로그인됨 · `out` 로그인 안 됨 · `sus` 이용정지. 대시보드 초록/회색/빨강 점에 바로 반영돼요.
- 우리 화면에서 갱신을 누르면 `POST /api/profiles/:id/action {"action":"refresh"}` 가 ACTION_HOOK으로 `action:"refresh"`를 보내요. 엔진은 갱신 후 위 PATCH로 저장.

### 🛡 봇 탐지 회피 체크리스트 (엔진 필수 — 계정 수가 많을수록 중요)

엔진이 당근에 보내는 모든 요청에 적용. **밴은 되돌리기 어려움(계정 영구 손실 가능)** 이라, 핵심 보호는 **실계정 연결 전에** 갖추고, 세밀 조정은 돌려보며 튜닝.

**A. 서버 붙이기 전 필수 (없으면 바로 밴):**
1. **계정별 프록시 — 가정용/모바일 IP (한국)** 🔴 1순위. 데이터센터(서버) IP는 티남. 계정당 고정(sticky), 계정마다 다른 IP.
2. **기기 지문을 계정마다 다르게** — 요청에 실리는 기기모델·OS·앱버전·기기ID(device_id)가 60개+ 전부 같으면 "한 폰에서 수십 개?"로 걸림. device_id는 토큰에 박혀 고정이므로, 되도록 **여러 기기에서 추출**하고, 나머지 지문(앱버전·헤더 등)은 엔진이 계정마다 다르게.
3. **타이밍 흩뿌리기 + 요청 간격 랜덤** — 60개+를 같은 시각에 몰아서 ❌. 갱신·동작 시각을 분산하고, 요청 사이에 사람이 생각하는 듯한 랜덤 간격.

**B. 붙인 후 튜닝 (기본값으로 시작 → 조정):**
4. **활동 시간대 곡선** — 낮에 많고 밤에 적게. 새벽에 60개+ 활발하면 수상.
5. **날마다 랜덤 요소** — 매일 똑같은 시간·행동 반복 ❌.
6. **계정당 활동량을 사람 수준으로 제한** — 한 계정이 하루 글 수백 개 끌올·채팅 수백 건은 불가능한 양.

**C. 롤아웃 수칙:**
> 필수 보호(1~3) 넣고 → **버려도 되는 소수 계정으로 먼저 테스트** → 며칠 멀쩡하면 → **조금씩 늘리기.** 계정 전부를 한 번에 넣지 말 것 (문제 시 전부 날아감).

### ② ACTION_HOOK — 글올리기·동작

우리 화면의 버튼을 누르면, 우리 서버가 **항상 아래 모양**으로 ACTION_HOOK에 POST 합니다:

```
POST <ACTION_HOOK>
Content-Type: application/json
X-Notify-Key: <NOTIFY_KEY>

{
  "profile_id": 1,
  "profile_no": "1번",
  "token": "ONE1~...",        // 그 프로필에 저장된 토큰 (ONE1~ 풀면 refreshToken)
  "proxy": "http://...",      // 설정했으면 프록시 (없으면 빈값)
  "action": "post",
  "params": { ... }           // 동작별 내용 (아래)
}
```

- 엔진이 **HTTP 200** 으로 답하면 성공으로 처리해요.
- 200이 아니거나 연결 실패면 화면에 "엔진 응답 N / 연결 못 함"으로 표시돼요.

**엔진이 돌려줄 응답 형식 (약속):** 200 본문에 JSON을 주면 화면으로 그대로 전달돼요.
```json
// post / editListing 성공 시 — 글 번호를 꼭 돌려주세요 (끌올·삭제에 필요)
{ "ok": true, "listing_id": "a1b2c3", "url": "https://..." }

// 실패 시 — 이유를 주면 화면에 그대로 보여줘요
{ "ok": false, "error": "부적합한 카테고리로 거부됨" }

// refresh 성공 시 (토큰은 PATCH로 저장하고, 결과만)
{ "ok": true, "state": "in" }
```
- `post`·`editListing`은 **`listing_id`를 돌려주는 게 중요**해요. 이게 있어야 나중에 그 글을 끌올(`bump`)·판매완료(`markSold`)·삭제(`deleteListing`) 할 수 있어요. (돌려준 `listing_id`·`url`은 `PATCH /api/profiles/:id`의 `data.listings[]`에 넣어 두면 대시보드에도 보여요.)
- 실패는 **HTTP 200 + `{"ok":false,"error":"..."}`** 또는 그냥 **비(非)200** 둘 다 실패로 처리해요. 이유 문구를 주면 사용자가 보기 좋아요.

**`action` 종류:**

| action | 뜻 | params 예시 |
|---|---|---|
| `post` | 글 올리기 | `{title, desc, price, category, category_mode, deal, nego, two_region, photos:[url...]}` |
| `editListing` | 글 수정 | `{listing_id, title, desc, price, ...}` |
| `bump` | 끌어올리기 | `{listing_id}` |
| `markSold` | 판매완료 | `{listing_id}` |
| `deleteListing` | 글 1개 삭제 | `{listing_id}` |
| `deleteListings` | 글 여러 개 삭제 | `{listing_ids:[...]}` |
| `communityPost` | 동네생활 글 | `{title, body}` |
| `verifyHood` | 동네 인증 | `{}` |
| `changeHood` | 동네 변경 | `{region/dong}` |
| `refresh` | 토큰 갱신 | `{}` |

**카테고리(`category_mode`)**
- `"manual"`: `category`에 고른 값이 들어옴 → 그대로 올리기.
- `"auto"`: `category`는 비어 있음 → **앱처럼 당근에 사진·제목으로 추천받아** 그 카테고리로 올리기. ("게시글 종류에 부적합" 거부를 줄이는 용도)

**사진(`photos`)**: `https://` 이미지 주소 배열로 와요.

**예약 글**: 예약은 우리 서버가 1분마다 검사해서, 시간이 되면 위와 똑같이 `action:"post"`로 ACTION_HOOK에 보내요. 엔진은 예약을 따로 신경 쓸 필요 없이 들어온 `post`만 처리하면 됩니다.

### ③ 새 채팅 알림 + 답장

**(a) 당근에 새 채팅이 오면 → 우리에게 알려주기**
```
POST https://<주소>/api/notify
Content-Type: application/json
X-Notify-Key: <NOTIFY_KEY>

{ "profile_no": "1번", "from": "루이", "msg": "아직 판매하시나요?" }
```
- `profile_no`는 대시보드 번호(예: `1번`). `profile_id`(숫자)로 보내도 됨.
- 서버가 담당 직원·전체알림 대표에게 **웹 푸시**를 보내고, 💬 채팅 화면과 알림함에 쌓아요.
- 응답: `{"ok":true,"sent_to":2}` (`sent_to` = 푸시 받은 사람 수)

**실시간 채팅 갱신 — 현재 방식 & 롱폴(선택):**
- 지금 화면은 **15초마다 자동 새로고침**으로 새 채팅을 가져와요. (당근이지 자료의 "주기적 새로고침"과 같은 방식 — 가장 단순하고, 이미 작동함)
- 더 즉각적으로 하려면 당근이지처럼 **롱폴(`GET /api/wait?v=&timeout=25`)** 로 올릴 수 있어요. 다만 **Cloudflare Workers에서는 요청을 25초간 붙잡는 롱폴이 비효율적**(CPU·과금)이라, 지금은 새로고침이 더 적합해요. 롱폴은 엔진/서버를 일반 서버로 옮길 때의 **선택 업그레이드**로 두면 됩니다. (어느 쪽이든 새 채팅의 출처는 엔진의 `POST /api/notify` 입니다.)

**(b) 우리 화면에서 보낸 답장 → 실제 당근으로 보내기**
- 화면에서 답장을 보내면 `POST /api/chats/send`로 기록되고, `SEND_HOOK`이 있으면 서버가 그쪽으로 넘겨요:
  ```
  POST <SEND_HOOK>   (X-Notify-Key 헤더)
  { "profile_id": 1, "profile_no": "1번", "to": "루이", "text": "네 판매중이에요" }
  ```
  엔진이 200으로 답하면 전송 완료로 처리.

- **사진 보내기** (UI·훅 완성됨, 엔진 붙이면 켜짐): 화면에서 사진을 고르면 1280px로 줄여 JPEG로 인코딩해 같은 `/api/chats/send`로 보내고, SEND_HOOK엔 아래처럼 `type:"photo"`가 붙어요:
  ```
  POST <SEND_HOOK>   (X-Notify-Key 헤더)
  { "profile_id":1, "profile_no":"1번", "to":"루이",
    "type":"photo", "photo":"data:image/jpeg;base64,...", "w":1280, "h":960, "text":"" }
  ```
  엔진은 이 `photo`(base64 jpeg)를 당근 사진 전송(예: `/api/upload?channelId=&w=&h=`, 본문 raw jpeg)으로 올리면 됩니다. (사진은 용량 때문에 우리 DB엔 저장 안 하고 화면엔 "📷 사진"으로 표시)

**(c) 계정 상태/제재 알림** (선택): 이용정지 등 알리고 싶으면
```
POST /api/alert   (X-Notify-Key)
{ "profile_no": "1번", "type": "이용정지", "msg": "..." }
```
→ 알림함의 "확인필요"에 쌓이고 푸시도 가요.

### ④ 대시보드에 당근 정보 채우기 (선택)

개발자 아이디 로그인 상태에서 `PATCH /api/profiles/:id`에 `data`를 보내면 대시보드에 바로 보여요. 보낸 칸만 바뀌어요.

```json
{ "data": {
    "temp": 37.2, "loc": "역삼동", "region": "강남구",
    "listings": [{ "listing_id":"...", "title":"...", "price":"40,000원", "img":"https://...", "status":"판매중", "views":31, "likes":2, "chats":1 }],
    "hoods": [{ "name":"역삼동", "verified":true }],
    "feed": [{ "title":"...", "sub":"역삼동 · 3분 전", "price":"700,000원", "img":"https://..." }]
} }
```

---

## 전체 API 요약

| 주소 | 누가 | 하는 일 |
|---|---|---|
| `GET /api/setup-status`, `POST /api/setup` | 처음 1번 | 대표 아이디 만들기 |
| `POST /api/login`, `/api/logout`, `GET /api/me` | 모두 | 로그인 (쿠키 `om_session`, 30일) |
| `POST /api/me/password` | **대표만** | 비밀번호 바꾸기 |
| `GET /api/push/key`, `POST /api/push/subscribe`, `/api/push/unsubscribe` | 모두 | 웹푸시 구독 |
| `GET/PUT /api/me/push`, `POST /api/me/push/test` | 모두 | 알림 설정·테스트 |
| `GET/POST /api/staff`, `PATCH/DELETE /api/staff/:id` | 대표 | 직원 아이디 관리 |
| `GET/POST /api/profiles` | 대표=전체, 직원=담당만 | 프로필 목록·추가 |
| `GET/PATCH/DELETE /api/profiles/:id` | 담당자·대표 | **토큰·프록시·data·상태** (담당변경·번호·삭제는 대표만) |
| `POST /api/profiles/:id/action` | 담당자·대표 | **동작 실행 → ACTION_HOOK** |
| `GET/POST/DELETE /api/scheduled` | 담당자·대표 | 예약/바로 올리기 (여러 프로필 `items[]`) |
| `GET /api/chats`, `/api/chats/messages`, `POST /api/chats/read`, `/api/chats/send` | 담당자·대표 | 채팅함·대화·읽음·보내기 |
| `POST /api/profiles/:id/replied` | 담당자·대표 | 그 프로필 채팅 전체 "답장함" 표시 (화면 내부용) |
| `GET /api/notis` | 담당자·대표 | 안 읽은 채팅 수 |
| `POST /api/alert`, `GET /api/alerts`, `POST /api/alerts/:id/check`, `/api/alerts/check-all` | 혼합 | 계정 알림함 |
| `GET/PUT /api/me/memo`, `GET/PUT /api/settings/ai` | 모두 | 메모·AI키 (키는 다시 안 내려줌) |
| `POST /api/notify` | **엔진** | 새 채팅 알림 (`X-Notify-Key`) |

**서버→엔진 (개발자가 받는 쪽):** `ACTION_HOOK`(동작·글), `SEND_HOOK`(답장). 둘 다 `X-Notify-Key` 헤더로 검증.
**엔진→서버 (개발자가 호출하는 쪽, 쿠키 없이 `X-Notify-Key`만):** `GET /api/profiles`(전체+토큰), `GET/PATCH /api/profiles/:id`(토큰 읽기/저장), `POST /api/notify`(새 채팅).

## 참고: 당근이지 엔드포인트 ↔ 우리 대응표 (역분석)

당근이지 브라우저가 부르는 자기 서버 주소를, 우리 쪽 대응 기능과 맞춰둔 표예요. (2층 구조·롱폴·사진 설명은 위쪽 해당 섹션 참고)

| 당근이지 주소 | 우리 대응 |
|---|---|
| `POST /api/login` → token | `/api/login` (+ om_session 쿠키) |
| `GET /api/me` (perms) | `/api/me` |
| `GET /api/art/feed?pane=&region=` | 대시보드 `data.feed` |
| `GET /api/channels?ep=&since=` | `/api/chats` |
| `POST /api/send {channelId,text}` | `/api/chats/send` → SEND_HOOK |
| `POST /api/upload?channelId=&w=&h=` (raw jpeg) | `/api/chats/send` 사진(type:photo) → SEND_HOOK |
| `POST /api/art/create {...}` | ACTION_HOOK `post` |
| `POST /api/art/bump {pane,id}` | ACTION_HOOK `bump` |
| `POST /api/art/region/verify {...}` | ACTION_HOOK `verifyHood` |
| `GET /api/wait?v=&timeout=25` (롱폴) | 15초 새로고침 (롱폴은 선택) |
| `POST /api/logout` | `/api/logout` |

참고로 당근이지 브라우저는 세션토큰 하나(`X-Session`)만 들고 다녀요(우리 `om_session`과 같은 계열). 이 자료는 당근이지의 **윗층(브라우저↔자기서버)만** 보여주고, **아랫층(서버↔당근 본사) 엔진**은 안 나와요 — 그게 개발자 몫.

## 데이터베이스 바꾸기

`migrations/` 폴더에 `000N_이름.sql`로 새 파일을 넣고 `설치하기.bat`를 실행하면 자동 적용돼요.

## 내 PC에서 시험

```bash
echo NOTIFY_KEY=testkey > .dev.vars
npx wrangler d1 execute one-market --local --file schema.sql
npx wrangler d1 migrations apply one-market --local
npx wrangler dev
```
→ http://localhost:8787
