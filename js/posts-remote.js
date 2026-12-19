/* 이야기114 리모트 자유게시판 — 체크섬 하이브리드 (2026-12-18 재구성).
 *
 * 사용자 지시: "전체 체크섬 값이 github의 것과 다를경우 db에서 불러오고,
 * github에 업로드가 되면 그것으로 대체 — 사이트 내 패킷 최소".
 *
 * 읽기: 기본은 raw.githubusercontent의 posts.json (CDN — 경유 0원).
 *      초소형 state 프로브(해시+ETag, 304=바디 0)로 원장 해시와 DB 해시를
 *      비교: 같음 = raw 유지(패킷 최소), 다름 = DB 목록으로 대체 로드
 *      (쓰기 직후~크론 동기화 창). 크론 동기화 후 해시 일치 → 자동 복귀.
 * 쓰기: POST api/posts.php — DB INSERT 후 이슈 생성(git 업로드).
 *      낙관 삽입으로 글쓴이에게 즉시 표시, 리로드 시 DB/원장 뷰가 수렴.
 * 오프라인: localStorage 캐시.
 *
 * posts 항목 형식: { id, title, writer, date, body }
 */
"use strict";
(function () {
  const API = (typeof PHP_BASE !== "undefined" ? PHP_BASE : "") + "api/posts.php";
  const RAW_URL = "https://raw.githubusercontent.com/iyagi114com-jpg/iyagi114-content/main/posts.json";
  const CACHE_KEY = "heytel-posts-cache";
  const DB_STATE_KEY = "heytel-posts-dbstate"; /* 마지막 DB 체크섬 — ETag 재검증용 */

  let lastRawHash = null; /* 이번 로드에서 원장(raw)이 선언한 체크섬 */

  if (!DATA.posts) DATA.posts = [];

  function toPost(p) {
    return {
      id: p.id,
      title: p.title,
      writer: p.writer || "방문자",
      kind: (p.kind || "자유").slice(0, 6),
      date: p.date,
      body: p.body,
      hist: Array.isArray(p.hist) ? p.hist : [],  /* 수정 히스토리 (2026-12-18) */
      local: !!p.local,  /* 세션 낙관 삽입 표시 — 원장 동기화 시 유지 대상 (2026-12-18) */
      remote: true,
    };
  }

  /* 게시판 화면(#/board*)일 때만 리렌더 — 원장 이벤트·낙관 삽입 공용
   * (2026-12-12 로그인 리프레시 규명 — content-remote와 같은 원칙). */
  function refreshBoard() {
    const head = ((location.hash || "").replace(/^#\/?/, "").split("/").filter(Boolean)[0]) || "login";
    if (head !== "board") return;
    if (window.__heytelRefreshWhy) window.__heytelRefreshWhy("posts-remote");
    else if (window.__heytelRefresh) window.__heytelRefresh();
  }

  function apply(items, merge) {
    /* 빈 배열도 유효한 원장 답으로 수용한다 (2026-12-18): 게시판 전체
     * 삭제 후 원장이 items:[]인데도 구 캐시 글이 남던 결함 — 이전에는
     * !items.length 조치가 빈 답을 "데이터 없음"으로 거부했다. */
    if (!Array.isArray(items)) return false;
    let list;
    if (merge) {
      /* 원장 동기화(병합): 원장 항목이 전체 교체 — 단 원장에 아직 없는
       * 세션 작성 글(local)만 남긴다. 매시 크론 전 세션 글 소실을 막는
       * 것(2026-12-13 C수정)이 목적이었는데, 이전 구현은 기존 목록
       * "전체"와 합집합이라 원장에서 삭제된 구 캐시 항목까지 영구
       * 생존시켰다. local 플래그로 범위를 세션 글로 한정한다.
       * 공통 id는 도착분(raw)이 우선. */
      const byId = new Map();
      for (const p of (DATA.posts || [])) if (p.local) byId.set(p.id, p);
      for (const p of items.map(toPost)) byId.set(p.id, p);
      list = Array.from(byId.values());
    } else {
      list = items.map(toPost);
    }
    list.sort((a, b) => b.id - a.id);  /* 최신 우선 — 이전글/다음글 내비가 이 순서에 의존 */
    DATA.posts = list;
    /* 자유게시판 데이터를 그리는 화면(#/board*)에서만 리렌더 */
    refreshBoard();
    return true;
  }

  function cache(items) {
    try { localStorage.setItem(CACHE_KEY, JSON.stringify({ t: Date.now(), items })); } catch (e) { /* 무시 */ }
  }

  function readCache() {
    try {
      const c = JSON.parse(localStorage.getItem(CACHE_KEY));
      return c && Array.isArray(c.items) ? c.items : null;
    } catch (e) { return null; }
  }

  function fromJson(j, merge) {
    /* 캐시는 '병합 결과'로 남긴다 — 원본 j.items만 cache하면 크론 전
     * 세션 작성 글이 캐시에서 빠져 리로드마다 사라진다(2026-12-13 C수정). */
    if (apply(j.items, merge)) cache(DATA.posts);
  }

  /* 기본 조회: 브라우저가 raw posts.json을 직접 가져온다 (뉴스와 동일, 경유 0).
   * 병합(merge) 유지 — 원장 항목이 전체 교체, 로컬(세션 낙관) 글만 유지
   * (2026-12-18 구 글 잔존 결함 수정과 동일 원칙). 빈 원장도 유효한 답.
   * 원장 해시를 기록해 두었다가 hybrid()가 DB 해시와 비교한다. */
  function load() {
    return fetch(RAW_URL, { cache: "default" })
      .then((r) => (r.ok ? r.json() : Promise.reject(new Error("HTTP " + r.status))))
      .then((j) => {
        lastRawHash = (j && typeof j.hash === "string") ? j.hash : null;
        return fromJson(j, true);
      })
      .catch(() => { const c = readCache(); if (c) apply(c, false); /* 오프라인: 캐시 */ })
      .then(() => hybrid());
  }

  /* ── 체크섬 하이브리드 (2026-12-18 사용자 지시) ──
   * state 프로브: {h,n} 초소형(~40B) + ETag 재검증(304=바디 0) —
   * 패킷 최소의 핵심. 실패(PHP 없는 정적 컨테이너 등) → null →
   * raw 전용 모드(graceful 폴백 — 기존 동작).
   * 해시 비교: 같음 = github(raw CDN)가 권위 → 아무것도 안 함(패킷 최소);
   * 다름 = DB가 앞섬(미동기화 쓰기) → DB 목록으로 뷰를 대체한다.
   * 병합 규칙이 기존 원장 항목을 버리고 로컬(세션 낙관) 글만 유지하므로
   * DB 목록 로드 = 뷰 교체. 크론 동기화 후 해시 일치 → 자동 복귀
   * ("github에 올라갔으면 그것으로 대체"). */
  function readDbState() {
    try {
      const s = JSON.parse(localStorage.getItem(DB_STATE_KEY));
      return (s && typeof s.h === "string") ? s : null;
    } catch (e) { return null; }
  }

  function writeDbState(s) {
    try { localStorage.setItem(DB_STATE_KEY, JSON.stringify(s)); } catch (e) { /* 무시 */ }
  }

  function probeState() {
    const stored = readDbState();
    const headers = {};
    if (stored) headers["If-None-Match"] = '"' + stored.h + '"';
    return fetch(API + "?action=state", { headers: headers, cache: "no-store" })
      .then((r) => {
        if (r.status === 304) return stored;
        if (!r.ok) throw new Error("HTTP " + r.status);
        return r.json().then((j) => {
          if (!j || typeof j.h !== "string") return null; /* 사이드카 등 비-state 응답 */
          const s = { h: j.h, n: j.n };
          writeDbState(s);
          return s;
        });
      })
      .catch(() => null);
  }

  function hybrid() {
    return probeState().then((st) => {
      if (!st || st.h === lastRawHash) return null; /* 일치 = raw CDN 유지 */
      return fetch(API + "?action=list", { cache: "no-store" })
        .then((r) => (r.ok ? r.json() : Promise.reject(new Error("HTTP " + r.status))))
        .then((j) => {
          if (j && Array.isArray(j.items)) { apply(j.items, true); cache(DATA.posts); }
        })
        .catch(() => { /* 목록 실패 — raw 뷰 유지 */ });
    });
  }

  /* 등록 직후 1회성 재조회 — 앱의 쓰기 폼이 호출한다.
   * 사이드카 캐시를 우고 원장 라이브 조회(fresh)하되, 결과를 기존
   * 목록과 병합한다 — 매시 크론 전이라도 새 글이 바로 보이도록.
   * 사이드카가 죽었으면 raw로 폴백(역시 병합). */
  window.__heytelReloadPosts = function () {
    /* 재조회 — 이제 엔드포인트가 DB 목록(쓰기 직후 최신 뷰)을 바로
     * 반환한다 (2026-12-18 체크섬 하이브리드: action 없는 GET = list).
     * 사이드카(20004)는 .php 별칭으로 이슈 라이브 조회가 된다. */
    return fetch(API + "?fresh=1", { cache: "no-store" })
      .then((r) => {
        const ct = r.headers.get("content-type") || "";
        if (!r.ok || ct.indexOf("json") < 0) throw new Error("HTTP " + r.status);
        return r.json();
      })
      .then((j) => fromJson(j, true))
      .catch(() => fetch(RAW_URL, { cache: "default" })
        .then((r) => (r.ok ? r.json() : Promise.reject(new Error("HTTP " + r.status))))
        .then((j) => fromJson(j, true))
        .catch(() => { /* 오프라인: 캐시 유지 */ }));
  };

  /* 등록 즉시 삽입(낙관) — 쓰기 성공과 동시에 호출: 방금 쓴 글을 목록·캐시에
   * 즉시 배치한다. 이슈 목록의 일관성 지연(방금 쓴 이슈가 라이브
   * 조회에 잠시 없는 창)과 매시 크론 공백(원본 posts.json이 낡음) 사이
   * 리로드에도 글이 사라지지 않는다 (2026-12-13 C수정 동반).
   * 주의: apply의 병합은 "원장 교체" 의미(도착분 기준, 로컬만 유지)라
   * 단일 추가에 쓰면 다른 원장 글이 밀린다 — 여기서는 추가 전용
   * (합집합) 경로를 쓴다 (2026-12-18 체크섬 하이브리드에서 규명 —
   * 원본 union 의미 보존). 이후 재조회 루프가 권위 목록으로 덮어써
   * 정합을 유지한다. */
  window.__heytelAddPost = function (p) {
    const post = toPost(Object.assign({ local: true }, p));
    const byId = new Map();
    for (const q of (DATA.posts || [])) byId.set(q.id, q);
    byId.set(post.id, post);
    const list = Array.from(byId.values());
    list.sort((a, b) => b.id - a.id);
    DATA.posts = list;
    refreshBoard();
    cache(DATA.posts);
    return true;
  };

  /* 삭제 즉시 반영 (2026-12-18) — action=delete 성공과 동시에 목록·캐시에서
   * 제거한다. 서버는 이슈(원장)와 행을 함께 삭제했으므로 이후 재조회·크론
   * 동기화가 정합을 유지한다 (재조회는 호출 측에서 이어서 수행). */
  window.__heytelRemovePost = function (id) {
    const list = (DATA.posts || []).filter((p) => p.id !== id);
    DATA.posts = list;
    refreshBoard();
    cache(list);
    return true;
  };

  /* 캐시 우선 반영 후 라이브 조회 */
  const cached = readCache();
  if (cached) apply(cached);
  load();
})();
