/* 이야기114 VT 재현 — 라우터 · 렌더러 · GO 명령 · 채팅 시뮬레이터 */
(function () {
  "use strict";

  /* 회원제 PHP baseURL — 호스트 인지 (2026-12-18 사용자: "로그인 관련만
   * iyagi114.com 사이트에 접속하여 가지고 오고, html/js는 기존과 동일하게
   * GitHub에서 — 트래픽이 많이 들어가면 안 됨"). GitHub Pages 배포판은
   * 정적만 호스팅하므로 로그인 관련(whoami·logout·가입·찾기 링크)만
   * iyagi114.com으로 절대 경로 발송. 같은 호스팅(01410.iyagi114.com·
   * 로컬 컨테이너)에서는 상대 경로 유지. */
  const PHP_BASE = location.hostname.endsWith("github.io")
    ? "https://01410.iyagi114.com/"
    : "";

  const view = () => document.getElementById("view");
  const modalEl = () => document.getElementById("modal");
  const cmdEl = () => document.getElementById("cmd");
  const cmdMsgEl = () => document.getElementById("cmd-msg");
  const go = (hash) => { location.hash = hash; };
  /* 강퇴/폐쇄 확인 — 방 목록으로. 해시가 이미 #/chat이면 hashchange가
   * 발화하지 않으므로(render 미호출) 직접 그린다(검증 스크립트 311행의
   * 스테일 해시 함정과 동일). */
  function __heytelGoChat() {
    if (location.hash === "#/chat") render();
    else location.hash = "#/chat";
  }

  const state = {
    user: localStorage.getItem("heytel_user") || "",
    token: localStorage.getItem("heytel_token") || "",
    isAdmin: false, /* 게시판 관리자 — auth/whoami의 admin 플래그 (2026-12-18) */
    chatTimer: null,
    chatIdx: 0,
  };

  /* 폼 토글 — "방 개설"·"쓰기" 폼은 버튼 클릭 시에만 노출(사용자 결정
   * 2026-12-12). 같은 화면 내 재렌더(원장 이벤트 등)에는 생존하고,
   * 해시 head가 바뀌면 리셋 — 재진입 시 버튼부터 다시 누른다. */
  const uiFormOpen = { room: false, write: false };
  let lastHead = "";
  /* 게시판 삭제 2단계 확인 — 첫 클릭은 delAsk에 표시("정말 삭제할까요?"),
   * 두 번째 클릭에 실행 (2026-12-18). 화면 이탈 시 리셋. */
  let delAsk = 0;
  /* 게시판 수정 폼 — 상세 화면에서 열림 (같은 글 id). 삭제와 동일 인가
   * (관리자·글쓴이). 화면 이탈 시 리셋 (2026-12-18). */
  let editOpen = 0;
  /* 게시판 안내 1줄 — 등록·삭제 완료 등 (2026-12-18 사용자: "글을 작성하고
   * 나면 그냥 리스트가 보여야" — 성공 시 폼은 접고, 안내는 목록 위 여기).
   * 성공 안내는 6초 후 자동 소멸, 실패 안내는 다음 액션까지 유지. */
  let boardNote = null;
  let boardNoteTimer = 0;
  function noteBoard(text, err) {
    boardNote = { text: text, err: !!err };
    clearTimeout(boardNoteTimer);
    if (!err) {
      boardNoteTimer = setTimeout(() => {
        boardNote = null;
        const head = ((location.hash || "").replace(/^#\/?/, "").split("/").filter(Boolean)[0]) || "login";
        if (head === "board") render();
      }, 6000);
    }
    /* 즉시 반영 — done() 경로(등록 완료)는 뒤늦은 리렌더가 없어 여기서
     * 그려야 한다 (2026-12-18 종단 프롭 안내 공백 규명). 게시판 화면에서만. */
    const head = ((location.hash || "").replace(/^#\/?/, "").split("/").filter(Boolean)[0]) || "login";
    if (head === "board") render();
  }

  /* 등장 효과(커튼)·스크롤 상단 이동 — 화면 "이동" 시에만 재생한다
   * (2026-12-12 사용자: "대화마당에서 잦은 리프레시"). vkey(해시 경로)가
   * 같으면 데이터 리렌더로 간주 — DOM만 제자리 교체한다. 실측: 타
   * 클라이언트 1명 입장 시 목록 8초에 커튼 8회(원장 발행 7건이 스로틀
   * 창 120ms보다 긴 130~270ms 간격으로 도착 — 각각 전체 리렌더).
   * 체감 리프레시 = 커튼 재시작 = 이동 횟수로 제한된다. */
  let lastVKey = null;

  const esc = (s) => String(s).replace(/[&<>"]/g,
    (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]));
  const pick = (arr) => arr[Math.floor(Math.random() * arr.length)];
  /* 표시 이름 — 빈 ID·기본 접속자는 '손님' (따옴표로 자리표시자 구분, 2026-12-12 사용자 요청) */
  const dispName = (u) => (u && u !== "손님" ? esc(u) : "'손님'");
  /* 방장 표시 — owner는 키(닉-접미)로 저장된다(동명 판별). 표시는 접미 제거
   * 닉으로 — 접미 없는 과거 값(닉 그대로)은 그대로 표시된다 */
  const ownerNick = (k) => (k ? String(k).replace(/-[a-z0-9]{4}$/, "") : "");

  /* ── 렌더 헬퍼 ── */
  const title = (t, sub) =>
    `<h1 class="screen-title"><span class="ansi-y">■</span>${esc(t)}` +
    (sub ? ` <span class="dim">— ${esc(sub)}</span>` : "") + `</h1>`;
  const back = (hash, label) =>
    `<p class="backline"><a data-href="${hash}">◀ ${esc(label || "앞 화면")}</a></p>`;
  const link = (hash, text) => `<a data-href="${hash}">${esc(text)} ▶</a>`;

  /* ── 로그인 ── */
  function viewLogin() {
    return title("이야기114 로그인") + `
      <div class="panel loginbox">
        <div class="row"><label for="login-id">아 이 디</label><input id="login-id" type="text" maxlength="12" placeholder="iyagi114"></div>
        <div class="row"><label for="login-pw">비밀번호</label><input id="login-pw" type="password" maxlength="12" placeholder="••••"></div>
        <div class="actions"><button id="btn-connect" type="button">접 속</button></div>
        <p style="text-align:center;margin:10px 0 0;font-size:13px">
          <a href="${PHP_BASE}register.php" style="color:var(--cyan);text-decoration:underline">회원가입</a>
          ·
          <a href="${PHP_BASE}forgot.php" style="color:var(--cyan);text-decoration:underline">아이디/비밀번호 찾기</a>
        </p>
      </div>` +
      (kickedNote ? `<p class="login-err">${esc(kickedNote)}</p>` : "") +
      (loginErr ? `<p class="login-err">${esc(loginErr)}</p>` : "");
  }

  let kickedNote = "";  /* 단일 세션에서 밀려났을 때 로그인 화면 안내 */
  let loginErr = "";    /* 로그인 검증 실패 사유(auth.php reason) — kickedNote와 동일 자리 표시 */

  /* 공용 JSONP — 스크립트 태그로 PHP_BASE 하위 엔드포인트를 호출한다
     (CORS 면제, 세션 쿠키 동봉 — whoami·auth 공용, 2026-12-18).
     배경: 호스팅 서버가 Access-Control-Allow-Origin:*를 전역 붙이는데
     실행 순서가 .htaccess 이후라 cross-origin fetch의 구체 origin +
     credentials 요원과 충돌(중복 ACAO/와일드카드) — script 태그는 CORS
     검사를 건너뛴다. 세션 쿠키(SameSite=None)는 script 태그 요청에
     따라간다. cb=·t= 파라미터 자동 첨부(호출마다 유일 URL = 캐시 우회).
     성공 시 파싱 객체, 404(onerror)·5초 타임아웃이면 null. */
  function jsonp(path, query) {
    return new Promise((resolve) => {
      const name = "__heytelJsonp" + Date.now();
      const sc = document.createElement("script");
      let done = false;
      const finish = (v) => {
        if (done) return;
        done = true;
        delete window[name];
        sc.remove();
        resolve(v);
      };
      window[name] = finish;
      sc.onerror = () => finish(null);
      sc.src = PHP_BASE + path + "?cb=" + encodeURIComponent(name)
              + "&t=" + Date.now() + (query || "");
      document.head.appendChild(sc);
      setTimeout(() => finish(null), 5000);
    });
  }

  /* 세션 검사 — 회원제 위임(2026-12-18): php/whoami.php가 있으면 그 세션을
     권위 출처로 본다. 회원 세션이 SPA 로컬 접속보다 우선 — 로그인 후 루트로
     redirected 된 경우(state.user가 비어 있어도) 닉네임을 승격해 환영
     인사의 이름으로 쓴다(사용자 보고: "닉네임을 넣었는데 id로 환영 인사").
     whoami가 없으면(정적 서버 404) 기존 토큰 api/session 검사로 폴백,
     그것도 없으면(프록시 없는 미러) 클라이언트 접속을 유지한다. */
  function sessionCheck() {
    /* 폴백 — 기존 토큰 세션 검사 (세션 API가 있는 서버용) */
    const tokenFallback = () => {
      if (!state.user || state.user === "손님" || !state.token) return;
      fetch(`api/session?id=${encodeURIComponent(state.user)}&token=${encodeURIComponent(state.token)}`, { cache: "no-store" })
        .then((r) => (r.ok ? r.json() : null))
        .then((j) => {
          if (!j) return;  /* 비-JSON(정적 서버 404 등) — 무검증 */
          if (j.ok === false) {
            kickedNote = j.reason || "다시 로그인해 주세요";
            state.user = ""; state.token = "";
            localStorage.removeItem("heytel_user");
            localStorage.removeItem("heytel_token");
            go("#/login");
            render();
          }
        })
        .catch(() => { /* 세션 API 없음 — 클라이언트 접속 유지 */ });
    };
    /* whoami — 공용 jsonp 헬퍼 호출(스크립트 태그 = CORS 면제 패턴,
       상세는 헬퍼 주석). 404(정적 컨테이너)·타임아웃 → null → 폴백. */
    jsonp("whoami.php")
      .then((j) => {
        if (!j || j.ok === undefined) { tokenFallback(); return; }
        if (j.ok) {
          state.isAdmin = !!j.admin;
          /* 회원 세션 우선 승격 — 라우터 가드(state.user 있고 head=login →
             #/main)가 이어서 메인 화면으로 보낸다. */
          if (j.nick && j.nick !== state.user) {
            state.user = j.nick;
            localStorage.setItem("heytel_user", j.nick);
            render();
          }
          return;
        }
        /* 회원 세션 없음 — 저장된 사용자가 있으면 강등(쿠키만 날아간
           상태: 재로그인 필요, 2026-12-18 회원 전용화). 저장 사용자가
           없으면 클라이언트 접속 유지(기존 동작). */
        if (state.user) {
          state.user = ""; state.token = "";
          state.isAdmin = false;
          localStorage.removeItem("heytel_user");
          localStorage.removeItem("heytel_token");
          kickedNote = "";
          loginErr = "";
          go("#/login");
          render();
        }
      })
      .catch(tokenFallback);  /* 네트워크 오류 — 폴백 시도 */
  }

  function bindLogin() {
    const submit = () => {
      const id = document.getElementById("login-id").value.trim();
      const pwd = document.getElementById("login-pw").value;
      if (!id || !pwd) {
        loginErr = "아 이 디와 비밀번호를 모두 입력하세요;";
        render();
        return;
      }
      loginErr = ""; kickedNote = "";
      showModal(`<div class="box"><h2>접속 중입니다</h2></div>`);
      /* 검증 호출 — 같은 오리진(iwinv 주 접속처)은 POST(비밀번호 바디,
         서버 로그 미노출), Pages 미러만 JSONP GET(크로스 오리진 fetch가
         CORS 구조상 불가 — 쿼리 유지, 2026-12-18 사용자 보안 확정).
         auth.php가 없으면(정적 컨테이너 404) 양쪽 다 legacyLogin 폴백. */
      const authCall = PHP_BASE === ""
        ? fetch("auth.php", {
            method: "POST",
            credentials: "same-origin",
            headers: { "Content-Type": "application/x-www-form-urlencoded" },
            body: "id=" + encodeURIComponent(id) + "&pwd=" + encodeURIComponent(pwd),
          }).then((r) => (r.ok ? r.json() : null)).catch(() => null)
        : jsonp("auth.php", "&id=" + encodeURIComponent(id)
                          + "&pwd=" + encodeURIComponent(pwd));
      authCall
        .then((j) => {
          if (j && j.ok !== undefined) {
            if (j.ok) {
              /* 닉네임 승격 — 환영 인사·게시판 등록자 관례 */
              state.user = j.nick;
              state.isAdmin = !!j.admin;
              state.token = "";
              localStorage.setItem("heytel_user", j.nick);
              localStorage.removeItem("heytel_token");
              hideModal();
              go("#/main");
              return;
            }
            hideModal();
            loginErr = j.reason || "로그인하지 못했습니다;";
            render();
            return;
          }
          legacyLogin(id);   /* auth.php 404 — 컨테이너 토큰 폴백 */
        });
    };
    /* 토큰 폴백 — PHP 없는 정적 컨테이너(20004, 검증 환경)의 기존
       api/login 경로 유지. 거기서는 비밀번호 미검증(api.py에 비번
       저장소 없음 — 스펙 비목표). 모달은 submit이 이미 표시(재표시
       안 함). 등록자 표시는 컨테이너 특성상 ID(닉 없음). */
    const legacyLogin = (id) => {
      const api = fetch("api/login", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ id }),
      })
        .then((r) => (r.ok ? r.json() : null))
        .catch(() => null);
      const delay = new Promise((res) => setTimeout(res, 1500));
      Promise.all([api, delay]).then(([j]) => {
        state.user = id;
        state.token = (j && j.token) || "";
        localStorage.setItem("heytel_user", id);
        if (state.token) localStorage.setItem("heytel_token", state.token);
        else localStorage.removeItem("heytel_token");
        kickedNote = "";
        hideModal();
        go("#/main");
      });
    };
    document.getElementById("btn-connect").addEventListener("click", submit);
    ["login-id", "login-pw"].forEach((id) =>
      document.getElementById(id).addEventListener("keydown", (e) => {
        if (e.key === "Enter") submit();
      }));
    document.getElementById("login-id").focus();
  }

  /* ── 메인 ── */
  const MENU = [
    ["#/clubs", "동호회", "임시 테스트 동호회 3개", "GO CLUB"],
    ["#/serials", "창작연재 (시리얼)", "구운몽·홍길동전·금오신화 — 공개 도메인 고전", "GO SERIAL"],
    ["#/chat", "대화마당", "실시간 채팅 — 통신장애 주의", "GO CHAT"],
    ["#/te31", "이야기114 서당 Q/A", "호기심해결 Q/A — 알지롱 TE31", "GO TE31"],
    ["#/board", "자유게시판", "누구나 남기는 기록 — 누구나 한 편", "GO BOARD"],
    ["#/help", "HELP", "사용법 · GO 명령 목록", "GO HELP"],
  ];

  function viewMain() {
    return `<p class="ansi-w ansi-bold">&nbsp;&nbsp;${dispName(state.user)}님이 접속하셨습니다. 이야기114에 오신 것을 환영합니다!</p>
      <p class="dim">팬 리프로덕션</p>
      <ul class="menu">` +
      MENU.map(([href, name, desc, code], i) =>
        `<li><a data-href="${href}"><span class="num">${i + 1}</span><span>${esc(name)}</span>` +
        `<span class="dim">${esc(desc)}</span><span class="go">[${code}]</span></a></li>`).join("") +
      `</ul>` +
      (state.user
        ? `<p><a data-href="#/logout">◀ 접속 종료 — ${dispName(state.user)}님</a> <span class="dim">(GO LOGOUT)</span></p>`
        : "") +
      `
      <p class="dim">※ 대화마당에서 \"통신장애\"가 오면 아무 키나 누르세요 — 재접속합니다.</p>`;
  }

  /* ── 게시판 공통 ── */
  const PAGE_SIZE = 20; /* 매시 누적이므로 페이지 나눗셈 — 원작 BBS 풍 */

  /* 페이저 — 자유게시판. base는 해시 1단계(#/board) */
  function pagerNav(cur, pages, base) {
    const href = (p) => (p === 1 ? `#/${base}` : `#/${base}/pg/${p}`);
    return `<div class="pager">` +
      (cur > 1 ? `<a data-href="${href(1)}">|&lt;</a> <a data-href="${href(cur - 1)}">◀이전</a>`
               : `<span class="dim">|&lt; ◀이전</span>`) +
      `&nbsp; <span class="ansi-w ansi-bold">${cur} / ${pages}</span> &nbsp;` +
      (cur < pages ? `<a data-href="${href(cur + 1)}">다음▶</a> <a data-href="${href(pages)}">>|</a>`
                   : `<span class="dim">다음▶ >|</span>`) +
      `</div>`;
  }

  /* 목록 페이지 번호 산출 — 라우트 #/<base>(1쪽) · #/<base>/pg/N */
  function pageState(parts, base, total) {
    const pages = Math.max(1, Math.ceil(total / PAGE_SIZE));
    const cur = parts[1] === "pg" ? Math.min(Math.max(1, Number(parts[2]) || 1), pages) : 1;
    return { pages, cur };
  }

  /* 이전글/다음글 — 목록 순서(최신 우선) 기준.
   * 다음글 = 더 최신 글, 이전글 = 더 오래된 글 (원작 BBS 관례). */
  function prevNext(list, id, base) {
    const i = list.findIndex((x) => x.id === id);
    if (i < 0) return "";
    const line = (label, it) =>
      it ? `<span class="lbl">${label}</span> <a data-href="#/${base}/${it.id}">${esc(it.title)}</a>`
         : `<span class="lbl">${label}</span> <span class="dim">— (없음)</span>`;
    const newer = i > 0 ? list[i - 1] : null;
    const older = i < list.length - 1 ? list[i + 1] : null;
    /* 한 줄씩 — 다음글/이전글을 각 1줄로 분리 (2026-12-12 사용자 요청) */
    return `<div class="prevnext">` +
      `<p>${line("다음글", newer)}</p>` +
      `<p>${line("이전글", older)}</p>` +
      `</div>`;
  }

  /* ── 자유게시판 ── 방문자 공유 게시판
   * 읽기: 리모트 posts.json — 매시 크론(posts_cron.py)이 이슈를 모아 통합.
   *       크론 공백(최대 1시간)은 등록 즉시 반영(병합 조회+낙관 삽입)이 메운다.
   * 쓰기: 아래 폼 → 사이드카 API(POST /api/posts) → 이슈 JSON 1건 */
  function viewBoard(parts) {
    const item = parts[1] && parts[1] !== "pg"
      ? DATA.posts.find((p) => p.id === Number(parts[1])) : null;
    if (item) {
      /* 삭제·수정 — "관리자거나, 아니면 글쓴이면" (2026-12-18 사용자).
       * 삭제는 2단계 확인(인라인): 첫 클릭 = "정말 삭제할까요?"로 바뀌고
       * 두 번째 클릭에 실행. 서버가 한 번 더 검사한다. 수정은 폼 토글
       * (editOpen) — 편집 "전" 스냅샷이 히스토리로 남는다. */
      const canEdit = state.isAdmin || (!!state.user && item.writer === state.user);
      const editing = canEdit && editOpen === item.id;
      const hist = Array.isArray(item.hist) ? item.hist : [];
      const histTs = (t) => String(t || "").replace("T", " ").slice(0, 16);
      /* 하단 행 우측 — 수정·삭제 (2026-12-18 사용자: "가장 우측 하단에
       * 넣어줘 — 목록 버튼과 동선이 겹침"). 목록(좌)과 같은 행에서
       * 좌우 분리. 편집 폼이 열리면 버튼은 양보(등록·취소는 폼 내부).
       * 확인("정말 삭제할까요? [예]")도 같은 우측 자리. */
      const footActions = editing ? ""
        : (canEdit
            ? `<div class="wactions">
                <button type="button" id="editopen-btn" data-edit="${item.id}">수정</button>
                <button type="button" data-del="${item.id}">${delAsk === item.id ? "정말 삭제할까요? [예]" : "삭제"}</button>
              </div>`
            : (delAsk === item.id
                ? `<div class="wactions"><button type="button" data-del="${item.id}">정말 삭제할까요? [예]</button></div>`
                : ""));
      return title("자유게시판", item.date) + `
        <div class="post"><h3>${esc(item.title)}</h3>
        <div class="meta">등록자: ${esc(item.writer)} · 종류: ${esc(item.kind || "자유")} · ${item.date}</div>
        <div class="body"><p>${esc(item.body)}</p></div></div>
        ${hist.length
          ? `<p class="dim">── 수정 내역 ${hist.length}건 (과거 기록) ──</p>` +
            hist.slice().reverse().map((h) =>
              `<div class="post"><div class="meta">${esc(String(h.by || ""))} · ${esc(histTs(h.ts))} 수정 — 이전 기록</div>` +
              `<div class="body"><p>${esc(String(h.title || ""))}<br>${esc(String(h.body || ""))}</p></div></div>`).join("")
          : ""}
        ${prevNext(DATA.posts, item.id, "board")}
        ${editing
          ? `<form id="eform" class="wform" data-pid="${item.id}">
                  <label><span>종류</span><select id="ef-kind">${["자유", "질문", "후기", "정보", "공유"]
                    .map((k) => `<option value="${k}"${k === (item.kind || "자유") ? " selected" : ""}>${k}</option>`).join("")}</select></label>
                  <label><span>제목</span><input type="text" id="ef-title" maxlength="100" value="${esc(item.title)}"></label>
                  <label class="wbody"><span>내용</span><textarea id="ef-body" maxlength="2000" rows="4">${esc(item.body)}</textarea></label>
                  <div class="wactions"><button type="submit">등록</button>
                  <button type="button" id="editcancel-btn">취소</button></div>
                </form>
                <p id="ef-msg" class="dim"></p>`
          : ""}
        <div class="bbs-foot">${back("#/board", "게시판 목록")}${footActions}</div>`;
    }
    const total = DATA.posts.length;
    const { pages, cur } = pageState(parts, "board", total);
    const rows = DATA.posts.slice((cur - 1) * PAGE_SIZE, cur * PAGE_SIZE)
      .map((p) => [p.id, `#/board/${p.id}`, p.title, p.writer, p.date, p.kind || "자유"]);
    const logged = state.user && state.user !== "손님";
    return title("자유게시판", total ? `전체 ${total}건 — 누구나 한 편` : "아직 글이 없습니다 — 첫 글을 남겨 주세요") +
      (boardNote ? `<p class="${boardNote.err ? "ansi-m" : "dim"}">${esc(boardNote.text)}</p>` : "") +
      (total ? bbsTable(rows) + pagerNav(cur, pages, "board") : `<p class="dim">&nbsp;</p>`) +
      `<div class="panel"><div class="panel-title">글 올리기</div>` +
      (uiFormOpen.write
        ? `<form id="wform" class="wform">
        ${logged
          ? `<label><span>등록자</span><input type="text" id="wf-nick" maxlength="20" value="${esc(state.user)}" readonly title="로그인 ID — 수정할 수 없습니다"><span class="dim">로그인 ID 고정</span></label>`
          : `<label><span>닉네임</span><input type="text" id="wf-nick" maxlength="20" value="" placeholder="예: 이야기114사람"></label>`}
        <label><span>종류</span><select id="wf-kind">${["자유", "질문", "후기", "정보", "공유"]
          .map((k) => `<option value="${k}">${k}</option>`).join("")}</select></label>
        <label><span>제목</span><input type="text" id="wf-title" maxlength="100" placeholder="제목을 입력하세요"></label>
        <label class="wbody"><span>내용</span><textarea id="wf-body" maxlength="2000" rows="4" placeholder="자유롭게 남겨 주세요 (최대 2,000자)"></textarea></label>
        <div class="wactions"><button type="submit">등록</button></div>
      </form>
      <p id="wf-msg" class="dim"></p>`
        : `<div class="wactions"><button id="writeopen-btn" type="button">✎ 쓰기</button></div>`) +
      `</div>` + back("#/main", "홈");
  }

  /* 쓰기·수정 폼 제출 — 화면이 다시 렌더링되어도 살아남도록 문서 단위 위임 */
  document.addEventListener("submit", (e) => {
    if (e.target.id === "wform") { e.preventDefault(); submitPost(e.target); }
    else if (e.target.id === "eform") { e.preventDefault(); submitEdit(e.target); }
  });

  /* 수정 제출 — action=edit (2026-12-18). 인가는 서버가 재검사(관리자·
   * 글쓴이). 성공 시 재조회로 수렴 — 해시가 내용을 포함하므로 낡은 원장
   * (CDN) 창이면 DB 뷰가 즉시 들어온다 (수정 즉시 본인에게 표시). */
  function submitEdit(form) {
    const put = (m, err) => {
      const msg = document.getElementById("ef-msg");
      if (msg) { msg.textContent = m; msg.className = err ? "ansi-m" : "dim"; }
    };
    const id = Number(form.dataset.pid || 0);
    const kindEl = document.getElementById("ef-kind");
    const kind = kindEl ? kindEl.value : "자유";
    const title = document.getElementById("ef-title").value.trim();
    const body = document.getElementById("ef-body").value.trim();
    if (!title || !body) { put("제목과 내용을 모두 채워 주세요.", true); return; }
    put("수정 중…");
    fetch(PHP_BASE + "api/posts.php", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ action: "edit", id: id, title: title, body: body, kind: kind,
                             nick: state.user, token: state.token }),
    })
      .then((r) => r.json().catch(() => ({})))
      .then((j) => {
        if (j.ok) {
          editOpen = 0;
          noteBoard("수정 완료 — 히스토리에 이전 기록이 남았습니다.", false);
          if (window.__heytelReloadPosts) window.__heytelReloadPosts();
          else render();
        } else {
          put(j.reason || "수정하지 못했습니다.", true);
        }
      })
      .catch(() => put("수정 실패 — 네트워크를 확인하세요.", true));
  }

  function submitPost(form, retried) {
    /* 노드는 리렌더(원격 재조회)마다 새로 생기므로 참조 대신마다 재탐색 */
    const put = (m, err) => {
      const msg = document.getElementById("wf-msg");
      if (msg) { msg.textContent = m; msg.className = err ? "ansi-m" : "dim"; }
    };
    const nick = document.getElementById("wf-nick").value.trim();
    const kindEl = document.getElementById("wf-kind");
    const kind = kindEl ? kindEl.value : "자유";
    const title = document.getElementById("wf-title").value.trim();
    const body = document.getElementById("wf-body").value.trim();
    if (!nick || !title || !body) { put("등록자·제목·내용을 모두 채워 주세요.", true); return; }
    put("등록 중… — 잠시만 기다려 주세요");
    /* 쓰기 엔드포인트 — PHP_BASE 기준 api/posts.php로 통일 (호스팅은
     * 같은 오리진, 미러는 크로스오리진, 20004는 사이드카가 .php 별칭
     * 흡수 — 2026-12-18 체크섬 하이브리드 라운드). */
    fetch(PHP_BASE + "api/posts.php", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ nick, title, body, kind, token: state.token }),
    })
      .then((r) => r.json().catch(() => ({})).then((j) => ({ ok: r.ok, status: r.status, j })))
      .then(({ ok, status, j }) => {
        if (ok) {
          form.reset();
          if (kindEl) kindEl.value = "자유";
          /* 등록 성공 — 폼을 접고 목록만 보여준다 (2026-12-18 사용자:
           * "그냥 리스트가 보여야 하는데 입력폼이 그대로 나오고 리스트가
           * 같이 나오네"). 낙관 삽입의 리렌더가 폼을 닫은 목록을 그린다. */
          uiFormOpen.write = false;
          /* 낙관 삽입 — 재조회 루프·리로드와 무관하게 즉시 목록·캐시에 배치.
           * id = 서버가 준 클라이언트 id (이슈 번호 또는 pending 음수 id). */
          if (window.__heytelAddPost) {
            window.__heytelAddPost({
              id: (j.id != null ? j.id : j.number), title: title, writer: nick, kind: kind,
              date: String(j.ts || "").slice(0, 16).replace("T", " "),
              body: body,
            });
          }
          const done = () => noteBoard("등록 완료 — 목록에 바로 반영됩니다.", false);
          /* 재조회가 리렌더하면 메시지 노드가 새로 생기므로 렌더 완료 후 표시 */
          /* 이슈 일관성 지연(생성 직후 목록 조회가 비어 올 수 있음) 대응 —
           * 새 이슈가 보일 때까지 최대 4회 재조회(fresh), 그래도 없으면 안내만 */
          const attempt = (n) => {
            const r = window.__heytelReloadPosts ? window.__heytelReloadPosts() : Promise.resolve();
            Promise.resolve(r).then(() => {
              if (DATA.posts.some((p) => p.id === (j.id != null ? j.id : j.number)) || n >= 4) return done();
              setTimeout(() => attempt(n + 1), 1500 * n);
            }, () => (n >= 4 ? done() : setTimeout(() => attempt(n + 1), 1500 * n)));
          };
          attempt(1);
        } else if (status === 401) {
          /* 다른 기기가 같은 ID로 로그인 — 이 기기의 세션은 밀림.
           * ID는 암호가 없으므로(단순 id 접속) 저장된 ID로 무음 재로그인 후
           * 등록을 1회 재시도한다 — 로그인 화면행·폼 유실 왕복 제거
           * (2026-12-13 등록 마찰 수정). 게스트('손님')도 재시도 대상 —
           * 접속 식별자는 항상 유효하다. 재시도가 이미 소진됐거나
           * 재로그인 실패면 기존 행동(로그인 화면)으로 폴백. */
          const uid = state.user;
          if (uid && !retried) {
            put("접속이 밀려서 자동으로 이어 붙입니다…");
            fetch("api/login", {
              method: "POST",
              headers: { "Content-Type": "application/json" },
              body: JSON.stringify({ id: uid }),
            })
              .then((r) => (r.ok ? r.json() : null))
              .then((lj) => {
                if (!lj || !lj.token) throw new Error("relogin failed");
                state.token = lj.token;
                localStorage.setItem("heytel_token", lj.token);
                const f = document.getElementById("wform");
                if (f) submitPost(f, true);
                else put("등록을 이어 붙일 수 없었습니다 — 다시 시도해 주세요.", true);
              })
              .catch(() => {
                state.user = ""; state.token = "";
                localStorage.removeItem("heytel_user");
                localStorage.removeItem("heytel_token");
                put(j.error || "다른 곳에서 접속했습니다 — 다시 로그인해 주세요.", true);
                go("#/login");
              });
          } else {
            state.user = ""; state.token = "";
            localStorage.removeItem("heytel_user");
            localStorage.removeItem("heytel_token");
            put(j.error || "다른 곳에서 접속했습니다 — 다시 로그인해 주세요.", true);
            go("#/login");
          }
        } else if (status === 404 || status === 405 || status === 501) {
          /* 정적 서버(로컬 검증)에는 쓰기 API가 없음 */
          put("쓰기 API는 배포판(셸)에서만 동작합니다 — 로컬 검증 서버에는 없습니다.", true);
        } else {
          put(j.error || `등록 실패 (HTTP ${status})`, true);
        }
      })
      .catch(() => put("등록 실패 — 네트워크를 확인하세요.", true));
  }

  const bbsTable = (rows) =>
    `<table class="bbs"><thead><tr><th>번호</th><th>제목</th><th>등록자</th><th>날짜</th></tr></thead><tbody>` +
    rows.map(([n, href, t, w, d, k]) =>
      `<tr data-href="${href}"><td class="n">${n}</td><td>` +
      (k ? `<span class="kind">[${esc(k)}]</span>` : "") +
      `<span class="t" data-href="${href}">${esc(t)}</span></td>` +
      `<td class="w">${esc(w)}</td><td class="d">${d}</td></tr>`).join("") + `</tbody></table>`;

  /* ── 동호회 — 임시 테스트 (2026-12-13) ──
   * 기존 하이텔 8개 동호회의 이름·설립연도·회원 수·히스토리·GO 코드가
   * 삭제되고 테스트 3개로 교체됨. 복원은 data.js git 이력. */
  function viewClubs() {
    return title("동호회", `전체 ${DATA.clubs.length}개 — 임시 테스트`) +
      `<p class="dim">테스트용 임시 동호회 — 기존 하이텔 동호회(개오동 외 8개)의 ` +
      `이름·설립연도·회원 수는 삭제되었다.</p>` +
      DATA.clubs.map((c) => `<div class="club">
        <span class="name">${esc(c.name)}</span><br>
        ${link(`#/club/${c.id}`, "들어가기")} · 게시물 ${c.posts.length}건
      </div>`).join("") + back("#/main", "홈");
  }

  function viewClub(parts) {
    const club = DATA.clubs.find((c) => c.id === parts[1]);
    if (!club) return viewClubs();
    const post = parts[3] ? club.posts[Number(parts[3]) - 1] : null;
    if (post) {
      return title(club.name, "게시물") + `
        <div class="post"><h3>${esc(post.title)}</h3>
        <div class="meta">쓴이: ${esc(post.writer)} · ${post.date}</div>
        <div class="body"><p>${esc(post.body)}</p></div></div>
        ${back(`#/club/${club.id}`, "게시판")}`;
    }
    return title(club.name, "임시 테스트") + bbsTable(
      club.posts.map((p, i) => [i + 1, `#/club/${club.id}/p/${i + 1}`, p.title, p.writer, p.date])
    ) + back("#/clubs", "동호회 목록");
  }

  /* ── 창작연재 (시리얼) ── */
  function viewSerials() {
    return title("창작연재 (시리얼)", "GO SERIAL") +
      DATA.serials.map((s) => `<div class="club">
        <span class="name">${esc(s.title)}</span>
        <span class="gocode">${esc(s.author)}</span>
        <span class="members">${esc(s.status)}</span><br>
        <span class="dim">${esc(s.desc).replace(/\n/g, " ")}</span><br>
        ${link(`#/serial/${s.id}`, "연재 보기")} · ${s.chapters.length}화
      </div>`).join("") + back("#/main", "홈");
  }

  function viewSerial(parts) {
    const s = DATA.serials.find((x) => x.id === parts[1]);
    if (!s) return viewSerials();
    const ch = parts[3] ? s.chapters.find((c) => c.n === Number(parts[3])) : null;
    if (ch) {
      const i = s.chapters.findIndex((c) => c.n === ch.n);
      const nav = (label, c) =>
        c ? `<span class="lbl">${label}</span> <a data-href="#/serial/${s.id}/c/${c.n}">${esc(c.title)}</a>`
          : `<span class="lbl">${label}</span> <span class="dim">— (없음)</span>`;
      const next = i < s.chapters.length - 1 ? s.chapters[i + 1] : null;
      const prev = i > 0 ? s.chapters[i - 1] : null;
      return title(s.title, ch.title) + `
        <div class="post"><h3>${esc(ch.title)}</h3>
        <div class="meta">집필: ${esc(s.author)} · ${esc(s.status)}</div>
        <div class="body"><p>${esc(ch.excerpt)}</p></div></div>
        <div class="prevnext">
          <p>${nav("다음 화", next)}</p>
          <p>${nav("이전 화", prev)}</p>
        </div>
        ${back(`#/serial/${s.id}`, "챕터 목록")}`;
    }
    return title(s.title, s.author) + `<p>${esc(s.desc)}</p>` +
      `<table class="bbs"><tbody>` +
      s.chapters.map((c) =>
        `<tr><td><span class="t" data-href="#/serial/${s.id}/c/${c.n}">${esc(c.title)}</span></td></tr>`).join("") +
      `</tbody></table>` + back("#/serials", "시리얼 목록");
  }

  /* ── 서당 Q/A (TE31) ── */
  function viewTe31() {
    return title("이야기114 서당 Q/A", "호기심해결 Q/A · TE31 · 알지롱") +
      `<p class="dim">지식검색 서비스의 시초 — TE11에서 TE31로. 명맥은 알지롱(te31.com)으로.</p>` +
      DATA.te31.map((t) => `<div class="post">
        <h3 class="ansi-c">Q. ${esc(t.q)}</h3>
        <div class="body"><p>A. ${esc(t.a)}</p></div>
        <div class="meta">— ${esc(t.writer)} · ${t.date}</div></div>`).join("") + back("#/main", "홈");
  }

  /* ── HELP ── */
  function viewHelp() {
    return title("HELP", "사용법") + `
      <div class="panel"><div class="panel-title">GO 명령</div>
      <table class="bbs"><tbody>
        <tr><td class="w">go club</td><td>동호회 목록</td></tr>
        <tr><td class="w">go serial</td><td>창작연재 (시리얼)</td></tr>
        <tr><td class="w">go chat</td><td>대화마당 (채팅)</td></tr>
        <tr><td class="w">TE31</td><td>이야기114 서당 Q/A</td></tr>
        <tr><td class="w">위임 &lt;닉&gt;</td><td>대화마당 — 방장 위임 (방 안에서)</td></tr>
        <tr><td class="w">go board</td><td>자유게시판 (누구나 기록)</td></tr>
        <tr><td class="w">go logout</td><td>접속 종료 (로그아웃)</td></tr>
        <tr><td class="w">1~6</td><td>메인 메뉴 숫자 단축키</td></tr>
        <tr><td class="w">? / help</td><td>이 도움말</td></tr>
      </tbody></table></div>
      <div class="panel"><div class="panel-title">동호회 (임시 테스트)</div>
      <p>${DATA.clubs.map((c) => c.name).join(" · ")} — go club 로 목록으로</p></div>
      <div class="panel"><div class="panel-title">ABOUT — 명칭과 저작권</div>
      <p>이야기114(IYAGI114)은 KT알파(구 한국PC통신)의 PC통신 서비스를 재현한
      팬 리프로덕션이다.</p>
      <p class="dim">동호회명·GO 명령·TE31 등 명칭과 사실은 명목상 사용(nominative use)하며,
      게시물·채팅·시리얼 발췌는 전부 자체 작성이다.
      원작 문장을 인용할 때에만 인용 표시와 출처를 붙인다.
      화면 감성(파란 VT·ANSI 컬러)은 기능적·사실적 요소의 재현이다.</p>
      <p class="dim"><a href="${PHP_BASE}terms.php">이용약관</a> ·
      <a href="${PHP_BASE}privacy.php">개인정보처리방침</a></p></div>
      <div class="panel"><div class="panel-title">조작법</div>
      <p>메뉴·게시물은 클릭, 하단 GO 프롬프트에 명령을 입력하세요. 채팅은 Enter로 전송합니다.</p>
      <p class="dim">\"통신장애\"가 오면 아무 키나 — 재접속합니다.</p></div>
      ${back("#/main", "홈")}`;
  }

  /* ── 대화마당 (채팅) ── */
  /* 온라인(MQTT) 모드 판별 — 부팅 중·브로커 미도달·CDN 실패는 모두 오프라인(시뮬레이터) */
  const chatOnline = () => window.CHAT && CHAT.mode === "online";

  function viewChat() {
    if (chatOnline()) return viewChatOnline();
    return title("대화마당", "채팅") + `<ul class="menu">` +
      DATA.chatRooms.map((r, i) =>
        `<li><a data-href="#/chat/${r.id}"><span class="num">${i + 1}</span><span>${esc(r.name)}</span>` +
        `<span class="go dim">이용자 ${r.users}명</span></a></li>`).join("") +
      `</ul>` + back("#/main", "홈");
  }

  /* 방 정렬: 실제 방(created 내림차순) 위 + 시드(fake, 원장 순서 고정) 아래 */
  const sortedRooms = () => {
    const rs = CHAT.rooms.slice();
    const real = rs.filter((r) => !r.fake).sort((a, b) => String(b.created).localeCompare(String(a.created)));
    return real.concat(rs.filter((r) => r.fake));
  };

  /* 온라인(MQTT) 원장 목록 — 참가자 수(presence)·"임시" 표기 + 방 개설 폼 */
  function viewChatOnline() {
    const rooms = sortedRooms();
    return title("대화마당", "채팅") +
      (rooms.length
        ? `<ul class="menu">` + rooms.map((r, i) => {
            const k = (CHAT.presence[r.id] || []).length;
            return `<li><a data-href="#/chat/${r.id}"><span class="num">${i + 1}</span>` +
              /* 이름과 [임시]를 한 span으로 — 모바일 그리드에서 별도 span이
                 이름과 같은 셀(1/2)에 배정돼 겹치던 결함 (2026-12-13 사용자 신고) */
              `<span class="rname">${esc(r.name)}${r.fake ? ` <span class="kind">[임시]</span>` : ""}</span>` +
              `<span class="go dim">인원 ${k}/${r.max}</span></a></li>`;
          }).join("") + `</ul>`
        : `<p class="dim">연결 중입니다… 잠시만 기다려 주세요.</p>`) +
      `<div class="panel"><div class="panel-title">방 개설</div>` +
      (uiFormOpen.room
        ? `<form id="roomform" class="wform">
        <label><span>방 이름</span><input type="text" id="rf-name" maxlength="30" placeholder="예: 스탠다드 토크"></label>
        <label><span>최대 인원</span><input type="number" id="rf-max" min="2" max="100" value="10"></label>
        <div class="wactions"><button type="submit">개설</button>
        <span class="dim">개설한 방은 모두에게 보여요 — 대화가 저장되진 않아요</span></div>
        <p id="rf-msg" class="dim"></p>
      </form>`
        : `<div class="wactions"><button id="roomopen-btn" type="button">▒ 방 개설</button>
        <span class="dim">개설한 방은 모두에게 보여요 — 대화가 저장되진 않아요</span></div>`) +
      `</div>` + back("#/main", "홈");
  }

  /* 방 개설 제출 — 화면이 다시 렌더링되어도 살아남도록 문서 단위 위임 */
  document.addEventListener("submit", (e) => {
    if (e.target.id !== "roomform") return;
    e.preventDefault();
    const nameEl = document.getElementById("rf-name");
    const maxEl = document.getElementById("rf-max");
    const name = nameEl ? nameEl.value.trim() : "";
    if (!name) {
      const msg = document.getElementById("rf-msg");
      if (msg) { msg.textContent = "방 이름을 채워 주세요."; return; }
    }
    /* 원장 이벤트가 이미 재렌더를 부으므로 별도 render() 호출 불필요 */
    const res = CHAT.create(name, maxEl ? maxEl.value : 10);
    /* 개설 → 즉시 입장 — 방장은 개설하고 바로 자기 방 안에 있다(사용자 결정) */
    if (res && res.ok && res.id) {
      uiFormOpen.room = false;   /* 폼은 소비된다 — 목록 복귀 시 버튼으로 환원
                                  * (해시 헤드가 동일해 자동 닫힘 없음) */
      go("#/chat/" + res.id);
    }
  });

  /* 온라인 말하기 — 문서 단위 위임(리렌더에도 생존). 오프라인은 startChat의
   * 폼 핸들러가 전담하므로 chatOnline일 때만 가로챈다 */
  document.addEventListener("submit", (e) => {
    if (e.target.id !== "chatform" || !chatOnline()) return;
    e.preventDefault();
    window.__heytelDbg = window.__heytelDbg || { fills: 0, lastErr: "" };
    window.__heytelDbg.sends = (window.__heytelDbg.sends || 0) + 1;
    const input = document.getElementById("chatmsg");
    const text = input.value.trim();
    if (!text) return;
    input.value = "";
    if (text[0] === "/") chatCommand(text);   /* 슬래시 명령어 — 대화마당 관속 */
    else CHAT.send(text);
    input.focus();
  });

  /* 방 폐쇄 — 방장 버튼. 문서 단위 위임(리렌더에도 생존), 방 id는 해시에서 읽는다 */
  document.addEventListener("click", (e) => {
    if (e.target.id !== "roomclose") return;
    const parts = location.hash.replace(/^#\/?/, "").split("/").filter(Boolean);
    if (parts[0] === "chat" && parts[1]) CHAT.close(parts[1]);
  });

  /* 정원 변경 — 방장 ± 버튼(사용자 요구 2026-12-12). 문서 단위 위임
   * (리렌더에도 생존). 하한(현재 인원)·상한(100) 클램프는 CHAT.setMax가 담당 */
  document.addEventListener("click", (e) => {
    const d = e.target.id === "maxminus" ? -1 : e.target.id === "maxplus" ? 1 : 0;
    if (!d) return;
    const parts = location.hash.replace(/^#\/?/, "").split("/").filter(Boolean);
    if (parts[0] !== "chat" || !parts[1]) return;
    const room = CHAT.rooms.find((r) => r.id === parts[1]);
    if (room) CHAT.setMax(parts[1], room.max + d);
  });

  /* 폼 토글 — 방 개설·쓰기·수정 버튼. 문서 단위 위임(리렌더에도 생존) */
  document.addEventListener("click", (e) => {
    if (e.target.id === "roomopen-btn") { uiFormOpen.room = true; render(); }
    else if (e.target.id === "writeopen-btn") { uiFormOpen.write = true; render(); }
    else if (e.target.id === "editopen-btn") { editOpen = Number(e.target.dataset.edit || 0); render(); }
    else if (e.target.id === "editcancel-btn") { editOpen = 0; render(); }
  });

  /* 강퇴 — 참가자 행의 방장 전용 버튼. 문서 단위 위임(패널 재렌더에도 생존) */
  document.addEventListener("click", (e) => {
    const el = e.target.closest("[data-kick]");
    if (!el) return;
    const parts = location.hash.replace(/^#\/?/, "").split("/").filter(Boolean);
    if (parts[0] === "chat" && parts[1]) CHAT.kick(parts[1], el.dataset.kick);
  });

  /* 게시판 삭제 — 관리자·글쓴이 (2026-12-18). 2단계 확인: 첫 클릭은
   * delAsk 표시(리렌더), 두 번째 클릭에 실행. 문서 단위 위임(리렌더에도
   * 생존). 성공 = 목록·캐시 즉시 제거 + 원장 수렴 재조회 + 목록 복귀. */
  document.addEventListener("click", (e) => {
    const el = e.target.closest("[data-del]");
    if (!el) return;
    const id = Number(el.dataset.del);
    if (delAsk !== id) { delAsk = id; render(); return; }
    delAsk = 0;
    fetch(PHP_BASE + "api/posts.php", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ action: "delete", id: id, nick: state.user, token: state.token }),
    })
      .then((r) => r.json().catch(() => ({})))
      .then((j) => {
        if (j.ok) {
          if (window.__heytelRemovePost) window.__heytelRemovePost(id);
          go("#/board");
          noteBoard("삭제 완료.", false);
          /* 원장(이슈) 삭제 수렴 — 해시 불일치 창이면 DB 뷰로 자동 대체 */
          if (window.__heytelReloadPosts) window.__heytelReloadPosts();
        } else {
          noteBoard(j.reason || "삭제하지 못했습니다.", true);
          render();
        }
      })
      .catch(() => { noteBoard("삭제 실패 — 네트워크를 확인하세요.", true); render(); });
  });

  /* ── 슬래시 명령어 — PC통신 대화마당 관속(영문 명령어 + 인수) ──
   * '/'로 시작하는 입력만 명령어, 나머지는 전부 일반 대화.
   * 출처: IT문화원 강좌(하이텔 대화방 /q·/in·/to·/ex 관속 — 방 안에서
   * '/'를 붙여 영문 명령) + DVDPrime 하이텔 채팅방 추억(/q = 퇴장).
   * 공통: /q 퇴장 · /H 도움말(천리안 초대형대화나라 원문: "도움말은 /H").
   * 방장 전용: /kick /delegate /close /max */
  function chatCommand(text) {
    const parts = location.hash.replace(/^#\/?/, "").split("/").filter(Boolean);
    const roomId = parts[0] === "chat" && parts[1] ? parts[1] : CHAT.currentRoom;
    const room = CHAT.rooms.find((r) => r.id === roomId);
    if (!room) return;
    const sp = text.split(/\s+/);
    const cmd = sp[0].slice(1).toLowerCase();
    const arg = sp.slice(1).join(" ").trim();
    const isOwner = !!(room.owner && room.owner === CHAT.myKey);
    const sys = (m) => chatLine(`<span class="sys">★ ${esc(m)}</span>`);
    /* 닉네임 → 참가자 키 해석(참가자 패널과 동일 목록, 대소문자 허용) */
    const findKey = (nick) => {
      const list = CHAT.presence[roomId] || [];
      const t = nick.toLowerCase();
      const hit = list.find((p) => p.nick === nick) ||
        list.find((p) => String(p.nick).toLowerCase() === t);
      return hit ? hit.key : null;
    };
    /* 전역 해석(2026-12-13 귓속말) — 현재 방 우선, 없으면 다른 방에서 탐색.
     * 원격지(다른 방) 귓속말: 전역 presence 구독(room/+/presence/+)으로
     * 모든 방 참가자를 볼 수 있다. 동명 닉은 현재 방 우선 → 최초 발견.
     * 키가 아닌 참가자 엔트리({key, nick})를 반환한다 — 귓속말은 대상
     * 닉 표시(보낸 이 "○○님에게")에도 닉이 필요하므로 */
    const findEntryGlobal = (nick) => {
      const t = nick.toLowerCase();
      const lists = [CHAT.presence[roomId] || []];
      for (const rid of Object.keys(CHAT.presence)) {
        if (rid !== roomId) lists.push(CHAT.presence[rid] || []);
      }
      for (const list of lists) {
        const hit = list.find((p) => p.nick === nick) ||
          list.find((p) => String(p.nick).toLowerCase() === t);
        if (hit) return hit;
      }
      return null;
    };
    switch (cmd) {
      case "q": case "quit": case "exit":
        sys("안녕히 가세요 — 방을 나옵니다.");
        CHAT.leave(); __heytelGoChat();
        return;
      case "help": case "h": case "?": {
        const cmds = [
          ["/T 닉 내용", "귓속말 — 같은 방은 물론 다른 방 참가자에게도"],
          ["/q", "방 나가기"], ["/H", "이 HELP (도움말)"]];
        if (isOwner) cmds.unshift(
          ["/kick 닉", "강퇴 — 참가자 내보내기"],
          ["/delegate 닉", "위임 — 방장을 그 참가자에게"],
          ["/max N", "정원 변경 (2~100)"],
          ["/close", "방 폐쇄"]);
        sys("명령어 — 원작 대화마당 관속(/ 뒤 영문, 한글 금지)");
        cmds.forEach(([c, d]) => sys(`${c} — ${d}`));
        return;
      }
      case "kick":
        if (!isOwner) { sys("강퇴는 방장 명령어입니다."); return; }
        if (!arg) { sys("사용: /kick 닉네임 — 참가자 패널의 닉을 그대로"); return; }
        const kkey = findKey(arg);
        if (kkey === CHAT.myKey) { sys("자신은 강퇴할 수 없어요 — /delegate 로 위임하세요."); return; }
        if (!kkey) { sys(`'${arg}' 참가자가 없어요 — 참가자 패널에서 확인하세요.`); return; }
        CHAT.kick(roomId, kkey);
        sys(`${arg} 님을 내보냅니다.`);
        return;
      case "delegate": case "de":
        if (!isOwner) { sys("위임은 방장 명령어입니다."); return; }
        if (!arg) { sys("사용: /delegate 닉네임 — 방장을 그 참가자에게 넘깁니다"); return; }
        const dkey = findKey(arg);
        if (!dkey) { sys(`'${arg}' 참가자가 없어요 — 참가자 패널에서 확인하세요.`); return; }
        CHAT.delegate(roomId, dkey);
        sys(`${arg} 님에게 방장을 위임합니다.`);
        return;
      case "close":
        if (!isOwner) { sys("폐쇄는 방장 명령어입니다."); return; }
        CHAT.close(roomId);
        return;
      case "max": {
        if (!isOwner) { sys("정원 변경은 방장 명령어입니다."); return; }
        const r = CHAT.setMax(roomId, arg);
        if (!r || !r.ok) { sys("사용: /max N — 예: /max 30 (2~100)"); return; }
        sys(`정원을 ${r.max}명으로 변경합니다.`);
        return;
      }
      case "t": case "w": case "to": case "whisper": {
        /* 귓속말 — 원작 대화실 관속 복원(2026-12-13). 원작은 같은 방 한정
         * (방 밖은 쪽지 say/메모 mm)이나, 여기서는 전역 presence로 다른 방
         * 참가자에게도 도달한다(원격지 귓속말 — 전역 구독 기반). 라인은
         * 에코가 렌더한다: 보내는 이 "○○님에게 귓속말", 받은 이 "○○님의
         * 귓속말" — 자홍색(.wsp). 양자 외 참관자는 무시 */
        const tNick = sp[1] || "";
        const tBody = sp.slice(2).join(" ").trim();
        if (!tNick || !tBody) { sys("사용: /T 닉네임 내용 — 귓속말"); return; }
        const hit = findEntryGlobal(tNick);
        if (!hit) { sys(`※ ${tNick} 님을 찾을 수 없어요 — 지금 접속한 참가자만 귓속말됩니다.`); return; }
        if (hit.key === CHAT.myKey) { sys("자신에게 귓속말은 할 수 없어요 — 다른 참가자를 불러보세요."); return; }
        CHAT.whisper(hit.key, hit.nick, tBody);
        return;
      }
      default:
        sys(`알 수 없는 명령어 '${cmd}' — 도움말을 보시려면 /H를 입력하세요.`);
    }
  }

  function viewChatRoom(parts) {
    if (chatOnline()) return viewChatRoomOnline(parts);
    const room = DATA.chatRooms.find((r) => r.id === parts[1]);
    if (!room) return viewChat();
    return title("대화마당", room.name) + `
      <div id="chatlog" aria-live="polite"></div>
      <form id="chatform" class="chatform">
        <label for="chatmsg">말하기&gt;</label>
        <input id="chatmsg" type="text" autocomplete="off" maxlength="120">
        <button type="submit">전송</button>
      </form>` + back("#/chat", "방 목록");
  }

  /* 온라인 방 화면 — 메타는 원장에서 조회. 방장(개설자)에게만 폐쇄 버튼 */
  function viewChatRoomOnline(parts) {
    const room = CHAT.rooms.find((r) => r.id === parts[1]);
    if (!room) return viewChat();
    const k = (CHAT.presence[room.id] || []).length;
    const isOwner = room.owner && room.owner === CHAT.myKey;
    return title("대화마당", room.name) +
      `<p class="dim" id="roommeta">인원 ${k}/${room.max}` +
      (room.owner ? ` · 방장 ${esc(ownerNick(room.owner))}` : "") + `</p>` +
      (isOwner ? `<div class="wactions" id="wactions"><button id="maxminus" type="button" title="정원 줄이기 (하한: 현재 인원)">− 정원</button>` +
        `<button id="maxplus" type="button" title="정원 늘리기 (상한: 100)">+ 정원</button>` +
        `<button id="roomclose" type="button">폐쇄</button></div>` : "") +
      `<div class="panel"><div class="panel-title">참가자 <span id="pcount"></span></div>` +
      `<ul id="participants"></ul></div>` +
      /* 방장 명령어 가이드 — 방장에게만 노출 (2026-12-12 사용자 요청).
       * "말하기" 창 슬래시 명령어: 원작 대화마당 관속(영문 + 인수) */
      (isOwner ? `<div class="panel owner-guide"><div class="panel-title">▓░ 방장 명령어 ░▓</div>` +
        `<ul class="cmdlist">` +
        `<li><code>/kick 닉</code> <span class="dim">— 강퇴 (참가자 내보내기)</span></li>` +
        `<li><code>/delegate 닉</code> <span class="dim">— 위임 (방장을 그 참가자에게)</span></li>` +
        `<li><code>/max N</code> <span class="dim">— 정원 변경 (2~100)</span></li>` +
        `<li><code>/close</code> <span class="dim">— 방 폐쇄</span></li>` +
        `<li><code>/q</code> <span class="dim">— 방 나가기</span> · <code>/H</code> <span class="dim">— HELP (도움말)</span></li>` +
        `</ul><p class="dim">"말하기" 창에 /명령어 인수 — 원작 대화마당 관속 (한글 X, 영문)</p>` +
        `</div>` : "") +
      `
      <div id="chatlog" aria-live="polite"></div>
      <form id="chatform" class="chatform">
        <label for="chatmsg">말하기&gt;</label>
        <input id="chatmsg" type="text" autocomplete="off" maxlength="120">
        <button type="submit">전송</button>
      </form>` + back("#/chat", "방 목록");
  }

  /* rooms 이벤트 부분 갱신 엔트리 — chat-mqtt.js 훅이 방 화면에서 호출한다
   * (전체 재렌더·등장 효과 생략 — 입장 깜빡임·초기 메시지 유실 수정,
   * 사용자 2026-12-12). 참가자 패널 + 인원·방장 메타를 갱신한다.
   * 방장 상태 불일치(승계 — 폐쇄·±정원 버튼 노출 변화)는 전체 렌더로
   * 폴백한다: 버튼 영역은 부분 갱신이 참조하지 못하므로. 버튼 리스너는
   * 문서 단위 위임이라 재렌더와 무관하게 생존한다. */
  window.__heytelRoomParts = (roomId) => {
    const room = CHAT.rooms.find((r) => r.id === roomId);
    const isOwner = !!(room && room.owner && room.owner === CHAT.myKey);
    const domOwner = !!document.querySelector("#wactions button");
    if (isOwner !== domOwner) {
      if (window.__heytelRefreshWhy) window.__heytelRefreshWhy("owner-fallback");
      else if (window.__heytelRefresh) window.__heytelRefresh();
      return;
    }
    fillParticipants(roomId);
  };

  /* 참가자 패널 갱신 — 입장 시·presence 이벤트마다 호출 (전체 재렌더 아님 — 로그 보존) */
  function fillParticipants(roomId) {
    window.__heytelDbg = window.__heytelDbg || { fills: 0, lastErr: "" };
    window.__heytelDbg.fills++;
    try {
      const ul = document.getElementById("participants");
      if (!ul) return;
      const list = CHAT.presence[roomId] || [];
      const room = CHAT.rooms.find((r) => r.id === roomId);
      /* 강퇴 버튼 — 방장(owner 키)에게만, 자기 행 제외 */
      const canKick = !!(room && room.owner && room.owner === CHAT.myKey);
      const pc = document.getElementById("pcount");
      if (pc) pc.textContent = `(${list.length})`;
      ul.innerHTML = list.length
        ? list.map((p) => `<li><span class="nick ${nickColor(p.nick)}">${esc(p.nick)}</span>` +
            (canKick && p.key !== CHAT.myKey
              ? ` <button data-kick="${esc(p.key)}" type="button">강퇴</button>` : "") +
            `</li>`).join("")
        : `<li class="dim">아직 아무도 없어요 — 첫 참가를 기다리는 중</li>`;
      /* 방 화면 상단의 인원 표기도 동기 갱신 */
      const meta = document.getElementById("roommeta");
      if (meta && room) {
        meta.textContent = `인원 ${list.length}/${room.max}` + (room.owner ? ` · 방장 ${esc(ownerNick(room.owner))}` : "");
      }
    } catch (e) {
      window.__heytelDbg.lastErr = String(e && e.stack || e);
      throw e;   /* emit의 구독자 격리가 삼킨다 — 계측용으로 남긴다 */
    }
  }

  const NICK_COLORS = ["ansi-c", "ansi-g", "ansi-y", "ansi-m", "ansi-r", "ansi-w"];
  function nickColor(nick) {
    let h = 0;
    for (const ch of nick) h = (h * 31 + ch.codePointAt(0)) >>> 0;
    return NICK_COLORS[h % NICK_COLORS.length];
  }
  /* 라인 형식(2026-12-13 원작 복원): 구분자 " : " → " > " — 하이텔 대화실
   * 원작 형식 `닉네임 > 내용`(출처: pc.birkify.com "KT하이텔" 재현, say()).
   * 본인/타인 구분은 유지: 본인 닉 흰색(.me), 타인 닉 해시 색상(nickColor) */
  const fmtLine = (nick, text) =>
    `<span class="nick ${nickColor(nick)}">${esc(nick)}</span><span class="dim"> &gt;</span> ${esc(text)}`;

  function chatLine(html, cls) {
    const log = document.getElementById("chatlog");
    if (!log) return;
    const div = document.createElement("div");
    div.className = cls ? `line ${cls}` : "line";
    div.innerHTML = html;
    log.appendChild(div);
    log.scrollTop = log.scrollHeight;
  }

  function startChat(room) {
    const tick = () => {
      if (Math.random() < 0.06) return commsFailure(tick);
      const line = room.script[state.chatIdx % room.script.length];
      state.chatIdx++;
      chatLine(fmtLine(line[0], line[1]));
    };
    chatLine(`<span class="sys">★ ${dispName(state.user)}님이 입장하셨습니다. (이용자 ${room.users}명)</span>`);
    setTimeout(tick, 700);
    state.chatTimer = setInterval(tick, 4200);
    document.getElementById("chatform").addEventListener("submit", (e) => {
      e.preventDefault();
      const input = document.getElementById("chatmsg");
      const text = input.value.trim();
      if (!text) return;
      input.value = "";
      chatLine(fmtLine(state.user || "손님", text), "me");
      setTimeout(() => chatLine(fmtLine(pick(room.script)[0], pick(room.replies))), 1100 + Math.random() * 1200);
    });
    document.getElementById("chatmsg").focus();
  }

  function commsFailure(tick) {
    clearInterval(state.chatTimer);
    state.chatTimer = null;
    showModal(`<div class="box"><h2>▓▒░ 통신장애 ░▒▓</h2><p>접속이 끊어졌습니다.</p>
      <p class="dim">아무 키나 누르면 다시 접속합니다…</p></div>`, () => {
      hideModal();
      chatLine(`<span class="sys">─ 통신장애로 재접속했습니다 ─</span>`);
      state.chatTimer = setInterval(tick, 4200);
    });
  }

  /* ── 모달 ── */
  function showModal(html, onKey) {
    const m = modalEl();
    m.innerHTML = html;
    m.hidden = false;
    if (!onKey) return;
    let done = false;
    const fire = () => {
      if (done) return;
      done = true;
      document.removeEventListener("keydown", fire);
      m.removeEventListener("click", fire);
      onKey();
    };
    document.addEventListener("keydown", fire);
    m.addEventListener("click", fire);
  }
  const hideModal = () => { modalEl().hidden = true; modalEl().innerHTML = ""; };

  /* ── GO 명령 ── */
  const NUM_CMD = { 1: "#/clubs", 2: "#/serials", 3: "#/chat", 4: "#/te31", 5: "#/board", 6: "#/help" };

  function cmdTarget(w) {
    if (/^[1-6]$/.test(w)) return NUM_CMD[w];
    if (w === "?" || w === "help" || w === "도움말") return "#/help";
    if (w === "main" || w === "home" || w === "홈") return "#/main";
    if (w === "club" || w === "clubs" || w === "동호회") return "#/clubs";
    if (w === "serial" || w === "serials" || w === "시리얼" || w === "창작연재") return "#/serials";
    if (w === "chat" || w === "대화마당") return "#/chat";
    if (w === "te31" || w === "서당" || w === "알지롱") return "#/te31";
    if (w === "board" || w === "게시판" || w === "자유게시판" || w === "bbs") return "#/board";
    if (w === "logout" || w === "로그아웃" || w === "접속종료") return "#/logout";
    const club = DATA.clubs.find((c) => c.id.toLowerCase() === w);
    return club ? `#/club/${club.id}` : null;
  }

  let flashTimer = null;
  function flash(msg) {
    const el = cmdMsgEl();
    el.textContent = msg;
    el.className = msg ? "ansi-m" : "dim";
    clearTimeout(flashTimer);
    if (msg) flashTimer = setTimeout(() => { el.textContent = ""; }, 3000);
  }

  function runCmd() {
    const input = cmdEl();
    const raw = input.value;
    input.value = "";
    const trimmed = raw.trim();
    /* 위임 명령 — 방장 위임(Task 4). 닉은 원본 대소문자 보존(소문자
     * 변환 단어 루프 앞 전용 분기 — presence 닉 역조회가 원본과 일치) */
    const dm = trimmed.match(/^위임\s+(\S+)$/);
    if (dm) { delegateCmd(dm[1]); return; }
    const words = trimmed.toLowerCase().split(/\s+/).filter(Boolean);
    if (!words.length) return;
    const targets = words[0] === "go" ? words.slice(1) : words;
    for (const w of targets) {
      const t = cmdTarget(w);
      if (t) { flash(""); go(t); return; }
    }
    flash(`명령을 찾을 수 없습니다: ${trimmed} — help 로 도움말`);
  }

  /* 위임 실행 — 방장 판정·대상 닉→키 역조회는 이 측이 담당한다(사용자
   * 결정 2026-12-12: 위임 대상 = 자기 방 참가자). 실패는 flash 안내 */
  function delegateCmd(nick) {
    const parts = location.hash.replace(/^#\/?/, "").split("/").filter(Boolean);
    if (parts[0] !== "chat" || !parts[1] || !chatOnline()) {
      flash("위임은 대화마당 방 안에서 써 주세요"); return;
    }
    const room = CHAT.rooms.find((r) => r.id === parts[1]);
    if (!room) { flash("방을 찾을 수 없어요"); return; }
    if (!room.owner || room.owner !== CHAT.myKey) {
      flash("방장만 위임할 수 있어요"); return;
    }
    const target = (CHAT.presence[parts[1]] || []).find((p) => p.nick === nick);
    if (!target) { flash(`참가자를 찾을 수 없어요: ${nick}`); return; }
    CHAT.delegate(parts[1], target.key);
    flash(`위임 완료: ${target.nick}`);
  }

  /* ── 라우터 ── */
  const VIEWS = {
    login: () => viewLogin(),
    main: () => viewMain(),
    clubs: () => viewClubs(),
    club: viewClub,
    serials: () => viewSerials(),
    serial: viewSerial,
    chat: () => viewChat(),
    te31: () => viewTe31(),
    board: viewBoard,
    help: () => viewHelp(),
  };

  function render() {
    window.__heytelDbg = window.__heytelDbg || { fills: 0, lastErr: "" };
    window.__heytelDbg.renders = (window.__heytelDbg.renders || 0) + 1;
    /* 진단(2026-12-12): 리프레시 발생 추적 — 렌더마다 해시·유발 출처를 링에
     * 기록한다("로그인하면 몇 번씩 리프레시?" 규명용). 출처는
     * __heytelRefreshWhy 호출자가 설정하고, 미지정(해시 이동 등)은
     * "hash"로 기록된다. */
    const dbg = window.__heytelDbg;
    const rl = dbg.renderLog || (dbg.renderLog = []);
    rl.push({ ts: Date.now(),
      head: location.hash || "#/login",
      why: dbg.pendingReason || "hash" });
    if (rl.length > 40) rl.shift();
    dbg.pendingReason = "";
    clearInterval(state.chatTimer);
    state.chatTimer = null;
    const parts = location.hash.replace(/^#\/?/, "").split("/").filter(Boolean);
    const head = parts[0] || "login";
    /* 이동 판별 — 커튼·스크롤은 이동 시에만 재생(위 lastVKey 참조) */
    const vkey = parts.join("/");
    const moved = vkey !== lastVKey;
    /* 폼 토글 리셋 — 화면(head) 이탈 시. 같은 화면 재렌더에는 생존 */
    if (head !== lastHead) { uiFormOpen.room = false; uiFormOpen.write = false; delAsk = 0; editOpen = 0; }
    lastHead = head;
    /* 온라인 채팅 퇴장 — 방 화면(#/chat/<id>)을 벗어나면 퇴장(2026-12-12
     * 사용자 결정: "나오면 퇴장·무인 소멸"). 목록 복귀(#/chat)도 퇴장이
     *다 — 무인 소멸 유예(동급자 미관측 1.2초) 내 재입장하면 소멸이
     * 취소된다. 방 전환 정리는 chat-mqtt.js enter()가 담당한다. */
    const inRoomView = head === "chat" && !!parts[1];
    if (window.CHAT && CHAT.currentRoom && !inRoomView) CHAT.leave();
    /* 접속 종료 — 저장된 접속 정보를 비우고(세션 API가 있으면 토큰도 무효화)
     * 로그인 화면으로. 해시 전환은 라우터가 처리한다. */
    if (head === "logout") {
      const uid = state.user, tok = state.token;
      state.user = ""; state.token = ""; state.isAdmin = false;
      localStorage.removeItem("heytel_user");
      localStorage.removeItem("heytel_token");
      kickedNote = "";
      if (uid && tok) {
        fetch("api/logout", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ id: uid, token: tok }),
        }).catch(() => { /* 세션 API 없는 서버 — 클라이언트 접속만 해제 */ });
      }
      /* PHP 회원 세션도 함께 판다 (2026-12-18 사용자 보고: "로그아웃하고
         다른 스텝으로 접근하면 로그인한 것으로 나옴") — 안 지우면 다음
         부팅의 whoami 승격이 세션을 되살린다. 호스팅에는 존재, 정적
         서버(컨테이너·미러)에는 404 → 무해.
         mode:"no-cors" — Pages→iyagi114.com cross-origin에서 ACAO
         충돌(서버 전역 *)과 무관하게 발송·쿠키만 오가면 되므로(응답
         본문의 미사용) 검사를 건너뛴다. */
      fetch(PHP_BASE + "logout.php", { cache: "no-store", credentials: "include", mode: "no-cors" })
        .catch(() => { /* 정적 서버 */ });
      go("#/login");
      return;
    }
    if (!state.user && head !== "login") { go("#/login"); return; }
    if (state.user && head === "login") { go("#/main"); return; }
    /* 리렌더(원격 콘텐츠 도착 등)가 입력 중이던 값 지우지 않도록
     * 포커스된 입력값을 보존 — 로그인/채팅/GO 프롬프트_race 방지 */
    const act = document.activeElement;
    const keep = act && act.id ? { id: act.id, v: act.value } : null;
    /* 쓰기 폼은 포커스가 버튼으로 옮겨간 뒤에도(등록 클릭) 값이 살아야 한다 —
     * 원격 재조회 리렌더가 작성 중이던 제목·내용을 지우던 레이스 방지 */
    const keepForm = document.getElementById("wform")
      ? ["wf-nick", "wf-kind", "wf-title", "wf-body"]
          .map((id) => {
            const el = document.getElementById(id);
            return el ? { id, v: el.value } : null;
          })
          .filter(Boolean)
      : null;
    /* 방 개설 폼도 동일 — 원장 이벤트 재렌더가 작성 중이던 방 이름을 지우지 않게 */
    const keepRoomForm = document.getElementById("roomform")
      ? ["rf-name", "rf-max"]
          .map((id) => {
            const el = document.getElementById(id);
            return el ? { id, v: el.value } : null;
          })
          .filter(Boolean)
      : null;
    /* 로그인 폼도 동일 — 모드 정착(connecting→online) 리렌더가 작성 중이던
     * ID·비밀번호를 지우던 레이스 방지(검증 시나리오 1에서 실측: 클릭 전
     * 리렌더로 ID가 비어 '손님'으로 접속되던 문제, 2026-12-12) */
    const keepLoginForm = document.getElementById("login-id")
      ? ["login-id", "login-pw"]
          .map((id) => {
            const el = document.getElementById(id);
            return el ? { id, v: el.value } : null;
          })
          .filter(Boolean)
      : null;
    if (head === "chat" && parts[1]) {
      if (chatOnline()) {
        /* 채팅 로그 보존 (2026-12-12) — 방장 승계 폴백(__heytelRoomParts의
         * 전체 렌더) 등 리렌더가 #chatlog를 새로 만들어 퇴장 시스템 라인과
         * 대화 기록이 증발하던 문제(실측: "살아_F님이 퇴장" 이벤트는 도착
         *했으나 로그가 비어 라인 소실). 리렌더 전 로그를 캡처해 주입 후
         * 복원한다 — 입장 라인은 신규 입장(로그가 비었을 때)에만 추가해
         * 리렌더 중복을 막는다. */
        const oldLog = document.getElementById("chatlog");
        const oldHtml = oldLog ? oldLog.innerHTML : "";
        const res = CHAT.enter(parts[1]);
        if (res.ok) {
          /* 양보 모달 잔존 방지 — 회수(재입장)로 방 화면에 오면 양보
           * 모달만 닫는다(확인 전이어도). 다른 모달(강퇴·폐쇄)은 보존 —
           * 리렌더가 짓눌러 확인 기회를 빼앗지 않게 */
          if (!modalEl().hidden && modalEl().querySelector(".yield-note")) hideModal();
          view().innerHTML = viewChatRoom(parts);
          const nl0 = document.getElementById("chatlog");
          if (nl0 && oldHtml) nl0.innerHTML = oldHtml;
          const room = CHAT.rooms.find((r) => r.id === parts[1]);
          /* 입장 라인 인원 — 본인 포함(2026-12-13): 렌더 시점에는 자기
           * 하트비트/리플레이가 아직 없어 카운트가 0으로 보이던 결함
           * ("아무도 없는 방에 입장 (인원 0/30)" 모순). 타인 카운트 + 1. */
          const k = (CHAT.presence[parts[1]] || []).filter((p) => p.key !== CHAT.myKey).length + 1;
          /* 입장 시스템 라인 — 온라인 순수성: 이 라인만 있고 봇은 없다(Task 4)
           * 중복 가드(2026-12-13): 모드 정착·원장 이벤트의 전체 재렌더에서
           * 로그 캡처 레일레이션으로 같은 방의 입장 라인이 되살아나던 결함
           * (실측: "○○님이 입장하셨습니다" ×2). chatlog에 이미 입장 이력이
           * 있으면 재추가하지 않는다 — 로그가 유실돼 비어 있는 경우에만
           * (재입장) 새로 추가한다. */
          if (!oldHtml && !(nl0 && /입장하셨습니다/.test(nl0.innerHTML))) {
            chatLine(`<span class="sys">★ ${dispName(state.user || CHAT.myNick)}님이 입장하셨습니다. (인원 ${k}/${room ? room.max : "?"})</span>`);
          }
          fillParticipants(parts[1]);
          /* 말하기 전송은 문서 단위 위임(roomform/chatform 데리게이트 참조)이 담당 */
          const cm = document.getElementById("chatmsg");
          if (cm) cm.focus();
        } else if (res.reason === "full") {
          /* 정원 초과 — 모달 안내 후 방 목록으로 */
          view().innerHTML = viewChat();
          showModal(`<div class="box"><h2>▓▒░ 방이 가득 ░▒▓</h2><p>정원이 가득 찼습니다 — 다른 방을 이용해 주세요.</p></div>`,
            () => { hideModal(); go("#/chat"); });
          go("#/chat");
        } else {
          /* noroom 등 — 원장에 없는 방이면 목록 렌더로 폴백 */
          view().innerHTML = viewChatRoom(parts);
          const nl1 = document.getElementById("chatlog");
          if (nl1 && oldHtml) nl1.innerHTML = oldHtml;
        }
      } else {
        /* connecting/오프라인/CHAT 부재 — 기존 시뮬레이터 그대로(하드폴백 순간 없음) */
        view().innerHTML = viewChatRoom(parts);
        const seed = DATA.chatRooms.find((r) => r.id === parts[1]);
        if (seed) startChat(seed);
      }
    } else {
      view().innerHTML = (VIEWS[head] || viewHelp)(parts);
    }
    if (keep) {
      const el = document.getElementById(keep.id);
      if (el && "value" in el) el.value = keep.v;
    }
    if (keepForm) {
      keepForm.forEach(({ id, v }) => {
        const el = document.getElementById(id);
        if (el) el.value = v;
      });
    }
    if (keepRoomForm) {
      keepRoomForm.forEach(({ id, v }) => {
        const el = document.getElementById(id);
        if (el) el.value = v;
      });
    }
    if (keepLoginForm) {
      keepLoginForm.forEach(({ id, v }) => {
        const el = document.getElementById(id);
        if (el) el.value = v;
      });
    }
    if (head === "login") bindLogin();
    /* 커튼(등장 효과)·스크롤 상단 — 이동 시에만(위 주석 참조). 데이터
     * 리렌더는 제자리 DOM 교체라 스크롤 위치도 보존한다. */
    if (moved) {
      window.scrollTo(0, 0);
      printStart();
    }
    lastVKey = vkey;
  }

  /* ── 화면 등장 효과 — 배경색 커튼이 내려가며 위→아래 공개 ──
   * CSS(#view.tw-wipe::after)가 애니메이션을 갖고, JS는 클래스 토글로
   * 리렌더마다 재시작만 담당한다. 아무 키나 누르면 즉시 전체 표시.
   * (과거 유닛별 페이드 방식 대체 — 화면 폭과 무관한 일정 체감) */
  function printStop() {
    view().classList.remove("tw-wipe");
  }

  /* 커튼 시간 — 내용 높이에 비례 (사용자 보고 2026-12-18: "블라인드
   * 속도가 페이지 길이에 따라 다른 것 같다 — 로그인은 느리고 게시판은
   * 빠르게 지나간다"). 기존 2400ms 고정이면 step당 노출 픽셀이 높이에
   * 비례해 체감 속도가 갈렸다 → 높이 × 2.4ms/px로 픽셀당 속도를 일정
   * 않게 하고 600~2400ms 클램프: ~1000px 이상(게시판 등)은 기존
   * 2400ms 유지, 유입창구(로그인 258px≈620ms·찾기 190px→600ms 하한·
   * 가입 431px≈1030ms)은 빨라진다. vt.css가 --tw-wipe-ms를 이미 참조. */
  function wipeDuration(el) {
    return Math.max(600, Math.min(2400, Math.round(el.scrollHeight * 2.4)));
  }

  function printStart() {
    printStop();
    void view().offsetWidth; /* 리플로우 — 같은 클래스여도 애니메이션 재시작 */
    view().style.setProperty("--tw-wipe-ms", wipeDuration(view()) + "ms");
    view().classList.add("tw-wipe");
    /* 진단(2026-12-12): 커튼(등장 효과) 재시작 카운트 — 사용자가 체감하는
     * "리프레시" 횟수. 렌더와 별도 카운트(커튼 스킵 정책 검증용). */
    window.__heytelDbg = window.__heytelDbg || { fills: 0, lastErr: "" };
    window.__heytelDbg.curtains = (window.__heytelDbg.curtains || 0) + 1;
  }

  document.addEventListener("keydown", printStop);

  /* 블라인드 진행 중 클릭 = 즉시 공개 + 재히트 (2026-12-18 사용자:
   * "라인단위로 맨 아래까지 내려와야만 클릭이 적용된다 — 그동안
   * 프리징?"). 실측 규명: clip-path 애니메이션 중 히트 영역이
   * 애니메이션 시작값(완전 클립)에 머문다 — 그려짐은 진행(55%
   * 스크린샷에 행 노출)하는데 elementFromPoint가 서브트리 전부에
   * 대해 부모 #screen을 반환, 최상단 점도 unhittable. 종료 후 회복.
   * 키다운 스킵은 기존 — 클릭도 같은 스킵을 주되, 스킵 후 같은
   * 좌표의 실대상으로 재전파해 첫 클릭이 곧 동작한다(링크=이동,
   * 버튼=핸들러). 캡처 단계라 아래 위임 핸들러보다 먼저 실행된다. */
  document.addEventListener("click", (e) => {
    if (!view().classList.contains("tw-wipe")) return;
    printStop();
    const hit = document.elementFromPoint(e.clientX, e.clientY);
    if (hit && hit !== e.target) hit.click();
  }, true);

  document.addEventListener("click", (e) => {
    const el = e.target.closest("[data-href]");
    if (el) { e.preventDefault(); go(el.dataset.href); }
  });
  cmdEl().addEventListener("keydown", (e) => { if (e.key === "Enter") runCmd(); });

  /* ── 상태바 시계 ── */
  function clock() {
    const d = new Date();
    const p = (x) => String(x).padStart(2, "0");
    document.getElementById("sb-clock").textContent =
      `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`;
  }
  setInterval(clock, 10000);

  window.addEventListener("hashchange", render);
  /* 리모트 콘텐츠(content-remote.js) 병합 후 재렌더용 훅 */
  window.__heytelRefresh = render;
  /* 출처 태그 리프레시 — 진단 링(renderLog)의 why 필드용(2026-12-12) */
  window.__heytelRefreshWhy = (why) => {
    window.__heytelDbg = window.__heytelDbg || { fills: 0, lastErr: "" };
    window.__heytelDbg.pendingReason = why;
    render();
  };
  /* 디버그 — 검증 스크립트 진단용 (검증 후 제거 가능) */
  window.__heytelDbgState = () => ({ user: state.user, chatTimer: !!state.chatTimer });
  /* 온라인 참가자 패널 — CHAT 로드 완료 HANDSHAKE 후 presence 이벤트마다 갱신
   * (전체 재렌더 아님 — 로그 보존). chat-mqtt.js가 로드 완료 시 호출한다 —
   * app.js 다음에 오는 CDN 스크립트(mqtt)와의 로드 순서 의존을 제거한다.
   * (setTimeout(0)은 CDN 다운로드 완료 전에 발화할 수 있어 불충분 — 2026-12-12 실측) */
  window.__heytelChatReady = (C) => {
    C.on("presence", (ev) => {
      const p = location.hash.replace(/^#\/?/, "").split("/").filter(Boolean);
      if (p[0] === "chat" && p[1] && chatOnline()) {
        fillParticipants(p[1]);
        /* 퇴장 시스템 라인 — 누가 나갔는지(left) 실려 온 경우에만.
         * 본인 퇴장은 해시가 이미 바뀌어 이 가드에 걸리지 않는다.
         * 유령 억제(2026-12-12): 살아 있는 하트비트로 관측된 참가자
         * (live=true)의 퇴장만 표시한다 — retained 리플레이로 재수신된
         * 죽은 세션 스냅샷(검증봇 잔재 "테스터"·"소유자A"류)의 수확은
         * 조용히 침묵. 이전: 존재하지 않는 참가자가 "퇴장하셨습니다"로
         * 되살아나는 소음 + 멀티노드 국소화 재발현으로 반복 출력. */
        if (ev && ev.left && ev.left.live) {
          const room = CHAT.rooms.find((r) => r.id === p[1]);
          const k = (CHAT.presence[p[1]] || []).length;
          /* 인원 0 억제(2026-12-13): 방이 완전히 비는 순간의 퇴장 라인은
           * "아무도 없는 방에 퇴장이?" 소음 — 남은 참가자가 없어 볼
           * 사람이 없다 (사용자 신고: "접속자가 0이라는데 퇴장을 해"). */
          if (k > 0) {
            chatLine(`<span class="sys">★ ${esc(ev.left.nick)}님이 퇴장하셨습니다. (인원 ${k}/${room ? room.max : "?"})</span>`);
          }
        }
      }
    });
    /* 메시지 — 방 화면 로그에 Append. 자기 메시지는 .me(에코). chatLine이
     * #chatlog 부재(타 화면)를 자체 가드한다 */
    C.on("msg", (m) => {
      window.__heytelDbg = window.__heytelDbg || { fills: 0, lastErr: "" };
      window.__heytelDbg.msgs = (window.__heytelDbg.msgs || 0) + 1;
      if (!chatOnline()) return;
      /* 귓속말 — 양자만 렌더(자홍색 .wsp, 원작 형식): 보내는 이 "에게",
       * 받은 이 "의". 참관자는 무시(2026-12-13 복원) */
      if (m.whisper) {
        if (m.mine) {
          chatLine(`<span class="wsp">${esc(m.toNick || "?")}님에게 귓속말 &gt; ${esc(m.text)}</span>`);
        } else if (m.to === CHAT.myKey) {
          chatLine(`<span class="wsp">${esc(m.nick)}님의 귓속말 &gt; ${esc(m.text)}</span>`);
        }
        return;
      }
      chatLine(fmtLine(m.nick, m.text), m.mine ? "me" : "");
    });
    /* 세션 양보 — 다른 탭이 같은 브라우저를 가져갔을 때 (단일 세션 승계,
     * 사용자 결정 2026-12-12 · 개정: 양보 탭은 자동 퇴장). 이 탭은 방을
     * 나와 목록으로 복귀한다 — 퇴장은 렌더 경계(inRoomView→CHAT.leave)가
     * 담당하고, presence는 클레이머 탭이 그 방을 지키는 한 유지된다
     * (exitPresence의 peerInRoom — 인원 1, 한 브라우저 = 한 사람).
     * 방을 다시 누르면 회수(재클레임 — 구 활성 탭이 자동 퇴장한다).
     * 안내는 모달(강퇴·폐쇄·가득 참 패턴 재사용) — 방 로그는 이탈 시
     * 사라지므로 채팅 라인이 아니라 화면 단위 안내여야 한다. */
    C.on("yielded", () => {
      if (!chatOnline()) return;
      __heytelGoChat();
      showModal(`<div class="box yield-note"><h2>▓▒░ 세션 양보 ░▒▓</h2>` +
        `<p>★ 다른 탭에서 이어서 접속했습니다 — 이 탭은 방을 나와 목록으로 왔습니다. 방을 다시 누르면 회수합니다.</p></div>`,
        () => hideModal());
    });
    /* 강퇴/폐쇄 — 방 화면 이탈이므로 모달로 안내한다(통신장애 모달 패턴 재사용).
     * 확인 클릭 시 퇴장 처리 후 방 목록으로 */
    C.on("kicked", (k) => {
      window.__heytelDbg = window.__heytelDbg || { fills: 0, lastErr: "" };
      window.__heytelDbg.kicked = (window.__heytelDbg.kicked || 0) + 1;
      showModal(`<div class="box"><h2>▓▒░ 내보내짐 ░▒▓</h2><p>${esc(k.by || "방장")} 방장에게 내보내졌습니다.</p></div>`,
        () => { hideModal(); CHAT.leave(); __heytelGoChat(); });
    });
    C.on("closed", () => {
      showModal(`<div class="box"><h2>▓▒░ 폐쇄 ░▒▓</h2><p>방이 폐쇄되었습니다 — 목록으로 돌아갑니다.</p></div>`,
        () => { hideModal(); CHAT.leave(); __heytelGoChat(); });
    });
  };
  clock();
  render();
  sessionCheck();

  /* 서비스워커 등록 — network-first 캐시(루트 sw.js). 상대 경로라
   * 컨테이너(스코프 /)·미러(스코프 /heytel/) 양쪽에서 동작한다.
   * 실패는 흡수 — 미지원 브라우저에서도 앱은 완전히 동작해야 한다. */
  if ("serviceWorker" in navigator) {
    navigator.serviceWorker.register("sw.js").catch(() => {});
  }
})();
