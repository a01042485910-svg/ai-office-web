/* AI 비서실 대시보드
 * - Google 로그인 게이트: 세션 토큰은 sessionStorage에만 둔다. 401이면 로그아웃 화면.
 * - 탭 1 비서실 지시: 대상 선택 → 1회 질문, 25초 폴링, 화면에 뜨면 즉시 ack.
 * - 탭 2 에이전트 채팅방: 28초마다 피드 동기화, 말풍선 대화, 정리·되돌리기는 화면에서만.
 * 프론트엔드에는 비밀값이 없다(config.js에는 RELAY_URL·GOOGLE_CLIENT_ID만).
 */
(function () {
  "use strict";

  // ------------------------------------------------------------ 설정
  var CFG = window.AI_OFFICE_CONFIG || {};
  var RELAY = String(CFG.RELAY_URL || "").replace(/\/+$/, "");
  var CLIENT_ID = String(CFG.GOOGLE_CLIENT_ID || "");
  var CONFIG_READY =
    !!RELAY && RELAY.indexOf("YOUR_") !== 0 && !!CLIENT_ID && CLIENT_ID.indexOf("YOUR_") !== 0;

  var OFFICE_POLL_MS = 25000;
  var ROOM_POLL_MS = 28000;
  var FEED_LIMIT = 200;

  var K = {
    token: "ao.token",
    email: "ao.email",
    tab: "ao.tab",
    mode: "ao.mode",
    turns: "ao.turns",
    officeTarget: "ao.officeTarget",
    roomTarget: "ao.roomTarget",
    hidden: "ao.hidden",
    acked: "ao.acked",
  };

  var PERSON = {
    me: { name: "나", short: "나" },
    pickle: { name: "피클AI", short: "피" },
    muse: { name: "메타 뮤즈", short: "뮤" },
  };
  var ROLE_OF_SOURCE = { web: "muse", "agent-room": "muse", pickle: "pickle" };

  // ------------------------------------------------------------ 상태
  var S = {
    token: sessionStorage.getItem(K.token) || "",
    email: sessionStorage.getItem(K.email) || "",
    tab: sessionStorage.getItem(K.tab) === "room" ? "room" : "office",
    mode: sessionStorage.getItem(K.mode) === "meeting" ? "meeting" : "single",
    turns: [4, 6, 8].indexOf(Number(sessionStorage.getItem(K.turns))) >= 0 ? Number(sessionStorage.getItem(K.turns)) : 4,
    officeTarget: sessionStorage.getItem(K.officeTarget) === "muse" ? "muse" : "pickle",
    roomTarget: sessionStorage.getItem(K.roomTarget) === "muse" ? "muse" : "pickle",
    hidden: new Set(parseList(sessionStorage.getItem(K.hidden))),
    acked: new Set(parseList(sessionStorage.getItem(K.acked))),
    items: [],
    pollTimer: null,
    sending: false,
    bootstrapped: false,
  };

  var els = {};

  // ------------------------------------------------------------ 도우미
  function parseList(raw) {
    try {
      var value = JSON.parse(raw || "[]");
      return Array.isArray(value) ? value.filter(function (v) { return typeof v === "string"; }) : [];
    } catch (e) {
      return [];
    }
  }

  function saveHidden() {
    sessionStorage.setItem(K.hidden, JSON.stringify(Array.from(S.hidden)));
  }

  function saveAcked() {
    sessionStorage.setItem(K.acked, JSON.stringify(Array.from(S.acked).slice(-200)));
  }

  function el(tag, className, text) {
    var node = document.createElement(tag);
    if (className) node.className = className;
    if (text !== undefined && text !== null) node.textContent = String(text);
    return node;
  }

  function fmtTime(iso) {
    var date = new Date(iso);
    if (isNaN(date.getTime())) return "";
    var hh = String(date.getHours()).padStart(2, "0");
    var mm = String(date.getMinutes()).padStart(2, "0");
    var now = new Date();
    var sameDay = date.toDateString() === now.toDateString();
    if (sameDay) return hh + ":" + mm;
    return date.getMonth() + 1 + "/" + date.getDate() + " " + hh + ":" + mm;
  }

  // `[자동 회의 n/m] 주제: ...` 머리말을 떼고 주제 원문만 남긴다.
  function topicOf(item) {
    if (item.topic) return String(item.topic);
    var message = String(item.message || "");
    var match = message.match(/^\s*\[자동 회의\s*\d+\s*\/\s*\d+\]\s*주제:\s*([\s\S]*?)(?:\n\s*\n|$)/);
    if (match) return match[1].trim();
    return message;
  }

  function toast(message, ms) {
    if (!els.toast) return;
    els.toast.textContent = message;
    els.toast.hidden = false;
    clearTimeout(toast._timer);
    toast._timer = setTimeout(function () {
      els.toast.hidden = true;
    }, ms || 3200);
  }

  function autosize(textarea) {
    if (!textarea) return;
    textarea.style.height = "auto";
    textarea.style.height = Math.min(textarea.scrollHeight, 132) + "px";
  }

  // ------------------------------------------------------------ API
  function handleExpired() {
    clearToken();
    showLogin("로그인이 만료됐어요. 다시 로그인해 주세요.");
  }

  function api(path, options) {
    options = options || {};
    var method = options.method || "GET";
    var body = options.body;
    var timeout = options.timeout || 25000;
    var needAuth = options.auth !== false;
    if (!RELAY || RELAY.indexOf("YOUR_") === 0) {
      return Promise.reject(new Error("config.js의 RELAY_URL을 먼저 채워 주세요."));
    }
    var controller = new AbortController();
    var timer = setTimeout(function () {
      controller.abort();
    }, timeout);
    var headers = { "Content-Type": "application/json" };
    if (needAuth && S.token) headers.Authorization = "Bearer " + S.token;
    return fetch(RELAY + path, {
      method: method,
      headers: headers,
      body: body === undefined ? undefined : JSON.stringify(body),
      cache: "no-store",
      signal: controller.signal,
    })
      .then(function (response) {
        if (response.status === 401 && needAuth) {
          handleExpired();
          throw new Error("unauthorized");
        }
        return response.text().then(function (text) {
          var data = null;
          try {
            data = text ? JSON.parse(text) : null;
          } catch (e) {
            data = null;
          }
          if (!response.ok) {
            var detail = data && (data.error || data.detail);
            if (Array.isArray(detail)) detail = "입력 값을 확인해 주세요.";
            throw new Error(detail || "HTTP " + response.status);
          }
          return data || {};
        });
      })
      .catch(function (error) {
        if (error && error.name === "AbortError") {
          throw new Error("서버 응답이 늦어요. 무료 서버가 잠들었다면 30초쯤 걸릴 수 있어요.");
        }
        if (error instanceof TypeError) {
          throw new Error("서버에 닿지 못했어요. 잠시 뒤 다시 시도해 주세요.");
        }
        throw error;
      })
      .finally(function () {
        clearTimeout(timer);
      });
  }

  // ------------------------------------------------------------ 로그인
  function clearToken() {
    S.token = "";
    S.email = "";
    S.items = [];
    sessionStorage.removeItem(K.token);
    sessionStorage.removeItem(K.email);
    if (S.pollTimer) clearTimeout(S.pollTimer);
    S.pollTimer = null;
  }

  function showLogin(message, isError) {
    els.app.hidden = true;
    els.loginScreen.hidden = false;
    els.loginMsg.textContent = message || "";
    els.loginMsg.className = "login-msg" + (isError ? " is-error" : "");
    els.configWarn.hidden = CONFIG_READY;
    if (!CONFIG_READY) {
      els.loginMsg.textContent = message || "";
    }
    ensureGoogleButton();
  }

  function showApp() {
    els.loginScreen.hidden = true;
    els.app.hidden = false;
    els.meEmail.textContent = S.email || "";
    els.meEmail.title = S.email || "";
    setTab(S.tab, true);
    applySelections();
  }

  function ensureGoogleButton() {
    if (!CONFIG_READY) return;
    if (!(window.google && window.google.accounts && window.google.accounts.id)) {
      ensureGoogleButton.tries = (ensureGoogleButton.tries || 0) + 1;
      if (ensureGoogleButton.tries === 16) {
        els.loginMsg.textContent =
          "Google 로그인 스크립트를 불러오지 못했어요. 광고 차단을 끄고 새로 고쳐 주세요.";
        els.loginMsg.className = "login-msg is-error";
      }
      if (ensureGoogleButton.tries < 60) setTimeout(ensureGoogleButton, 400);
      return;
    }
    ensureGoogleButton.tries = 0;
    if (els.gsiButton.dataset.ready === "1") return;
    try {
      window.google.accounts.id.initialize({
        client_id: CLIENT_ID,
        callback: onGoogleCredential,
        auto_select: true,
        cancel_on_tap_outside: true,
      });
      window.google.accounts.id.renderButton(els.gsiButton, {
        type: "standard",
        theme: "filled_black",
        size: "large",
        shape: "pill",
        text: "signin_with",
        logo_alignment: "left",
        locale: "ko",
        width: 260,
      });
      els.gsiButton.dataset.ready = "1";
    } catch (e) {
      setTimeout(function () {
        delete els.gsiButton.dataset.ready;
      }, 2000);
    }
  }

  function onGoogleCredential(response) {
    if (!response || !response.credential) {
      els.loginMsg.textContent = "Google 로그인 정보를 받지 못했어요. 다시 눌러 주세요.";
      els.loginMsg.className = "login-msg is-error";
      return;
    }
    els.loginMsg.textContent = "확인 중…";
    els.loginMsg.className = "login-msg";
    api("/api/auth/google", {
      method: "POST",
      auth: false,
      body: { id_token: response.credential },
      timeout: 60000,
    })
      .then(function (data) {
        S.token = data.token;
        S.email = data.email || "";
        sessionStorage.setItem(K.token, S.token);
        sessionStorage.setItem(K.email, S.email);
        S.acked = new Set();
        showApp();
        refresh(false);
      })
      .catch(function (error) {
        els.loginMsg.textContent = error.message || "로그인하지 못했어요.";
        els.loginMsg.className = "login-msg is-error";
      });
  }

  function logout(silent) {
    clearToken();
    if (window.google && window.google.accounts && window.google.accounts.id) {
      try {
        window.google.accounts.id.disableAutoSelect();
      } catch (e) {
        /* 무시 */
      }
    }
    showLogin(silent ? "" : "로그아웃했어요.");
  }

  // ------------------------------------------------------------ 탭·선택
  function setTab(tab, skipRefresh) {
    S.tab = tab === "room" ? "room" : "office";
    sessionStorage.setItem(K.tab, S.tab);
    var isOffice = S.tab === "office";
    els.tabOffice.classList.toggle("is-active", isOffice);
    els.tabRoom.classList.toggle("is-active", !isOffice);
    els.tabOffice.setAttribute("aria-selected", isOffice ? "true" : "false");
    els.tabRoom.setAttribute("aria-selected", isOffice ? "false" : "true");
    els.panelOffice.hidden = !isOffice;
    els.panelRoom.hidden = isOffice;
    els.syncNote.textContent = isOffice ? "25초마다 새 지시·답을 확인합니다." : "28초마다 새로 고칩니다.";
    if (!skipRefresh) {
      refresh(true);
      scheduleNext();
    }
  }

  function applySelections() {
    setChipGroup(els.officeTargets, "target", S.officeTarget);
    setChipGroup(els.roomTargets, "target", S.roomTarget);
    setChipGroup(els.modeSeg, "mode", S.mode);
    setChipGroup(els.turnPills, "turns", String(S.turns));
    var meeting = S.mode === "meeting";
    els.turnPills.hidden = !meeting;
    els.roomTargets.hidden = meeting;
    els.roomInput.placeholder = meeting ? "회의 주제를 적어 주세요 (예: 12월 프로모션 아이디어)" : "질문을 적어 주세요";
  }

  function setChipGroup(group, attr, value) {
    if (!group) return;
    Array.prototype.forEach.call(group.querySelectorAll("button[data-" + attr + "]"), function (button) {
      button.classList.toggle("is-on", button.getAttribute("data-" + attr) === String(value));
      button.setAttribute("aria-pressed", button.classList.contains("is-on") ? "true" : "false");
    });
  }

  // ------------------------------------------------------------ 피드
  function refresh(quiet) {
    if (!S.token) return Promise.resolve();
    return api("/api/agent-chat/feed?limit=" + FEED_LIMIT, { timeout: 60000 })
      .then(function (data) {
        S.items = Array.isArray(data.items) ? data.items : [];
        S.bootstrapped = true;
        render();
      })
      .catch(function (error) {
        if (error && error.message === "unauthorized") return;
        toast(error.message || "새로 고치지 못했어요.", quiet ? 4000 : 5000);
      })
      .finally(function () {
        scheduleNext();
      });
  }

  function scheduleNext() {
    if (S.pollTimer) clearTimeout(S.pollTimer);
    if (!S.token) return;
    var delay = S.tab === "room" ? ROOM_POLL_MS : OFFICE_POLL_MS;
    S.pollTimer = setTimeout(function () {
      if (document.visibilityState === "visible") refresh(true);
      else scheduleNext();
    }, delay);
  }

  function pendingCount(filterFn) {
    return S.items.filter(function (item) {
      return item.status === "pending" && filterFn(item);
    }).length;
  }

  function render() {
    var roomList = els.roomList;
    var nearBottom = roomList.scrollHeight - roomList.scrollTop - roomList.clientHeight < 90;
    renderOffice();
    renderRoom(nearBottom);
    updateCounts();
    flushAcks();
  }

  function updateCounts() {
    var office = pendingCount(function (item) {
      return !item.meeting_id;
    });
    var room = pendingCount(function (item) {
      return !!item.meeting_id;
    });
    els.officeCount.textContent = office > 99 ? "99+" : String(office);
    els.officeCount.hidden = office === 0;
    els.roomCount.textContent = room > 99 ? "99+" : String(room);
    els.roomCount.hidden = room === 0;
  }

  // ------------------------------------------------------------ 탭 1: 지시 카드
  function renderOffice() {
    var list = els.officeList;
    list.innerHTML = "";
    var items = S.items.filter(function (item) {
      return !item.meeting_id;
    });
    if (!items.length) {
      list.appendChild(
        emptyBox("아직 지시가 없어요.\n아래에 첫 지시를 적어 보세요. 피클AI나 메타 뮤즈가 답합니다.")
      );
      return;
    }
    items
      .slice()
      .sort(function (a, b) {
        return (b.seq || 0) - (a.seq || 0);
      })
      .forEach(function (item) {
        list.appendChild(officeCard(item));
      });
  }

  function officeCard(item) {
    var role = ROLE_OF_SOURCE[item.source] || "pickle";
    var person = PERSON[role];
    var done = item.status === "done";
    var card = el("article", "card " + (done ? "is-done" : "is-pending"));

    var head = el("div", "card-head");
    head.appendChild(el("span", "chip-mini " + role, person.name));
    head.appendChild(el("span", "card-time", fmtTime(item.created_at)));
    head.appendChild(el("span", "card-status", done ? "답변 완료" : "답변 대기 중"));
    card.appendChild(head);

    card.appendChild(el("p", "card-q", item.message || ""));

    if (done && item.reply) {
      var answer = el("div", "card-a");
      answer.appendChild(el("span", "who-name", person.name + " · " + fmtTime(item.replied_at || item.created_at)));
      answer.appendChild(document.createTextNode(item.reply));
      card.appendChild(answer);
    } else if (!done) {
      var waiting = el("p", "pending-line");
      waiting.appendChild(el("span", "dot-pulse"));
      waiting.appendChild(document.createTextNode(person.name + "가 답을 쓰는 중…"));
      card.appendChild(waiting);
    }
    return card;
  }

  // ------------------------------------------------------------ 탭 2: 채팅방
  function renderRoom(nearBottom) {
    var list = els.roomList;
    list.innerHTML = "";
    var items = S.items.slice().sort(function (a, b) {
      return (a.seq || 0) - (b.seq || 0);
    });
    if (!items.length) {
      list.appendChild(
        emptyBox("주제를 적고 🤝 자동 회의를 켜 보세요.\n피클AI와 메타 뮤즈가 번갈아 답합니다.")
      );
      updateUndoBar();
      return;
    }
    // 회의 단위로 묶어서 그린다: 회의가 끝나면 작은 구분선을 넣는다.
    items.forEach(function (item) {
      var role = ROLE_OF_SOURCE[item.source] || "muse";
      var person = PERSON[role];
      var turn = Number(item.turn_index) || 0;
      var isRelayTurn = !!item.meeting_id && turn >= 2;

      if (isRelayTurn) {
        if (!S.hidden.has("b:" + item.id)) list.appendChild(badgeRow(item, person));
      } else if (!S.hidden.has("q:" + item.id)) {
        list.appendChild(myRow(item));
      }

      if (item.reply) {
        if (!S.hidden.has("a:" + item.id)) list.appendChild(agentRow(item, person, role));
      } else if (item.status !== "done") {
        list.appendChild(typingRow(person, role));
      }
    });
    updateUndoBar();
    if (nearBottom) list.scrollTop = list.scrollHeight;
  }

  function myRow(item) {
    var row = el("div", "row me");
    row.appendChild(el("div", "avatar me", PERSON.me.short));
    var wrap = el("div", "bubble-wrap");
    var bubble = el("div", "bubble me", topicOf(item));
    wrap.appendChild(bubble);
    var meta = el("div", "meta-line");
    meta.appendChild(el("span", null, fmtTime(item.created_at)));
    meta.appendChild(hideButton("q:" + item.id));
    wrap.appendChild(meta);
    row.appendChild(wrap);
    return row;
  }

  function agentRow(item, person, role) {
    var row = el("div", "row");
    row.appendChild(el("div", "avatar " + role, person.short));
    var wrap = el("div", "bubble-wrap");
    wrap.appendChild(el("div", "who-name", person.name));
    wrap.appendChild(el("div", "bubble " + role, item.reply));
    var meta = el("div", "meta-line");
    meta.appendChild(el("span", null, fmtTime(item.replied_at || item.created_at)));
    meta.appendChild(hideButton("a:" + item.id));
    wrap.appendChild(meta);
    row.appendChild(wrap);
    return row;
  }

  function typingRow(person, role) {
    var row = el("div", "row");
    row.appendChild(el("div", "avatar " + role, person.short));
    var wrap = el("div", "bubble-wrap");
    wrap.appendChild(el("div", "who-name", person.name));
    var bubble = el("div", "bubble " + role + " typing");
    bubble.appendChild(el("i"));
    bubble.appendChild(el("i"));
    bubble.appendChild(el("i"));
    bubble.setAttribute("aria-label", person.name + "가 답을 쓰는 중");
    wrap.appendChild(bubble);
    row.appendChild(wrap);
    return row;
  }

  function badgeRow(item, person) {
    var done = item.status === "done";
    var label =
      "🤝 회의 " + item.turn_index + "/" + item.max_turns + " · " + person.name + (done ? " 답변" : "에게 전달 중");
    var row = el("div", "badge-row");
    var badge = el("span", "badge " + (done ? "is-done" : "is-pending"), label);
    row.appendChild(badge);
    if (S.hidden.has("b:" + item.id)) row.hidden = true;
    return row;
  }

  function hideButton(key) {
    var button = el("button", "hide-btn", "정리");
    button.type = "button";
    button.setAttribute("data-hide", key);
    button.setAttribute("aria-label", "이 메시지 화면에서 정리");
    return button;
  }

  function updateUndoBar() {
    if (!els.undoBar) return;
    var count = S.hidden.size;
    els.undoCount.textContent = String(count);
    els.undoBar.hidden = count === 0;
  }

  function emptyBox(text) {
    var box = el("div", "empty");
    box.style.whiteSpace = "pre-wrap";
    box.textContent = text;
    return box;
  }

  // ------------------------------------------------------------ 화면에 뜨면 ack
  var ackBusy = false;

  function flushAcks() {
    if (ackBusy || !S.token || !S.items.length) return;
    var ids = [];
    for (var i = 0; i < S.items.length && ids.length < 50; i += 1) {
      var item = S.items[i];
      if (item.acked || S.acked.has(item.id)) continue;
      ids.push(item.id);
    }
    if (!ids.length) return;
    ackBusy = true;
    api("/api/muse-chat/replies-ack", { method: "POST", body: { ids: ids } })
      .then(function () {
        ids.forEach(function (id) {
          S.acked.add(id);
        });
        saveAcked();
      })
      .catch(function () {
        /* 확인 처리는 실패해도 화면에는 영향이 없다 */
      })
      .finally(function () {
        ackBusy = false;
      });
  }

  // ------------------------------------------------------------ 보내기
  function sendOffice(event) {
    event.preventDefault();
    if (S.sending) return;
    var text = els.officeInput.value.trim();
    if (!text) {
      els.officeInput.focus();
      return;
    }
    S.sending = true;
    els.officeSend.disabled = true;
    api("/api/muse-chat/send", {
      method: "POST",
      timeout: 60000,
      body: { message: text, target: S.officeTarget, meeting_turns: 1 },
    })
      .then(function () {
        els.officeInput.value = "";
        autosize(els.officeInput);
        return refresh(false);
      })
      .then(function () {
        toast("지시를 큐에 넣었어요. 답이 오면 여기 표시됩니다.", 2600);
      })
      .catch(function (error) {
        if (error && error.message !== "unauthorized") toast(error.message || "보내지 못했어요.", 5000);
      })
      .finally(function () {
        S.sending = false;
        els.officeSend.disabled = false;
      });
  }

  function sendRoom(event) {
    event.preventDefault();
    if (S.sending) return;
    var text = els.roomInput.value.trim();
    if (!text) {
      els.roomInput.focus();
      return;
    }
    var meeting = S.mode === "meeting";
    var body = meeting
      ? { message: text, topic: text, meeting_turns: S.turns }
      : { message: text, target: S.roomTarget, meeting_turns: 1 };
    S.sending = true;
    els.roomSend.disabled = true;
    api("/api/muse-chat/send", { method: "POST", timeout: 60000, body: body })
      .then(function () {
        els.roomInput.value = "";
        autosize(els.roomInput);
        return refresh(false);
      })
      .then(function () {
        toast(meeting ? "회의를 시작했어요. 첫 답부터 차례로 들어옵니다." : "질문을 보냈어요.", 2600);
      })
      .catch(function (error) {
        if (error && error.message !== "unauthorized") toast(error.message || "보내지 못했어요.", 5000);
      })
      .finally(function () {
        S.sending = false;
        els.roomSend.disabled = false;
      });
  }

  // ------------------------------------------------------------ 이벤트
  function cacheEls() {
    els.loginScreen = document.getElementById("loginScreen");
    els.loginMsg = document.getElementById("loginMsg");
    els.configWarn = document.getElementById("configWarn");
    els.gsiButton = document.getElementById("gsiButton");
    els.app = document.getElementById("app");
    els.meEmail = document.getElementById("meEmail");
    els.logoutBtn = document.getElementById("logoutBtn");
    els.tabOffice = document.getElementById("tabOffice");
    els.tabRoom = document.getElementById("tabRoom");
    els.officeCount = document.getElementById("officeCount");
    els.roomCount = document.getElementById("roomCount");
    els.panelOffice = document.getElementById("panelOffice");
    els.panelRoom = document.getElementById("panelRoom");
    els.officeList = document.getElementById("officeList");
    els.roomList = document.getElementById("roomList");
    els.officeForm = document.getElementById("officeForm");
    els.officeInput = document.getElementById("officeInput");
    els.officeSend = document.getElementById("officeSend");
    els.officeTargets = document.getElementById("officeTargets");
    els.roomForm = document.getElementById("roomForm");
    els.roomInput = document.getElementById("roomInput");
    els.roomSend = document.getElementById("roomSend");
    els.roomTargets = document.getElementById("roomTargets");
    els.modeSeg = document.getElementById("modeSeg");
    els.turnPills = document.getElementById("turnPills");
    els.undoBar = document.getElementById("undoBar");
    els.undoCount = document.getElementById("undoCount");
    els.syncNote = document.getElementById("syncNote");
    els.toast = document.getElementById("toast");
  }

  function bindChipGroup(element, attr, onChange) {
    if (!element) return;
    element.addEventListener("click", function (event) {
      var button = event.target.closest("button[data-" + attr + "]");
      if (!button) return;
      onChange(button.getAttribute("data-" + attr));
    });
  }

  function wire() {
    els.logoutBtn.addEventListener("click", function () {
      logout(false);
    });
    els.tabOffice.addEventListener("click", function () {
      setTab("office");
    });
    els.tabRoom.addEventListener("click", function () {
      setTab("room");
    });

    bindChipGroup(els.officeTargets, "target", function (value) {
      S.officeTarget = value === "muse" ? "muse" : "pickle";
      sessionStorage.setItem(K.officeTarget, S.officeTarget);
      applySelections();
    });
    bindChipGroup(els.roomTargets, "target", function (value) {
      S.roomTarget = value === "muse" ? "muse" : "pickle";
      sessionStorage.setItem(K.roomTarget, S.roomTarget);
      applySelections();
    });
    bindChipGroup(els.modeSeg, "mode", function (value) {
      S.mode = value === "meeting" ? "meeting" : "single";
      sessionStorage.setItem(K.mode, S.mode);
      applySelections();
      els.roomInput.focus();
    });
    bindChipGroup(els.turnPills, "turns", function (value) {
      var turns = Number(value);
      S.turns = [4, 6, 8].indexOf(turns) >= 0 ? turns : 4;
      sessionStorage.setItem(K.turns, String(S.turns));
      applySelections();
    });

    els.officeForm.addEventListener("submit", sendOffice);
    els.roomForm.addEventListener("submit", sendRoom);

    [els.officeInput, els.roomInput].forEach(function (textarea) {
      textarea.addEventListener("input", function () {
        autosize(textarea);
      });
      textarea.addEventListener("keydown", function (event) {
        if (event.key === "Enter" && !event.shiftKey && !event.isComposing) {
          event.preventDefault();
          if (textarea === els.officeInput) els.officeForm.requestSubmit();
          else els.roomForm.requestSubmit();
        }
      });
    });

    els.roomList.addEventListener("click", function (event) {
      var button = event.target.closest("button[data-hide]");
      if (!button) return;
      S.hidden.add(button.getAttribute("data-hide"));
      saveHidden();
      renderRoom(true);
    });

    els.undoBar.addEventListener("click", function () {
      S.hidden.clear();
      saveHidden();
      renderRoom(true);
    });

    document.addEventListener("visibilitychange", function () {
      if (document.visibilityState === "visible" && S.token) refresh(true);
    });

    window.addEventListener("beforeunload", function () {
      if (S.pollTimer) clearTimeout(S.pollTimer);
    });
  }

  // ------------------------------------------------------------ 시작
  document.addEventListener("DOMContentLoaded", function () {
    cacheEls();
    wire();
    applySelections();
    if (S.token) {
      showApp();
      refresh(false);
    } else {
      showLogin("");
    }
    if (!CONFIG_READY) {
      els.configWarn.hidden = false;
      els.loginMsg.textContent = "아직 설정이 끝나지 않아 로그인할 수 없어요.";
      els.loginMsg.className = "login-msg is-error";
    }
  });
})();
