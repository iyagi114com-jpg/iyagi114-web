/* 이야기114 서비스워커 — network-first 캐시 (2026-12-13).
 *
 * 목적: GitHub Pages(max-age=600 고정)와 raw 원본(max-age=300)의 브라우저
 * HTTP 캐시 때문에 새로 등록된 글·배포 갱신이 늦게 보이던 문제를 없앤다.
 * 모든 GET을 원본 재검증(no-cache: ETag 304면 재사용)으로 중재하고,
 * 성공 응답만 캐시에 저장해 오프라인 폴백으로 쓴다.
 *
 * 스코프: 상대 경로 등록 — 컨테이너(스코프 /)·미러(스코프 /heytel/)
 * 양쪽에서 동일 파일로 동작한다.
 */
"use strict";

const CACHE = "heytel-v1";

/* 설치: 대기 기다리지 않고 즉시 대기 전환 — 배포 후 다음 내비게이션에
 * 새 버전이 바로 활성화되게 한다(사용자 요구: SHIFT+F5 없이 실시간). */
self.addEventListener("install", () => {
  self.skipWaiting();
});

/* 활성화: 기존 클라이언트를 즉시 지배 + 구버전 캐시 정리. */
self.addEventListener("activate", (e) => {
  e.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(
        keys.filter((k) => k !== CACHE).map((k) => caches.delete(k))))
      .then(() => self.clients.claim())
  );
});

/* network-first: 원본 재검증 → 성공(r.ok) 응답만 저장 →
 * 네트워크 실패면 저장본 폴백 → 그것도 없으면 예외 전파(페이지 기존 처리).
 * POST 등 비-GET은 그대로 통과(쓰기 사이드카는 SW/cache 대상 아님).
 * 비-ok(404·500)는 저장하지 않는다 — 실패가 캐시에 굳지 않게. */
self.addEventListener("fetch", (e) => {
  const req = e.request;
  if (req.method !== "GET") return;
  /* JSONP(cb=)는 호출마다 유일 URL — 저장만 누적되므로 중재 제외
     (네트워크 통과, 2026-12-18). POST(auth.php 같은 오리진 분기)는
     위 GET 검사에서 이미 통과. */
  if (new URL(req.url).searchParams.has("cb")) return;
  e.respondWith(
    fetch(req, { cache: "no-cache" })
      .then((res) => {
        if (res.ok) {
          const copy = res.clone();
          /* waitUntil — 응답 반환 후(detached) 종료되면 저장이 잘릴 수
           * 있어 이벤트 수명에 묶는다(리뷰 2026-12-13). */
          e.waitUntil(
            caches.open(CACHE).then((c) => c.put(req, copy)).catch(() => {})
          );
        }
        return res;
      })
      .catch(() => caches.match(req).then((hit) => {
        if (hit) return hit;
        /* 원본도 저장본도 없으면 오프라인 안내 응답 — 콘솔 에러 대신
         * 페이지가 HTTP 실패처럼 처리하게 한다. */
        return new Response("", { status: 504, statusText: "Offline" });
      }))
  );
});
