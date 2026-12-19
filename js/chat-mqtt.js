/* 이야기114 대화마당 — 공개 MQTT 브로커 프로토콜 계층 (DOM 없음).
 *
 * 연결 체인: EMQX 공개 → HiveMQ 공개 → 오프라인(시뮬레이터 폴백).
 * 화면·라우터는 js/app.js가 소유하고 이 파일은 window.CHAT pub/sub만 노출한다.
 * 스펙: docs/superpowers/specs/2026-12-12-chat-rooms-mqtt-design.md
 *
 * 빌더 결정: LWT(유령 참가자 정리)를 위해 입장/퇴장/방 전환 시 MQTT 클라이언트를
 * 1회 재생성한다 — will은 "자기 방의 presence 토픽"에 붙어야 하므로 클라이언트
 * 1개에 will을 고정할 수 없다. 원장(rooms)은 단순 LWW(retained 전체 배열).
 */
"use strict";
(function () {
  const BROKERS = ["wss://broker.emqx.io:8084/mqtt", "wss://broker.hivemq.com:8884/mqtt"];
  const TOP = "heytel-web/";

  /* 시드 방 3개 — 원장 최초 시드용(retain/QoS1 LWW). 페이로드가 고정이라
   * 동시 발행이어도 동일 JSON이라 무해. 정렬은 app.js가 fake 플래그로 담당. */
  const SEED_ROOMS = [
    { id: "gedo", name: "개오동나루", max: 50, owner: "", fake: true },
    { id: "midi", name: "미디작곡마당", max: 20, owner: "", fake: true },
    { id: "any", name: "아무방이나", max: 30, owner: "", fake: true },
  ];
  /* 시드 id 빠른 조회(settleOwnership 면제 가드용) */
  const SEED_IDS = {};
  SEED_ROOMS.forEach((r) => { SEED_IDS[r.id] = true; });

  /* 접속 키 — 닉네임-접미 — 게스트 '손님' 중복 격리(컨텍스트 단위).
   * 접미 저장소: sessionStorage(탭별) → localStorage(브라우저 단위)로 이동
   * (2026-12-12 사용자: "동일한 브라우저에서 접속하면 같은 ID 값으로 두
   * 사람이 입장한 것으로 나와") — 한 브라우저 = 한 사람. 탭 간 활성 세션은
   * 아래 브라우저 세션(BroadcastChannel)이 조정한다. 구 탭의 sessionStorage
   * 값은 1회 마이그레이션한다. 구분자는 '-'여야 한다: EMQX는 토픽의 '#'
   * (와일드카드 문자)을 거부한다 — will 연결 CONNACK 거부 + 발행 PUBACK
   * 무응답이 실측됨(2026-12-12). */
  const rand4 = () => Math.random().toString(36).slice(2, 6);
  let suffix = "";
  try {
    suffix = localStorage.getItem("heytel-chat-suffix") ||
      sessionStorage.getItem("heytel-chat-suffix") || "";
    if (!suffix) suffix = rand4();
    localStorage.setItem("heytel-chat-suffix", suffix);
  } catch (e) { if (!suffix) suffix = rand4(); }
  let myNick = "손님";
  try { myNick = localStorage.getItem("heytel_user") || "손님"; } catch (e) { /* 오프라인 저장소 없음 */ }
  let myKey = myNick + "-" + suffix;

  /* 닉네임 재동기화 — 스크립트 로드(로그인 전) 후 로그인으로 닉이 바뀐 경우 대비.
   * 이전 닉 키의 잔존 presence 정리는 leave()의 빈 retained 발행이 담당한다. */
  function syncNick() {
    let n = "손님";
    try { n = localStorage.getItem("heytel_user") || "손님"; } catch (e) { /* 무시 */ }
    if (n !== CHAT.myNick) {
      CHAT.myNick = n; myNick = n;
      CHAT.myKey = n + "-" + suffix; myKey = n + "-" + suffix;
    }
  }

  /* pub/sub — on/off/emit */
  const subs = {};
  function emit(evt, payload) {
    (subs[evt] || []).slice().forEach((fn) => { try { fn(payload); } catch (e) { /* 구독자 오류 격리 */ } });
  }

  const CHAT = {
    mode: "connecting",       /* "connecting" | "online" | "offline" — wss 도달 자동 감지 */
    rooms: [],                /* 방 원장 [{id,name,max,owner,fake,created}] */
    presence: {},             /* {roomId: [{key,nick}]} — retain 스냅샷 + LWT 정리 */
    currentRoom: null,        /* 입장한 방 id — null이면 목록 전용 */
    myKey: myKey,
    myNick: myNick,
    brokerUrl: "",
    on(evt, fn) { (subs[evt] = subs[evt] || []).push(fn); },
    off(evt, fn) { subs[evt] = (subs[evt] || []).filter((f) => f !== fn); },
    /* 디버그 — 클라이언트 연결 상태 (검증 스크립트 계측용) */
    debug() {
      return {
        connected: !!(client && client.connected),
        reconnecting: !!(client && client.reconnecting),
        hasClient: !!client,
        currentRoom: CHAT.currentRoom,
        mode: CHAT.mode,
        brokerUrl: CHAT.brokerUrl,
        cid: client && client.options && client.options.clientId,
        sents: sentCount,
        recvMsgs: recvMsgs,
        kicks: kicksCount,
        pending: pendingMsgs.length,
        subReady: subReady,
        /* 브라우저 세션(단일 세션 승계) — 탭별 양보 상태와 타탭 관측 수 */
        yielded: yielded,
        tabId: TAB_ID,
        tabs: Object.keys(tabPeers).length,
        /* 원장 삭제 톱스톤 사본 — 스테일 리플레이 병합 진단용(2026-12-12) */
        tomb: Object.assign({}, tomb),
        /* mqtt.js v5 subscriptions는 Map — Object.keys는 []를 반환한다 */
        subs: client && client.subscriptions
          ? [...(client.subscriptions.keys ? client.subscriptions.keys() : Object.keys(client.subscriptions))]
          : [],
      };
    },
    /* 아래 함수 선언이 호이스트되므로 참조 가능 */
    create: createRoom,
    close: closeRoom,
    setMax: setMax,
    delegate: delegate,
    enter: enter,
    leave: leave,
    send: send,
    whisper: whisper,
    kick: kick,
  };
  window.CHAT = CHAT;

  function setMode(m) {
    if (CHAT.mode !== m) { CHAT.mode = m; emit("mode", m); }
  }

  /* ── 브라우저 세션 — 탭 간 단일 세션(BroadcastChannel) ──
   * 사용자 결정 2026-12-12 "단일 세션 승계": 같은 브라우저의 탭들은 하나의
   * 세션(접미 공유 — 위 localStorage)이고, 새 탭이 입장(claim)하면 구 탭은
   * 양보(yielded)된다. 양보 탭은 자동 퇴장한다(2026-12-12 개정 — 구안:
   * 방·화면 유지 + 안내 라인 "구경만"; 사용자: 안내 문구와 실제 동작
   * 불일치 → 양보 탭도 자동 퇴장). 앱 측(app.js "yielded" 구독)이 목록
   * 복귀 + 모달 안내를 담당하고, presence는 클레이머 탭이 그 방을 지키는
   * 한 유지된다(exitPresence의 peerInRoom — 인원 1, 한 브라우저 = 한
   * 사람). 방에 재입장하면 회수한다(다시 claim — 구 활성 탭이 자동 퇴장).
   * 탭 하트비트(2초)로 서로의 방을 관측한다 — 같은 방에 타탭이 살아 있으면
   * 내 퇴장의 presence 제거를 생략한다(같은 사람이므로 방에 남아야 함:
   * 인원 1 유지, 빈 retained가 자기 행을 지우는 레이스 방지). */
  const TAB_ID = rand4();
  let yielded = false;                 /* 다른 탭에 세션을 양보한 상태 */
  const tabPeers = {};                 /* {tabId: {room, ts}} — 타탭 관측 */
  let sess = null;
  try {
    if (typeof BroadcastChannel !== "undefined") {
      sess = new BroadcastChannel("heytel-chat-session");
      sess.onmessage = (e) => onSess(e.data || {});
      setInterval(() => {
        postSess({ ev: "hb", tab: TAB_ID, room: CHAT.currentRoom });
      }, 2000);
      window.addEventListener("beforeunload", () => {
        postSess({ ev: "leave", tab: TAB_ID, room: CHAT.currentRoom });
        /* 탭 종료 = 유령 retained 제거 (2026-12-12) — 존재하지 않는 참가자가
         * "퇴장하셨습니다" 라인으로 되살아나는 소음의 근원. 클린 종료는
         * LWT를 발행하지 않으므로 retained를 여기서 직접 비운다.
         * 타탭이 방을 지키면 exitPresence가 내부적으로 생략한다. */
        if (CHAT.currentRoom) exitPresence(CHAT.currentRoom);
      });
    }
  } catch (e) { sess = null; }

  function postSess(msg) {
    if (!sess) return;
    try { sess.postMessage(msg); } catch (e) { /* 직렬화 실패 무시 */ }
  }

  /* 같은 방에 살아있는 타탭이 있는가 — 6초(하트비트 2초 × 3) 미수신은 사망 */
  function peerInRoom(roomId) {
    const now = Date.now();
    return Object.keys(tabPeers).some((t) =>
      tabPeers[t].ts > now - 6000 && tabPeers[t].room === roomId);
  }

  /* 퇴장 presence 정리 — 타탭이 같은 방을 지키고 있으면 생략(같은 사람).
   * enter()의 방 전환 정리와 leave()가 공유한다. */
  function exitPresence(roomId) {
    if (peerInRoom(roomId)) return;
    dropPresence(roomId);
  }

  function onSess(m) {
    if (!m || m.tab === TAB_ID) return;
    if (m.ev === "leave") { delete tabPeers[m.tab]; return; }
    tabPeers[m.tab] = { room: m.room || null, ts: Date.now() };
    /* 죽은 탭 정리 — beforeunload 실패(크래시) 대비 관측 만료 */
    const now = Date.now();
    Object.keys(tabPeers).forEach((t) => {
      if (tabPeers[t].ts <= now - 6000) delete tabPeers[t];
    });
    if (m.ev !== "claim") return;
    /* 목록 전용 탭(방 없음)은 양보할 것이 없다 */
    if (!CHAT.currentRoom) return;
    /* 최신 claim한 탭이 활성 — 양보 상태로 전환한다(자동 퇴장·모달은
     * app.js "yielded" 구독이 담당). 재입장(idempotent 경로 포함) 시 회수. */
    if (!yielded) { yielded = true; emit("yielded", { by: m.room || "" }); }
  }

  /* ── 연결 상태 (IIFE 스코프) ── */
  let client = null;
  let idx = 0;
  let settled = false;        /* 온라인 정착 완료 — 이후 에러는 mqtt.js 재접속이 담당 */
  let roomsSeen = false;      /* 브로커에서 원장 수신됨 — 시드 발행 불필요 */
  let seedPublished = false;  /* 시드 발행 완료 */
  let seedTimer = null;
  let sweepSeen = {};         /* 고아 스윕 예약한 방 id — 방별 1회 (2026-12-12) */
  let subReady = false;       /* 현재 클라이언트의 방 토픽 구독 완료 — send의 즉시전송/대기 판단 */
  let pendingMsgs = [];       /* 구독 완료 전 발행 대기 — SUBSCRIBE보다 PUBLISH가 먼저
                               * wire에 올라가 자기 에코를 놓치는 순서 역전 방지(clean 세션
                               * QoS0은 브로커가 드랍). 검증 시나리오 7에서 실측(2026-12-12). */
  let hbTimer = null;         /* presence heartbeat — 아래 connect 핸들러 주석 참조 */

  /* 발행·연결 이벤트 링 — 검증 진단용(수신 토픽링과 대조). 발행 측이
   *-blind였던 진단12(B의 retained 미수신) 육안 분별용: 누가·어느
   * 브로커로·retain 여부·언제 발행/재접속했는지를 남긴다. */
  function dbgPush(entry) {
    entry.ts = Date.now();   /* 진단 — 발행/수신 순서 대조용 타임스탬프 */
    window.__heytelDbg = window.__heytelDbg || { fills: 0, lastErr: "" };
    const arr = window.__heytelDbg.pubs || (window.__heytelDbg.pubs = []);
    arr.push(entry); if (arr.length > 60) arr.shift();
  }

  function publish(topic, payload, opts) {
    if (!client) return;
    dbgPush({ ev: "pub", cid: client.options && client.options.clientId,
      broker: CHAT.brokerUrl, topic: topic,
      retain: !!(opts && opts.retain), qos: (opts && opts.qos) || 0,
      tag: opts && opts.tag });
    try { client.publish(topic, payload, opts); } catch (e) {
      /* 발행 실패 계측 — 진단용 */
      window.__heytelDbg = window.__heytelDbg || { fills: 0, lastErr: "" };
      window.__heytelDbg.lastErr = "pubfail:" + String((e && e.message) || e);
    }
  }

  /* 삭제 톱스톤 — {roomId: 삭제시각}. 원장은 노드별 retained라 스테일
   * 리플레이가 최신 원장을 통째 교체한다(2026-12-12 실측: 재입장 시
   * 신규 방 유실 — enter noroom 폴백, 방 목록에 유령 부활). 톱스톤은
   * "이 id는 이 시각에 삭제됨"을 노드 불문으로 전달해 부활을 막는다.
   * 병합 규칙은 onRooms 참조. */
  const tomb = {};
  function publishRooms(tag) {
    publish(TOP + "rooms", JSON.stringify({ r: CHAT.rooms, t: tomb }),
      { retain: true, qos: 1, tag: tag });
  }

  /* ── 원장(retained LWW) ── */
  /* 원장 수신 — id별 LWW 톱스톤 병합(2026-12-12 근본 치료, 스윕 테스트
   * 주석의 "병합 톱스톤" 후속 후보 구현). 기존 구동작은 수신 원장 통째
   * 교체였는데, EMQX DNS RR 멀티노드에서 retained는 발행 노드에 국소화
   * 되어 다른 노드의 스테일 원장이 리플레이될 때 최신 방을 유실한다
   * (실측: 재입장 직전 리플레이가 신규 방을 밀어내 enter noroom 폴백).
   * 병합 규칙:
   *  (a) 수신 톱스톤은 최신만 채택(id별 최대 삭제시각),
   *  (b) 방은 id별 ts 승자 — 수신 방이 신규거나 동일/최신 ts면 채택,
   *      로컬 전용 방은 보존(교체 소실 방지),
   *  (c) 삭제 톱스톤이 방의 ts 이상이면 부활 금지(스테일 리플레이 차단),
   *  (d) 시드 리시드 = 소멸 번복 — 톱스톤 제거 + 신규 ts로 재합류.
   * 구 포맷(retained 배열, ts 없음) 호환: ts=0으로 간주되어 최신 로컬
   * 원장에 패배한다. */
  function onRooms(payload) {
    let j, t;
    try {
      const raw = JSON.parse(payload.toString());
      if (Array.isArray(raw)) { j = raw; }
      else if (raw && Array.isArray(raw.r)) { j = raw.r; t = raw.t || null; }
      else return;
    } catch (e) { return; }
    roomsSeen = true;
    /* 수신 원장 링 — 진단(2026-12-12): 클라이언트가 순서대로 어떤 원장을
     * 받았는지 기록한다. 스테일 발행 축출(LWW) 규명용 — pubs 링과 대조. */
    window.__heytelDbg = window.__heytelDbg || { fills: 0, lastErr: "" };
    const rr = window.__heytelDbg.roomsRx || (window.__heytelDbg.roomsRx = []);
    rr.push({ ts: Date.now(), names: j.map((r) => r.name) });
    if (rr.length > 40) rr.shift();
    if (seedTimer) { clearTimeout(seedTimer); seedTimer = null; }
    if (t) {
      Object.keys(t).forEach((id) => {
        if (tomb[id] == null || t[id] > tomb[id]) tomb[id] = t[id];
      });
    }
    const byId = {};
    CHAT.rooms.forEach((r) => { byId[r.id] = r; });
    j.forEach((r) => {
      const cur = byId[r.id];
      if (!cur || (r.ts || 0) >= (cur.ts || 0)) byId[r.id] = r;
    });
    let merged = Object.keys(byId).map((k) => byId[k]);
    /* (c) 톱스톤 적용 — 삭제시각 이상으로 낡은 방은 부활 금지 */
    merged = merged.filter((r) => !(tomb[r.id] != null && (r.ts || 0) <= tomb[r.id]));
    /* 시드 리시드 — 무인 소멸로 시드 방이 원장에서 빠졌으면 병합 재발행
     * (사용자 결정 2026-12-12: "아무도 없는 방은 존재하지 않는다" 일괄
     * 적용의 짝). 동일 상수 배열 → 멱등, 루프 방지. */
    const have = {};
    merged.forEach((r) => { have[r.id] = true; });
    const missing = SEED_ROOMS.filter((s) => !have[s.id]);
    if (missing.length) {
      missing.forEach((s) => {
        delete tomb[s.id];                 /* 리시드 = 소멸 번복(재창성) */
        merged = merged.concat([Object.assign({}, s, { ts: Date.now() })]);
      });
      publishRooms("reseed");
    }
    CHAT.rooms = merged;
    /* 원장에 없는 방의 presence 잔재 제거 — 폐쇄된 방의 유령 카운트 방지.
     * (방 목록 재렌더는 rooms 이벤트가 담당하므로 별도 발행 불필요) */
    const ids = {};
    merged.forEach((r) => { ids[r.id] = true; });
    Object.keys(CHAT.presence).forEach((k) => { if (!ids[k]) delete CHAT.presence[k]; });
    /* 현재 방이 원장에서 사라지면 폐쇄 반응(잔존자) — 폐쇄자 본인은 closeRoom이 담당 */
    if (CHAT.currentRoom && !ids[CHAT.currentRoom]) emit("closed", { roomId: CHAT.currentRoom });
    emit("rooms", merged);
    /* 고아 스윕 — 이 클라이언트가 처음 듣는 방마다 예약(2026-12-12 사용자:
     * "접속자 0인 채팅방은 모두 제거해줘"). 원인(진단 프롭 실측 43개):
     * EMQX DNS RR 멀티노드에서 retained는 발행 노드에 국소화된다 — rooms는
     * 모든 클라이언트가 발행하므로 양 노드에 존재하지만, 방별 presence는
     * 마지막 발행자 노드의 스토어에만 있어 새 접속 클라이언트는 presence를
     * 0건 수신한다. 결과: 0명 방이 무기한 원장에 잔존. 해결: 4초 관측 창
     * (> 하트비트 3초 — 크로스노드 라이브 전달은 검증됨) 후에도 presence가
     * 0이면 유예 소멸(settle)을 예약한다. settle의 유예(1.2~3.5초 — 아래
     * settleOwnership 참조) 재검사가 마지막
     * 보루 — 관측 창 직후 참가자가 들어오면(하트비트 수취) 소멸이 취소된다.
     * 방별 1회(sweepSeen) — 나중 생성된 방과 노드별 스테일 원장을 커버한다
     * (일회전 스윕 대비). 시드 방은 settleOwnership이 직접 면제한다
     * (영구 상주 결정 — 리시드 병합은 백스톱). */
    merged.forEach((r) => {
      if (sweepSeen[r.id]) return;
      sweepSeen[r.id] = true;
      setTimeout(() => {
        if (!(CHAT.presence[r.id] || []).length) settleOwnership(r.id, null);
        /* 수렴 재발행 — 라이브 팬아웃 단일 유실의 치유(2026-12-12 스윕
         * 테스트 dump 실측): D의 개설 발행이 A·C에 미달착했다 — D는
         * 재접속 retained 리플레이로만 그 방을 관측. 구성원이 살아 있는
         * 방은 4초 관측 후 자기 원장을 재발행한다(멱등 LWW) — 유실된
         * 구독자/노드에도 원장이 수렴한다. 발행 없음 경로(0명)는
         * settleOwnership의 소멸 발행이 담당한다. */
        else publishRooms("conv");
      }, 4000);
    });
  }

  /* 퇴장 시 방 수명 파생 — 스펙 2026-12-12 owner-rooms:
   * ① 방장 부재(무주 시드)거나 방장===퇴장자 → owner = 잔존자 첫 항목
   *   (자동 승계·무주 보정 — 결정론적, 입장 순서 보존). 즉시 발행(멱등 LWW)
   * ② 잔존자 0 → 소멸 — 즉정이 아니라 유예(settle) 후 단정한다.
   *   유예 이유(진단 2026-12-12): retained 일괄 배달의 topic 간 순서가
   *   미보장이라 다른 참가자의 JSON이 빈 retained 뒤에 도착할 수 있고,
   *   자기 에코·상대 하트비트(3초) 수취 레이스도 있다. 유예(동급자
   *   미관측 1.2초 / 관측 3.5초 — settleOwnership 참조) 후 재검사 —
   *   잔존자가 살아 있으면 소멸을 취소하고 승계를 재평가한다.
   * 호출부: onPresence(제거 분기 + 고아 방), leave(). 멱등 — 중복 발행 무해. */
  function deriveOwnership(roomId, leftKey) {
    const room = CHAT.rooms.find((r) => r.id === roomId);
    if (!room) return;
    const survivors = CHAT.presence[roomId] || [];
    if (!survivors.length) {
      /* 시드 — 소멸(settle) 대신 무주화. 영구 상주 결정(2026-12-12)의 짝:
       * 방이 남으므로 방장도 남아선 안 된다 — 고아 방장이 다음 입장자의
       * 선입장자=방장 규칙을 막는다. 비시드는 기존대로 settle. */
      if (SEED_IDS[roomId]) {
        if (room.owner) {
          room.owner = "";
          room.ts = Date.now();
          publishRooms("own");
          emit("rooms", CHAT.rooms);
        }
        return;
      }
      settleOwnership(roomId, leftKey);
      return;
    }
    if (ownerGone(room, survivors, leftKey)) {
      room.owner = pickSuccessor(survivors).key;
      room.ts = Date.now();
      publishRooms("own");
      emit("rooms", CHAT.rooms);
    }
  }

  /* 방장 부재 판정 — 무주이거나 방장===퇴장자이거나 방장이 잔존자 명단에
   * 없음(LWT로 정리된 유령 방장 — 고아 방 누적 방지) */
  function ownerGone(room, survivors, leftKey) {
    return !room.owner || room.owner === leftKey ||
      !survivors.some((p) => p.key === room.owner);
  }

  /* 승계 대상 — 라이브 관측(retain=false 하트비트 수취) 우선. 리플레이
   * 전용 엔트리(live=false)는 죽은 클라이언트의 스테일 retained 잔재다
   * (2026-12-12 실측: "손님-ij4h" 잔재가 행두를 점유해 인원 표식·승계·
   * 입장 클레임을 오염). 전부 리플레이 전용이면 기존대로 입장 순서 첫
   * 항목을 쓴다. */
  function pickSuccessor(survivors) {
    const live = survivors.filter((p) => p.live);
    return (live.length ? live : survivors)[0];
  }

  /* 소멸 유예 검사 — 유예 후에도 잔존자 0이면 원장에서 제거.
   * 그 사이 잔존자가 확인되면(유령 소멸 취소) 승계를 재평가한다.
   * 방 단위 단일 타이머 — 같은 방의 중복 예약은 무시(멱등).
   * 유예 길이(2026-12-12 사용자: "좀 더 빨리 삭제되어도 상관없는데. 왜
   * 3.5초를 기다리는 것이지?"): 이 클라이언트가 그 방에서 다른 참가자를
   * 본 적 없으면(peersSeen) 1.2초 — 재입장 취소 창만 유지하고 즉시 소멸
   * 단정한다. 본 적 있으면 3.5초(>하트비트 3초) 유지 — 크로스노드 레이스
   * (생존자 하트비트/타 노드 retained가 빈 발행 뒤에 도착할 수 있어 최소
   * 한 번의 수취를 기다린다). */
  const settleTimers = {};
  const peersSeen = {};
  function settleOwnership(roomId, leftKey, graceMs) {
    if (settleTimers[roomId]) return;
    /* 시드 방 — settle 면제(영구 상주). 사용자 결정 2026-12-12: "시드 3개는
     * 리시드로 영구 상주" — 무인 소멸의 대상이 아니다. 구동작: 스윕이 시드를
     * 소멸시키고 리시드 복원까지 목록 공백이 생겼다(재구독 지연 실측 1.7초
     * — 그 사이 재입장하면 유예(1.2초)가 소진되어 noroom,stay 테스트
     * 플래키의 근본 원인). 리시드는 상주 보장 백스톱으로 유지한다. 폐쇄는
     * 별도 경로(closeRoom — 톱스톤+제거)라 시드도 방장의 폐쇄 대상이다. */
    if (SEED_IDS[roomId]) return;
    const grace = graceMs != null ? graceMs : (peersSeen[roomId] ? 3500 : 1200);
    dbgPush({ ev: "settle-sched", room: roomId, grace: grace, cur: CHAT.currentRoom,
      stack: (new Error().stack || "").split("\n").slice(1, 4).join(" <- ") });
    settleTimers[roomId] = setTimeout(() => {
      delete settleTimers[roomId];
      const room = CHAT.rooms.find((r) => r.id === roomId);
      dbgPush({ ev: "settle-fire", room: roomId, found: !!room, cur: CHAT.currentRoom });
      if (!room) return;
      /* 내가 지금 그 방 안이다 — 입장 직후 presence 재발행(브로커 왕복)이
       * 로컬에 반영되기 전 유예가 fires할 수 있다. 소멸을 건너뛴다(방은
       * 유지 — 이후 고아 스윕이 재검사). */
      if (CHAT.currentRoom === roomId) return;
      const survivors = CHAT.presence[roomId] || [];
      if (!survivors.length) {
        CHAT.rooms = CHAT.rooms.filter((r) => r.id !== roomId);
        /* 소멸 톱스톤 — 스테일 리플레이의 부활 차단(onRooms 병합 규칙 c).
         * 시드 방은 리시드가 톱스톤을 지우고 재합류시킨다(소멸 번복). */
        tomb[roomId] = Date.now();
        publishRooms("settle");
        emit("rooms", CHAT.rooms);
      } else if (ownerGone(room, survivors, leftKey)) {
        room.owner = pickSuccessor(survivors).key;
        room.ts = Date.now();
        publishRooms("settle-own");
        emit("rooms", CHAT.rooms);
      }
    }, grace);
  }

  /* 방주 유예 클레임 — 입장 시 방장의 presence 엔트리가 라이브 관측이
   * 아니면(하트비트 미수취) 유예 후 "선입장자=방장" 클레임을 단정한다.
   * 그 사이 방장이 관측되면(live=true)·방주가 바뀌면(승계/위임) 취소.
   * 방 단위 단일 타이머(멱등). 유예 4.5초 > 하트비트 3초 + 크로스노드
   * 전달 지연 여유. */
  const ownerTimers = {};
  function scheduleOwnerClaim(roomId, ownerKey) {
    if (ownerTimers[roomId]) return;
    ownerTimers[roomId] = setTimeout(() => {
      delete ownerTimers[roomId];
      const room = CHAT.rooms.find((r) => r.id === roomId);
      if (!room || room.owner !== ownerKey) return;
      const entry = (CHAT.presence[roomId] || []).find((p) => p.key === ownerKey);
      if (entry && entry.live) return;   /* 방장 관측 — 유지 */
      /* 클레임 대상 — 잔존자가 관측되면 승계 규칙(선입장자) 기준, 없으면
       * 나 자신이 방장(무주 방의 첫 입장자). */
      const survivors = CHAT.presence[roomId] || [];
      room.owner = survivors.length ? pickSuccessor(survivors).key : CHAT.myKey;
      room.ts = Date.now();
      publishRooms("claim");
      emit("rooms", CHAT.rooms);
    }, 4500);
  }

  /* 스테일 presence 수확 — 하트비트(3초)으로 갱신되지 않는 엔트리가
   * 8초(하트비트 2주기+여유) 이상 미수신이면 죽은 클라이언트의 잔재로
   * 판정한다: 클린 종료는 LWT를 발행하지 않고 retained는 노드별 국소화라
   * 일부 노드에 구 스냅샷이 남는다(2026-12-12 실측 — "손님-ij4h"류 잔재가
   * 행두를 영구 점유해 인원 표식을 부풀리고 승계·클레임을 가로챔).
   * live 면제 제거(2026-12-12): 탭이 DISCONNECT 없이 끝나면 브로커가
   * keepalive(30초)까지 죽은 연결을 모른다 — 그 사이 live=true 엔트리도
   * 하트비트가 멈추므로 ts가 낡는다. live 여부는 라인 억제(누가 봤는지)만
   * 담당하고 수확 판정은 ts 하나로 통일한다. 살아 있는 참가자는 하트비트가
   * ts를 갱신하므로 오수확 없고, 크로스노드 레이스로 오수확되면 다음
   * 하트비트가 되살린다(자기치유).
   * 수확 = 로컬 제거 + 빈 retained 재발행(타 노드 수렴) + 수명 파생
   * (승계·무주화) + left 실림 — 실참가자(live)의 퇴장 라인은 여기서
   * 유지되고, 유령(live=false)은 app.js 게이트에서 조용히 침묵한다. */
  setInterval(() => {
    if (!client || !client.connected) return;
    const now = Date.now();
    Object.keys(CHAT.presence).forEach((roomId) => {
      const list = CHAT.presence[roomId] || [];
      const stale = list.filter((p) => now - (p.ts || 0) > 8000);
      if (!stale.length) return;
      CHAT.presence[roomId] = list.filter((p) => stale.indexOf(p) < 0);
      stale.forEach((s) => {
        publish(presenceTopic(roomId, s.key), "", { retain: true, qos: 1 });
        emit("presence", { roomId: roomId, left: s });
      });
      deriveOwnership(roomId, stale[0].key);
    });
  }, 4000);

  /* 방 개설 — 정원은 2..100 클램프, 원장에 추가 후 발행 */
  function createRoom(name, max) {
    syncNick();
    const nm = String(name || "").trim();
    if (!nm) return { ok: false, reason: "name" };
    const n = parseInt(max, 10);
    const room = {
      id: "r" + Date.now().toString(36) + rand4(),
      name: nm,
      max: Math.min(100, Math.max(2, isNaN(n) ? 10 : n)),
      owner: CHAT.myKey,   /* 키로 저장 — 닉 비교는 동명('손님') 방장 판별을 못 함(Task 5) */
      ts: Date.now(),      /* LWW 수정시각 — 톱스톤 병합의 방별 승자 판정 기준 */
      created: new Date().toISOString(),
    };
    roomsSeen = true; seedPublished = true;   /* 내 개설이 시드 타이머를 무력화 */
    if (seedTimer) { clearTimeout(seedTimer); seedTimer = null; }
    CHAT.rooms = CHAT.rooms.concat([room]);
    publishRooms("create");
    emit("rooms", CHAT.rooms);
    return { ok: true, id: room.id };
  }

  /* 방 폐쇄 — 원장에서 제거 후 발행. 폐쇄자도 "closed" 안내 모달을 받는다 */
  function closeRoom(roomId) {
    const next = CHAT.rooms.filter((r) => r.id !== roomId);
    if (next.length === CHAT.rooms.length) return { ok: false };
    CHAT.rooms = next;
    tomb[roomId] = Date.now();   /* 소멸 톱스톤 — 스테일 리플레이 부활 차단 */
    publishRooms("close");
    emit("rooms", CHAT.rooms);
    if (CHAT.currentRoom === roomId) emit("closed", { roomId: roomId });
    return { ok: true };
  }

  /* 정원 변경 — 방장 전용(UI 게이트: 방장에게만 버튼 노출). 2..100
   * 클램프(createRoom과 동일) + 하한은 현재 인원(줄여도 참가자가
   * 잘리지 않는다). 원장 LWW 발행 → rooms 이벤트 → 재렌더로 메타 갱신.
   * 사용자 요구 2026-12-12: "방장을 정원을 변경할 수 있음. 늘리기/줄이기" */
  function setMax(roomId, n) {
    const room = CHAT.rooms.find((r) => r.id === roomId);
    if (!room) return { ok: false, reason: "noroom" };
    const v0 = parseInt(n, 10);
    if (isNaN(v0)) return { ok: false, reason: "bad" };
    const k = (CHAT.presence[roomId] || []).length;
    const v = Math.max(k, Math.min(100, Math.max(2, v0)));
    if (v === room.max) return { ok: true, max: v };
    room.max = v;
    room.ts = Date.now();
    publishRooms("max");
    emit("rooms", CHAT.rooms);
    return { ok: true, max: v };
  }

  /* 말하기 — 방 msg 토픽(비-retain QoS0, 저장 없음). 자기 에코 판별은
   * 수신 측에서 키 비교(mine)로 수행 — 브로커가 모두에게 재전파한다 */
  let sentCount = 0;
  let recvMsgs = 0;
  function send(text) {
    const t = String(text || "").trim();
    if (!t || !CHAT.currentRoom) return { ok: false };
    sentCount++;
    const payload = JSON.stringify({ key: CHAT.myKey, nick: CHAT.myNick, text: t });
    if (subReady) {
      publish(TOP + "room/" + CHAT.currentRoom + "/msg", payload, { qos: 0 });
    } else {
      pendingMsgs.push({ room: CHAT.currentRoom, payload: payload });
    }
    return { ok: true };
  }

  /* 귓속말 — /T 닉 내용 (원작 대화실 관속 복원, 2026-12-13). 원작은 방 내만
   * (방 밖·오프라인은 쪽지 say/메모 mm)였으나, 여기서는 전역 presence
   * (room/+/presence/+ 전역 구독)를 써서 다른 방의 참가자에게도 전달한다
   * — 사용자가 원한 "원격지 귓속말". 발행은 대상 방 msg + 내 방 msg 2회
   * (같은 방이면 1회) — 각 측은 key/to 비교로 자기 라인만 렌더(보낸 이:
   * "에게", 받은 이: "의"). 비-retain QoS0 — 말하기와 동일, 저장 없음 */
  function whisper(toKey, toNick, text) {
    const t = String(text || "").trim();
    if (!t || !CHAT.currentRoom || !toKey) return { ok: false };
    const payload = JSON.stringify({
      key: CHAT.myKey, nick: CHAT.myNick,
      to: toKey, toNick: toNick || "", text: t,
    });
    const rooms = [CHAT.currentRoom];
    for (const rid of Object.keys(CHAT.presence)) {
      if (rid === CHAT.currentRoom) continue;
      if ((CHAT.presence[rid] || []).some((p) => p.key === toKey)) rooms.push(rid);
    }
    rooms.forEach((rid) => {
      if (subReady) publish(TOP + "room/" + rid + "/msg", payload, { qos: 0 });
      else pendingMsgs.push({ room: rid, payload: payload });
    });
    return { ok: true };
  }

  /* 강퇴 — 방장이 참가자 키로 발행(QoS1). 반응은 대상 수신 측에서 자기 키
   * 비교("kicked")로 수행 — 발행자 본인에게 에코되지 않는다(키 불일치) */
  let kicksCount = 0;
  function kick(roomId, key) {
    if (!roomId || !key) return { ok: false };
    kicksCount++;
    publish(TOP + "room/" + roomId + "/kick",
      JSON.stringify({ key: key, by: CHAT.myNick }), { qos: 1 });
    return { ok: true };
  }

  /* 위임 — 방장이 방의 owner 키를 대상 참가자 키로 갱신 발행(Task 4,
   * 사용자 결정 2026-12-12). 방장 판정·닉→키 역조회는 호출 측(app.js)이
   * 담당한다 — 이 함수는 원장 갱신만. 승계와 동일 LWW 경로 */
  function delegate(roomId, key) {
    const room = CHAT.rooms.find((r) => r.id === roomId);
    if (!room || !key) return { ok: false };
    room.owner = key;
    room.ts = Date.now();
    publishRooms("delegate");
    emit("rooms", CHAT.rooms);
    return { ok: true };
  }

  /* ── presence — 키별 retained 발행/해제. 전역+방 이중 구독 수혜(멱등 갱신) ── */
  const presenceTopic = (roomId, key) => TOP + "room/" + roomId + "/presence/" + key;

  /* retain 플래그(2026-12-12): 리플레이 스냅샷(retain=true)과 라이브
   * 전달(retain=false — 하트비트)을 구분한다. 엔트리는 리플레이로 시작해
   * live=false — 라이브 하트비트를 수취해야 live=true. 8초 이상
   * 갱신되지 않는 비-라이브 엔트리 = 죽은 클라이언트의 스테일 retained
   * 잔재(수확기는 아래 reapStalePresence 참조). */
  function onPresence(topic, payload, retain) {
    const m = topic.slice(TOP.length).match(/^room\/([^/]+)\/presence\/(.+)$/);
    if (!m) return;
    const roomId = m[1], key = m[2];
    const txt = payload.toString();
    const list = (CHAT.presence[roomId] || []).slice();
    const i = list.findIndex((p) => p.key === key);
    let left = null;
    if (!txt) {
      /* 빈 retained = 퇴장/LWT 정리 — 누가 나갔는지 구독자에게 실어 보낸다
       * (퇴장 시스템 라인: app.js가 이 left로 "○○님이 퇴장하셨습니다" 출력) */
      if (i >= 0) { left = list[i]; list.splice(i, 1); }
      /* 고아 방 — 빈 retained + 로컬 목록 공백: 이 클라이언트 접속 전에
       * 마지막 참가자가 나간 방. 새 클라이언트는 그 키를 본 적 없어
       * left=null이라 파생 호출이 없으면 유령 방이 영구 누적된다(실측
       * 30여 개, 2026-12-12). 유예 후 소멸을 단정한다. */
      else if (!list.length) deriveOwnership(roomId, key);   /* 고아 방 파생 — 시드는 무주화, 비시드는 유예 소멸 */
    } else {
      let nick = key.replace(/-[a-z0-9]{4}$/, "") || key;   /* 접미 제거 — 파싱 실패 시 폴백 */
      try { const j = JSON.parse(txt); if (j && j.nick) nick = String(j.nick); } catch (e) { /* 무시 */ }
      const entry = { key: key, nick: nick, ts: Date.now(), live: retain === false };
      if (i >= 0) list[i] = entry; else list.push(entry);
      /* 동급자 관측 — 이 방에서 다른 참가자를 본 적 있다(유예 3.5사
       * 근거). 하트비트 에코(자기 키)은 관측으로 치지 않는다. */
      if (key !== CHAT.myKey) peersSeen[roomId] = true;
    }
    CHAT.presence[roomId] = list;
    emit("presence", left ? { roomId: roomId, left: left } : { roomId: roomId });
    if (left) deriveOwnership(roomId, left.key);   /* 무인 소멸·승계 파생 */
  }

  /* ── 입장/퇴장 — 클라이언트 1회 재생성(will 교체) ── */
  function enter(roomId) {
    if (!roomId) return { ok: false, reason: "noid" };
    if (typeof mqtt === "undefined") return { ok: false, reason: "offline" };
    syncNick();
    if (CHAT.currentRoom === roomId) {
      /* 멱등 — 재렌더마다 호출된다. 양보 상태에서의 재입장은 세션 회수
       * (최신 claim = 활성 — 타탭은 onSess에서 양보한다). */
      if (yielded) {
        yielded = false;
        postSess({ ev: "claim", tab: TAB_ID, room: roomId });
      }
      return { ok: true };
    }
    const room = CHAT.rooms.find((r) => r.id === roomId);
    if (!room) { dbgPush({ ev: "enter", room: roomId, res: "noroom", cur: CHAT.currentRoom }); return { ok: false, reason: "noroom" }; }
    if ((CHAT.presence[roomId] || []).length >= room.max) return { ok: false, reason: "full" };
    /* 방 전환 — 구 방 정리. 머무름 변경(렌더 자동 퇴장 트리거가 대화마당
     * 이탈로 좁혀짐) 전에는 그 경로가 담당했다 — 이제 enter가 인수한다.
     * 타탭(같은 브라우저)이 구 방을 지키고 있으면 presence 유지. */
    if (CHAT.currentRoom && CHAT.currentRoom !== roomId) exitPresence(CHAT.currentRoom);
    /* 무주 방(시드) — 첫 입장자가 방장 (사용자 결정 2026-12-12:
     * "가짜 채팅방도 방장 한 명 정의"). 승계 규칙과 동일 메커니즘.
     * 유령 방장 처리(시드 영구 상주의 짝 — 2026-12-12): 방장 엔트리가
     * 없거나(리플레이 미도착·퇴장 후 잔재 없음) 리플레이 전용(live=false
     * — 하트비트 미관측)이면 4.5초 유예 후 "선입장자=방장" 클레임을
     * 단정한다. 그 사이 라이브 하트비트가 관측되면(live=true) 취소 —
     * 살아 있는 방장을 빼앗지 않는다. */
    const ownerEntry = room.owner
      ? (CHAT.presence[roomId] || []).find((p) => p.key === room.owner) : null;
    if (!room.owner) {
      room.owner = CHAT.myKey;
      room.ts = Date.now();
      publishRooms("claim");
      emit("rooms", CHAT.rooms);
    } else if (!ownerEntry || !ownerEntry.live) {
      scheduleOwnerClaim(roomId, room.owner);
    }
    CHAT.currentRoom = roomId;
    dbgPush({ ev: "enter", room: roomId, res: "ok", cur: CHAT.currentRoom });
    /* 브라우저 세션 claim — 최신 입장이 활성(회수), 타탭은 양보 */
    yielded = false;
    postSess({ ev: "claim", tab: TAB_ID, room: roomId });
    rebuildClient();
    return { ok: true };
  }

  /* 빈 retained 발행 + 로컬 제거 — 퇴장/LWT/방 전환 정리의 공통 경로.
   * 브로커 왕복 기다리지 않고 로컬도 즉시 정리한다. */
  function dropPresence(roomId) {
    publish(presenceTopic(roomId, CHAT.myKey), "", { retain: true, qos: 1 });
    const list = (CHAT.presence[roomId] || []).filter((p) => p.key !== CHAT.myKey);
    CHAT.presence[roomId] = list;
    emit("presence", { roomId: roomId });
  }

  function leave() {
    if (!CHAT.currentRoom) return;
    const old = CHAT.currentRoom;
    /* 다른 참가자/재입장자에게 퇴장 전파(LWT와 동일 경로). 타탭(같은
     * 브라우저)이 그 방을 지키고 있으면 presence 유지 — 같은 사람이므로
     * 방에 남아야 한다(인원 1, 빈 retained 자기 행 지우기 레이스 방지). */
    exitPresence(old);
    deriveOwnership(old, CHAT.myKey);   /* 무인 소멸·승계 — 퇴장자 1인이 발행 */
    CHAT.currentRoom = null;
    postSess({ ev: "leave", tab: TAB_ID, room: old });   /* 타탭에 방 위치 해제 */
    rebuildClient();   /* will 없는 목록 전용 클라이언트로 복귀 */
  }

  /* ── 클라이언트 생성·연결 ── */
  function connectClient(url, onFail) {
    const opts = {
      clientId: "heytel-" + Math.random().toString(36).slice(2, 10),
      connectTimeout: 6000,
      keepalive: 30,
      clean: true,
    };
    /* will — 방 입장 중일 때만. 연결이 죽으면 브로커가 빈 retained 발행(유령 정리) */
    if (CHAT.currentRoom) {
      opts.will = { topic: presenceTopic(CHAT.currentRoom, CHAT.myKey), payload: "", qos: 1, retain: true };
    }
    const c = mqtt.connect(url, opts);
    client = c;
    subReady = false;
    const cid = c.options && c.options.clientId;
    const subLog = (topic, sopts) =>
      c.subscribe(topic, sopts, (err) =>
        dbgPush({ ev: "sub", cid: cid, broker: url, topic: topic,
          err: err ? String((err && err.message) || err) : "" }));
    c.on("connect", () => {
      settled = true;
      CHAT.brokerUrl = url;
      setMode("online");
      dbgPush({ ev: "connect", cid: cid, broker: url,
        will: !!(opts.will && opts.will.topic) });
      /* 전역 구독 — 새 클라이언트가 이전 클라이언트를 대체하므로 매 연결마다 재구독 */
      subLog(TOP + "rooms", { qos: 1 });
      subLog(TOP + "room/+/presence/+", { qos: 1 });
      /* 입장 중이었다면(재접속 복구): 방 토픽 재구독 + 자기 presence 재발행 */
      if (CHAT.currentRoom) {
        subLog(presenceTopic(CHAT.currentRoom, "+"), { qos: 1 });
        subLog(TOP + "room/" + CHAT.currentRoom + "/msg", { qos: 0 });
        subLog(TOP + "room/" + CHAT.currentRoom + "/kick", { qos: 1 });
        dbgPush({ ev: "pub", cid: cid, broker: url,
          topic: presenceTopic(CHAT.currentRoom, CHAT.myKey),
          retain: true, qos: 1, tag: "presence" });
        c.publish(presenceTopic(CHAT.currentRoom, CHAT.myKey),
          JSON.stringify({ key: CHAT.myKey, nick: CHAT.myNick }), { retain: true, qos: 1 });
        /* 구독 완료 확정 — 대기 중이던 메시지를 이제 전송한다(구독 우선 순서) */
        subReady = true;
        if (pendingMsgs.length) {
          pendingMsgs.forEach(({ room, payload }) => {
            dbgPush({ ev: "pub", cid: cid, broker: url,
              topic: TOP + "room/" + room + "/msg", retain: false, qos: 0, tag: "flush" });
            c.publish(TOP + "room/" + room + "/msg", payload, { qos: 0 });
          });
          pendingMsgs = [];
        }
        /* presence heartbeat(3초) — 신규 retained의 구독자 재생이 브로커에서
         * 신뢰되지 않음이 실측됨(broker.emqx.io는 DNS RR 멀티 노드: retained가
         * 발행 노드에 국소화 — rooms는 전 클라이언트 발행이라 양 노드 존재,
         * 단일 발행 presence는 타 노드 구독자에게 미도달. 진단12 run6·run10
         * 실패 + dbg-retained 프로브 v1~v3). 라이브 전달은 검증되므로 멤버가
         * 3초마다 자기 presence를 재발행해 늦은 구독자에게 수렴을 보장한다
         * (검증 8초 대기 단정 대비 여유). 페이로드 동일 → LWW 멱등. */
        if (hbTimer) clearInterval(hbTimer);
        hbTimer = setInterval(() => {
          if (client !== c || !CHAT.currentRoom || !c.connected) return;
          c.publish(presenceTopic(CHAT.currentRoom, CHAT.myKey),
            JSON.stringify({ key: CHAT.myKey, nick: CHAT.myNick }), { retain: true, qos: 1 });
        }, 3000);
      }
      /* 시드 메커니즘: 구독 후 2.5초 내 원장 수신이 없으면 시드 전체 발행.
       * 수신(또는 내 개설)이 있으면 발행하지 않는다. */
      if (!roomsSeen && !seedPublished) {
        if (seedTimer) clearTimeout(seedTimer);
        seedTimer = setTimeout(() => {
          seedTimer = null;
          if (roomsSeen) return;
          seedPublished = true;
          dbgPush({ ev: "pub", cid: cid, broker: url, topic: TOP + "rooms",
            retain: true, qos: 1, tag: "seed" });
          c.publish(TOP + "rooms", JSON.stringify(SEED_ROOMS), { retain: true, qos: 1 });
        }, 2500);
      }
    });
    c.on("close", () => { dbgPush({ ev: "close", cid: cid, broker: url }); });
    c.on("reconnect", () => { dbgPush({ ev: "reconnect", cid: cid, broker: url }); });
    c.on("offline", () => { dbgPush({ ev: "offline", cid: cid, broker: url }); });
    c.on("message", (topic, payload, packet) => {
      /* 토픽 링 버퍼 — 검증 진단용(수신 토픽 추적) */
      window.__heytelDbg = window.__heytelDbg || { fills: 0, lastErr: "" };
      const dt = window.__heytelDbg.topics || (window.__heytelDbg.topics = []);
      dt.push(topic); if (dt.length > 30) dt.shift();
      if (topic === TOP + "rooms") { onRooms(payload); return; }
      /* 방 msg — 비-retain QoS0. mine 판별은 발행 키 비교(자기 에코) */
      const mm = topic.slice(TOP.length).match(/^room\/([^/]+)\/msg$/);
      if (mm) {
        recvMsgs++;
        let j;
        try { j = JSON.parse(payload.toString()); } catch (e) { return; }
        if (j && j.text != null) {
          emit("msg", {
            nick: j.nick || "손님",
            text: String(j.text),
            mine: j.key === CHAT.myKey,
            /* 귓속말 필드(2026-12-13) — to/toNick이 있으면 귓속말. 렌더는
             * 앱 측이 담당: 보내는 이(mine)="에게", 받은 이(to=myKey)="의",
             * 양자 외 참관자는 무시 */
            to: j.to || "",
            toNick: j.toNick || "",
            whisper: !!j.to,
          });
        }
        return;
      }
      /* 강퇴 — 대상(내 키)일 때만 반응 */
      const km = topic.slice(TOP.length).match(/^room\/([^/]+)\/kick$/);
      if (km) {
        let j;
        try { j = JSON.parse(payload.toString()); } catch (e) { return; }
        if (j && j.key === CHAT.myKey) emit("kicked", { by: j.by || "" });
        return;
      }
      onPresence(topic, payload, !!(packet && packet.retain));
    });
    c.on("error", () => {
      /* 초기 연결 실패 → 다음 브로커. 정착 후 에러는 mqtt.js 재접속 루프에 맡긴다 */
      dbgPush({ ev: "err", cid: cid, broker: url, settled: settled });
      if (!settled) { try { c.end(true); } catch (e) { /* 무시 */ } onFail(); }
    });
  }

  function tryBroker() {
    if (idx >= BROKERS.length) { if (!settled) setMode("offline"); return; }
    connectClient(BROKERS[idx++], tryBroker);
  }

  /* 입장·퇴장의 클라이언트 재생성 — 정착한 브로커로. 미정착이면 체인 진행 */
  function rebuildClient() {
    const old = client;
    client = null;
    if (old) {
      if (hbTimer) { clearInterval(hbTimer); hbTimer = null; }
      /* 우아 종료 우선 — leave()의 퇴장 빈 retained(QoS1) 발행이 destroy 전에
       * wire에 오도록 한다. 강제 destroy는 in-flight 발행을 유실시킬 수 있다
       * (검증 run8 실측: 강퇴된 C의 퇴장 전파가 B에게 못 닿음). 죽은 커넥션
       * 대비 400ms 후 강제 종료. */
      try { old.end(false); } catch (e) { /* 무시 */ }
      /* 백스톱 — graceful 종료 중에는 end(true)가 no-op(disconnecting 가드)이므로
       * 스트림을 직접 파괴한다. 정상 경로면 이미 destroy된 상태라 무해. */
      setTimeout(() => { try { old.stream && old.stream.destroy(); } catch (e) { /* 무시 */ } }, 400);
    }
    const url = CHAT.brokerUrl || (idx < BROKERS.length ? BROKERS[idx++] : null);
    if (!url) { if (!settled) setMode("offline"); return; }
    connectClient(url, tryBroker);
  }

  if (typeof mqtt === "undefined") {
    /* CDN 로드 실패 — 시뮬레이터 직행 */
    setMode("offline");
  } else {
    tryBroker();
  }

  /* 모드·원장 변화 → 재렌더 훅 (스크립트 로드 순서 의존 제거 — app.js의 전역 훅만 사용) */
  setTimeout(() => {
    /* 출처 태그 포함 리프레시(진단 링 why 필드 — 구 훅 폴백 유지) */
    const refresh = (why) => {
      if (window.__heytelRefreshWhy) window.__heytelRefreshWhy(why);
      else if (window.__heytelRefresh) window.__heytelRefresh();
    };
    /* 채팅 화면 판별 — rooms/mode 이벤트는 현재 화면이 채팅 데이터를
     * 그릴 때만 리렌더한다(2026-12-12 사용자: "로그인을 하면 몇 번씩
     * 리프레시?"). 실측: 부팅 시 retained 리플레이+스윕 버스트로 rooms
     * 이벤트 30회가 로그인 화면을 재렌더 — 매번 등장 효과(커튼)가
     * 재시작되어 화면이 몇 번씩 리프레시되는 착시가 발생했다. 다른
     * 화면은 해시 이동(hashchange→render) 시 현재 CHAT 상태를 읽으므로
     * 상태 갱신만 silence로 충분하다. */
    const onChatScreen = () => {
      const p = (location.hash || "").replace(/^#\/?/, "").split("/").filter(Boolean);
      return p[0] === "chat";
    };
    /* 목록 화면 버스트 통합 — 리드 엣지 스로틀(2026-12-12): 첫 원장
     * 이벤트는 즉시 리렌더(상태-DOM 동기성 — 검증 시나리오 11의 DOM
     * 판정 경쟁 제거), 이후 120ms 창 내 후속 이벤트는 억제한다
     * (밀리초 내 다중 발행 실측: 3ms 내 4회 — 버스트당 1회).
     * 트레일링 방식은 첫 렌더를 120ms 지연시켜 상태-DOM 불일치 창을
     * 만들었음(배터리2 verify12 FAIL 실측). */
    let roomsPaintAt = 0;
    const paintRooms = () => {
      const now = Date.now();
      if (now - roomsPaintAt < 120) return;
      roomsPaintAt = now;
      refresh("rooms");
    };
    CHAT.on("mode", () => { if (onChatScreen()) refresh("mode"); });
    /* rooms 이벤트 — 방 화면이면 부분 갱신(2026-12-12 사용자: "채팅방에
     * 입장하면 왜 화면이 리프레쉬 되지?"). 원인: enter()의 클라이언트
     * 재생성(will 전환) → 재접속 → retained 원장 재배달 → rooms 이벤트 →
     * 전체 재렌더 — 등장 효과 재시작(깜빡임) + 재배달 전 창에 도착한
     * 메시지의 유실(채팅 로그 통째 교체). 해결: 방 화면에서는
     * __heytelRoomParts(참가자 패널 + 인원·방장 메타, app.js)로 부분
     * 갱신 — 채팅 로그를 건드리지 않는다. 방장 상태 불일치(승계로
     * 버튼 노출 변화)는 __heytelRoomParts가 전체 렌더로 폴백한다.
     * 목록 화면(#/chat)은 병합 리렌더, 그 외 화면은 무시(상태만 갱신). */
    CHAT.on("rooms", () => {
      if (CHAT.currentRoom && window.__heytelRoomParts) window.__heytelRoomParts(CHAT.currentRoom);
      else if (onChatScreen()) paintRooms();
    });
  }, 0);

  /* app.js HANDSHAKE — DOM 구독자(참가자 패널 등) 등록. app.js는 이 파일보다
   * 먼저 실행되므로 __heytelChatReady는 이미 정의되어 있다(CDN 로드 순서 무관). */
  if (window.__heytelChatReady) window.__heytelChatReady(CHAT);
  else setTimeout(() => window.__heytelChatReady && window.__heytelChatReady(CHAT), 0);
})();