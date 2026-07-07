/**
 * YouTube Widget v2.0 — anywidget JS Frontend
 * ============================================
 * CDN配信対応 / YouTube風UI
 *
 * 通信プロトコル:
 *   JS → model.set("request", {id, method, params}) → model.save_changes()
 *   JS ← model.on("change:response", handler)
 */

function render({ model, el }) {

  // ============================================================
  // 定数
  // ============================================================
  const RECOMMENDED_QUERIES = [
    "プログラミング 入門", "音楽 ライブ", "料理 レシピ",
    "旅行 vlog", "ゲーム 実況", "ニュース 今日",
  ];

  const COLORS = {
    bg:        "#0f0f0f",
    surface:   "#1a1a1a",
    surface2:  "#272727",
    border:    "#3a3a3a",
    red:       "#ff0000",
    redHover:  "#cc0000",
    text:      "#f1f1f1",
    textMuted: "#aaaaaa",
    textDim:   "#606060",
    searchBg:  "#121212",
    inputBg:   "#121212",
    inputBor:  "#303030",
  };

  // ============================================================
  // 状態
  // ============================================================
  const State = {
    view:           "home",        // "home" | "search" | "watch" | "channel"
    query:          "",
    page:           1,
    totalPages:     1,
    queryType:      "keyword",
    videos:         [],
    currentVideo:   null,
    relatedVideos:  [],
    subtitles:      [],
    streamUrl:      "",
    suggestions:    [],
    showSuggestions:false,
    loadingMain:    false,
    loadingMoreSearch:false,
    hasMoreSearch:  false,
    nextSearchPage: 1,
    searchSessionId:0,
    lastSearchLoadTs:0,
    searchCooldownMs:5000,
    loadingRelated: false,
    loadingMoreRelated:false,
    hasMoreRelated:  false,
    nextRelatedPage: 1,
    relatedSessionId:0,
    lastRelatedLoadTs:0,
    relatedCooldownMs:5000,
    relatedSeed:     null,
    errorMsg:       "",
    downloadStatus: "",
    videoDescription:"",
    descriptionLoading:false,
    descExpanded:   false,
    theaterMode:    false,
    channelName:    "",
    thumbnailCache: {},   // videoId → dataURL
    pendingThumbnails: new Set(),   // サムネイル取得中フラグ
    pendingRequests:{},   // reqId → {resolve, reject}
    // ── コメント ──
    commentCount:        0,     // video_info から取得した総コメント数（即時表示用）
    comments:            [],    // ロード済みコメント配列
    commentsOffset:      0,     // 次の取得開始位置
    commentsExpanded:    false, // 折りたたみ / 展開
    loadingComments:     false, // 初回ロード中
    loadingMoreComments: false, // 追加ロード中
    hasMoreComments:     true,  // さらに取得できるか
    commentsError:       "",
  };

  // ============================================================
  // anywidget 通信
  // ============================================================
  let _reqCounter = 0;
  let _subtitleAttached = false;
  let _playerSnapshot = null;
  const _colorCache = {};   // videoId → dominant color string
  let _ambientRaf   = null; // requestAnimationFrame handle (アンビエントモード)
  let _ambientCtx   = null; // アンビエントキャンバスの 2D context
  let _commentsObserver = null; // IntersectionObserver for infinite-scroll sentinel
  let _commentsObservedSentinel = null;
  let _commentsObserverLocked = false;
  let _commentsObserverUnlockTimer = null;
  let _searchObserver = null;   // IntersectionObserver for search infinite-scroll
  let _searchObservedSentinel = null;
  let _searchObserverLocked = false;
  let _searchObserverUnlockTimer = null;
  let _relatedObserver = null;  // IntersectionObserver for related infinite-scroll
  let _relatedObservedSentinel = null;
  let _relatedObserverLocked = false;
  let _relatedObserverUnlockTimer = null;
  let _keyboardBound = false;
  let _renderUiLocked = false;
  let _videoCardDelegationBound = false;

  function callBackend(method, params = {}, timeoutMs = 30000) {
    return new Promise((resolve, reject) => {
      const id = String(++_reqCounter);
      const timer = setTimeout(() => {
        delete State.pendingRequests[id];
        reject({ message: `タイムアウト: ${method}`, error_code: "ERR_TIMEOUT" });
      }, timeoutMs);

      State.pendingRequests[id] = {
        resolve: (value) => {
          clearTimeout(timer);
          resolve(value);
        },
        reject: (error) => {
          clearTimeout(timer);
          reject(error);
        },
      };
      model.set("request", { id, method, params });
      model.save_changes();
    });
  }

  model.on("change:response", () => {
    const res = model.get("response");
    if (!res || !res.id) {
      return;
    }
    const pending = State.pendingRequests[res.id];
    if (!pending) {
      return;
    }
    delete State.pendingRequests[res.id];
    if (res.status === "ok") {
      pending.resolve(res.data);
    } else {
      pending.reject({ message: res.message, error_code: res.error_code });
    }
  });

  // ============================================================
  // サムネイルキャッシュ（TTL 24h）
  // ============================================================
  function getThumbnailSrc(video) {
    if (video.thumbnail && video.thumbnail.startsWith("http")) {
      return video.thumbnail;
    }

    const cached = State.thumbnailCache[video.id];
    if (cached && cached.ts > Date.now() - 86400000) {
      return cached.url;
    }

    const videoId = video.id;

    // 重複防止: すでに取得中なら再リクエストしない
    if (!State.pendingThumbnails.has(videoId)) {
      State.pendingThumbnails.add(videoId);

      callBackend("thumbnail", { video_id: videoId })
        .then(data => {
          if (data?.data) {
            State.thumbnailCache[videoId] = {
            url: `data:${data.mime};base64,${data.data}`,
            ts:  Date.now(),
          };
            // 全体再描画せず、該当サムネイル画像のみ差し替える
            updateThumbnailImages(videoId);
          }
        })
        .catch(() => {})
        .finally(() => {
          State.pendingThumbnails.delete(videoId);
        });
    }

    return `https://img.youtube.com/vi/${video.id}/mqdefault.jpg`;
  }

  function updateThumbnailImages(videoId) {
    const cached = State.thumbnailCache[videoId];
    if (!cached) return;

    el.querySelectorAll(`.yt-thumb-img[data-id="${videoId}"]`).forEach((img) => {
      img.src = cached.url;
    });
  }

  // ============================================================
  // フォーマットヘルパー
  // ============================================================
  function fmtViews(n) {
    if (!n && n !== 0) return "";
    if (Number(n) === 0) return "LIVE";
    if (n >= 1e8) return (n / 1e8).toFixed(1) + "億回視聴";
    if (n >= 1e4) return Math.round(n / 1e4) + "万回視聴";
    return n.toLocaleString() + "回視聴";
  }

  function isVideoId(id) {
    return /^[0-9A-Za-z_-]{11}$/.test(String(id || ""));
  }

  function isVideoEntry(video) {
    return !!video && isVideoId(video.id);
  }

  function isLiveVideo(video) {
    return isVideoEntry(video) && Number(video?.view_count) === 0;
  }

  function liveBadgeHTML(compact = false) {
    const size = compact ? "11px" : "12px";
    const pad = compact ? "2px 6px" : "3px 7px";
    const offset = compact ? "3px" : "6px";
    return `<span style="position:absolute;bottom:${offset};right:${offset};background:#cc0000;color:#fff;font-size:${size};padding:${pad};border-radius:999px;font-weight:700;letter-spacing:.2px;display:inline-flex;align-items:center;gap:4px;line-height:1;"><span style="width:6px;height:6px;border-radius:50%;background:#fff;display:inline-block;"></span>LIVE</span>`;
  }

  function fmtDuration(sec) {
    if (!sec) return "";
    const h = Math.floor(sec / 3600);
    const m = Math.floor((sec % 3600) / 60);
    const s = Math.floor(sec % 60);
    if (h > 0) return `${h}:${String(m).padStart(2,"0")}:${String(s).padStart(2,"0")}`;
    return `${m}:${String(s).padStart(2,"0")}`;
  }

  function fmtDate(d) {
    if (!d || d.length < 8) return "";
    return `${d.slice(0,4)}/${d.slice(4,6)}/${d.slice(6,8)}`;
  }

  function normalizeTag(tag) {
    const raw = String(tag || "").trim();
    if (!raw) return "";
    return raw.replace(/^#+/, "").trim();
  }

  function extractVideoIdFromQuery(input) {
    const raw = String(input || "").trim();
    if (!raw) return null;

    if (/^[0-9A-Za-z_-]{11}$/.test(raw)) {
      return raw;
    }

    const fallback = raw.match(/(?:v=|youtu\.be\/|embed\/|shorts\/|live\/|\/v\/)([0-9A-Za-z_-]{11})/i);
    if (fallback) {
      return fallback[1];
    }

    try {
      const normalized = /^https?:\/\//i.test(raw) ? raw : `https://${raw}`;
      const u = new URL(normalized);
      const host = u.hostname.toLowerCase().replace(/^www\./, "");

      if (host === "youtu.be") {
        const id = (u.pathname.split("/").filter(Boolean)[0] || "").trim();
        return /^[0-9A-Za-z_-]{11}$/.test(id) ? id : null;
      }

      if (!host.endsWith("youtube.com")) {
        return null;
      }

      const vParam = (u.searchParams.get("v") || "").trim();
      if (/^[0-9A-Za-z_-]{11}$/.test(vParam)) {
        return vParam;
      }

      const segs = u.pathname.split("/").filter(Boolean);
      const markerIdx = segs.findIndex((s) => ["embed", "shorts", "live", "v"].includes(s));
      if (markerIdx >= 0 && segs[markerIdx + 1] && /^[0-9A-Za-z_-]{11}$/.test(segs[markerIdx + 1])) {
        return segs[markerIdx + 1];
      }
    } catch {
      return null;
    }

    return null;
  }

  function parseHashTagsFromDescription(text) {
    const src = String(text || "");
    const found = [];
    const re = /(^|[\s\u3000])#([^\s#]+)/g;
    let m;
    while ((m = re.exec(src)) !== null) {
      const tag = normalizeTag(m[2]);
      if (tag) found.push(tag);
    }
    return found;
  }

  function collectWatchTags(video, description) {
    const fromVideo = Array.isArray(video?.tags) ? video.tags : [];
    const fromDesc = parseHashTagsFromDescription(description);
    const merged = [...fromVideo, ...fromDesc]
      .map(normalizeTag)
      .filter(Boolean);

    const uniq = [];
    const seen = new Set();
    for (const t of merged) {
      const k = t.toLowerCase();
      if (seen.has(k)) continue;
      seen.add(k);
      uniq.push(t);
      if (uniq.length >= 12) break;
    }
    return uniq;
  }

  function parseTimestampToSeconds(ts) {
    const parts = String(ts || "").split(":").map((n) => Number(n));
    if (parts.some((n) => !Number.isFinite(n) || n < 0)) return null;
    if (parts.length === 2) {
      const [m, s] = parts;
      return (m * 60) + s;
    }
    if (parts.length === 3) {
      const [h, m, s] = parts;
      return (h * 3600) + (m * 60) + s;
    }
    return null;
  }

  function renderDescriptionWithTimestamps(text) {
    const src = String(text || "");
    const re = /\b(?:\d{1,2}:)?\d{1,2}:\d{2}\b/g;

    let html = "";
    let last = 0;
    let m;
    while ((m = re.exec(src)) !== null) {
      const ts = m[0];
      const sec = parseTimestampToSeconds(ts);
      html += esc(src.slice(last, m.index));
      if (sec !== null) {
        html += `<button class="yt-time-link" data-sec="${sec}" style="background:transparent;border:none;padding:0;margin:0;color:#3ea6ff;cursor:pointer;font-size:inherit;line-height:inherit;">${esc(ts)}</button>`;
      } else {
        html += esc(ts);
      }
      last = m.index + ts.length;
    }
    html += esc(src.slice(last));
    return html.replace(/\n/g, "<br>");
  }

  function icon(name, size = 18, color = "currentColor") {
    const icons = {
      search: `<svg viewBox="0 0 24 24" width="${size}" height="${size}" aria-hidden="true" focusable="false"><path fill="${color}" d="M15.5 14h-.79l-.28-.27a6 6 0 1 0-.71.71l.27.28v.79L20 21.49 21.49 20l-5.99-6zM10 14a4 4 0 1 1 0-8 4 4 0 0 1 0 8z"/></svg>`,
      share: `<svg viewBox="0 0 24 24" width="${size}" height="${size}" aria-hidden="true" focusable="false"><path fill="${color}" d="M15 5.63 20.66 11 15 16.37V13h-4.02c-2.26 0-4.09 1.84-4.09 4.1v1.15H5.5V17.1c0-3.04 2.46-5.5 5.48-5.5H15V5.63z"/></svg>`,
      download: `<svg viewBox="0 0 24 24" width="${size}" height="${size}" aria-hidden="true" focusable="false"><path fill="${color}" d="M17 18v1H7v-1h10zm-4-2-5-6h3V4h4v6h3l-5 6z"/></svg>`,
    };
    return icons[name] || "";
  }

  function getDownloadLabel(status = State.downloadStatus) {
    return {
      "":            "ダウンロード",
      "downloading": "ダウンロード中…",
      "done":        "完了 ✓",
      "error":       "エラー",
    }[status] || "ダウンロード";
  }

  function updateDownloadButtonOnly() {
    const btn = el.querySelector("#yt-dl-btn");
    if (!btn) return false;

    const baseBg = State.downloadStatus === "downloading" ? COLORS.surface : COLORS.surface2;
    btn.style.background = baseBg;
    btn.innerHTML = `${icon("download", 18)}<span>${getDownloadLabel()}</span>`;
    btn.onmouseover = () => { btn.style.background = COLORS.border; };
    btn.onmouseout = () => {
      btn.style.background = State.downloadStatus === "downloading" ? COLORS.surface : COLORS.surface2;
    };
    return true;
  }

  function updateDescriptionExpansionOnly() {
    const body = el.querySelector("#yt-description-body");
    if (!body) return false;

    body.style.webkitLineClamp = State.descExpanded ? "none" : "3";
    body.style.overflow = State.descExpanded ? "visible" : "hidden";

    const btn = el.querySelector("#yt-desc-toggle");
    if (btn) {
      btn.textContent = State.descExpanded ? "閉じる" : "もっと見る";
    }

    const tagBlock = el.querySelector("#yt-watch-tags");
    if (tagBlock) {
      tagBlock.style.display = State.descExpanded ? "block" : "none";
    }
    return true;
  }

  function bindWatchTimestampEvents() {
    el.querySelectorAll(".yt-time-link").forEach((btn) => {
      btn.onclick = () => {
        const sec = Number(btn.dataset.sec);
        if (!Number.isFinite(sec) || sec < 0) return;
        const video = el.querySelector("#yt-video-player");
        if (!video) return;
        try {
          const maxT = Number.isFinite(video.duration) && video.duration > 0
            ? Math.max(0, video.duration - 0.25)
            : sec;
          video.currentTime = Math.min(sec, maxT);
          video.play().catch(() => {});
        } catch {}
      };
    });
  }

  function capturePlayerSnapshot() {
    const vidEl = el.querySelector("#yt-video-player");
    if (!vidEl) return null;

    return {
      videoId: vidEl.dataset.videoId || State.currentVideo?.id || "",
      src: vidEl.currentSrc || vidEl.src || State.streamUrl || "",
      currentTime: Number.isFinite(vidEl.currentTime) ? vidEl.currentTime : 0,
      paused: !!vidEl.paused,
      playbackRate: Number.isFinite(vidEl.playbackRate) ? vidEl.playbackRate : 1,
      volume: Number.isFinite(vidEl.volume) ? vidEl.volume : 1,
      muted: !!vidEl.muted,
    };
  }

  function restorePlayerSnapshot(vidEl) {
    if (!vidEl || !_playerSnapshot) return;
    const snap = _playerSnapshot;
    _playerSnapshot = null;

    if (!snap.videoId || snap.videoId !== (State.currentVideo?.id || "")) return;

    try {
      vidEl.playbackRate = snap.playbackRate;
      vidEl.volume = snap.volume;
      vidEl.muted = snap.muted;
    } catch {}

    const seekTo = Math.max(0, snap.currentTime || 0);
    const shouldResume = !snap.paused;

    const apply = () => {
      try {
        if (seekTo > 0) {
          const maxT = Number.isFinite(vidEl.duration) && vidEl.duration > 0
            ? Math.max(0, vidEl.duration - 0.25)
            : seekTo;
          vidEl.currentTime = Math.min(seekTo, maxT);
        }
        if (shouldResume) {
          vidEl.play().catch(() => {});
        } else {
          vidEl.pause();
        }
      } catch {}
    };

    if (vidEl.readyState >= 2) apply();
    else vidEl.addEventListener("loadedmetadata", apply, { once: true });
  }

  function safeRenderUI() {
    if (_renderUiLocked) return;
    _renderUiLocked = true;
    requestAnimationFrame(() => {
      renderUI();
      _renderUiLocked = false;
    });
  }

  // ============================================================
  // アクション
  // ============================================================
  async function doSearch(query, page = 1) {
    const rawQuery = String(query || "").trim();
    const directVideoId = extractVideoIdFromQuery(rawQuery);
    if (directVideoId) {
      State.query = rawQuery;
      State.showSuggestions = false;
      await doWatch({
        id: directVideoId,
        url: `https://www.youtube.com/watch?v=${directVideoId}`,
      });
      return;
    }

    State.query            = query || "";
    State.page             = page;
    State.loadingMain      = true;
    State.loadingMoreSearch= false;
    State.errorMsg         = "";
    State.view             = "search";
    State.videos           = [];
    State.totalPages       = 1;
    State.hasMoreSearch    = false;
    State.nextSearchPage   = 1;
    State.searchSessionId += 1;
    const sessionId = State.searchSessionId;

    if (_searchObserver) { _searchObserver.disconnect(); _searchObserver = null; }
    _searchObservedSentinel = null;
    _searchObserverLocked = false;
    if (_searchObserverUnlockTimer) {
      clearTimeout(_searchObserverUnlockTimer);
      _searchObserverUnlockTimer = null;
    }
    safeRenderUI();

    if (!query.trim()) {
      const q = RECOMMENDED_QUERIES[Math.floor(Math.random() * RECOMMENDED_QUERIES.length)];
      query = q;
      State.query = q;
    }

    try {
      const data = await callBackend("search", { query, page, limit: 20 });
      if (State.searchSessionId !== sessionId || State.view !== "search") return;

      State.videos      = data.videos || [];
      State.totalPages  = data.total_pages || 1;
      State.page        = data.current_page || 1;
      State.queryType   = data.query_type || "keyword";
      State.channelName = data.channel_name || "";
      State.hasMoreSearch = State.page < State.totalPages;
      State.nextSearchPage = State.page + 1;
    } catch (e) {
      if (State.searchSessionId !== sessionId || State.view !== "search") return;
      State.errorMsg = e.message || "検索エラーが発生しました";
      State.videos = [];
    } finally {
      if (State.searchSessionId !== sessionId || State.view !== "search") return;
      State.loadingMain = false;
      safeRenderUI();
    }
  }

  async function doLoadMoreSearch() {
    if (State.view !== "search") return;
    if (State.loadingMain || State.loadingMoreSearch || !State.hasMoreSearch) return;

    const now = Date.now();
    if (now - State.lastSearchLoadTs < State.searchCooldownMs) return;

    const sessionId = State.searchSessionId;
    const page = State.nextSearchPage;
    const query = State.query;

    State.lastSearchLoadTs = now;
    State.loadingMoreSearch = true;
    const old = el.querySelector("#yt-search-loader");
    if (old) old.remove();
    const searchSentinel = el.querySelector("#yt-search-sentinel");
    if (searchSentinel) {
      const loader = document.createElement("div");
      loader.id = "yt-search-loader";
      loader.style.cssText = "margin-top:20px;display:grid;gap:16px;";
      loader.innerHTML = `
        ${searchSkeletonGridHTML(4)}
        <div style="display:flex;align-items:center;justify-content:center;gap:10px;color:${COLORS.textMuted};font-size:13px;">
          <div style="width:14px;height:14px;border:2px solid ${COLORS.border};border-top-color:${COLORS.red};border-radius:50%;animation:yt-spin .8s linear infinite;"></div>
          次の20件を読み込み中…
        </div>`;
      searchSentinel.insertAdjacentElement("beforebegin", loader);
    }

    try {
      const data = await callBackend("search", { query, page, limit: 20 });
      if (State.searchSessionId !== sessionId || State.view !== "search") return;

      const nextVideos = data.videos || [];
      const existing = new Set(State.videos.map((v) => v.id));
      State.videos = [...State.videos, ...nextVideos.filter((v) => !existing.has(v.id))];
      State.totalPages = data.total_pages || State.totalPages;
      State.page = data.current_page || page;
      State.queryType = data.query_type || State.queryType;
      State.channelName = data.channel_name || State.channelName;
      State.hasMoreSearch = State.page < State.totalPages;
      State.nextSearchPage = State.page + 1;
    } catch {
      if (State.searchSessionId !== sessionId || State.view !== "search") return;
      State.hasMoreSearch = false;
    } finally {
      if (State.searchSessionId !== sessionId || State.view !== "search") return;
      State.loadingMoreSearch = false;

      requestAnimationFrame(() => {
        const loader = el.querySelector("#yt-search-loader");
        if (loader) loader.remove();
        const grid = el.querySelector("#yt-search-grid");
        const sentinel = el.querySelector("#yt-search-sentinel");
        if (grid) {
          // 全置換を避け、新しく増えたカードだけを追記して点滅を防ぐ
          const currentRenderedCount = grid.querySelectorAll(".yt-video-card").length;
          const newVideos = State.videos
            .filter((v) => isVideoEntry(v))
            .slice(currentRenderedCount);

          if (newVideos.length > 0) {
            const tempDiv = document.createElement("div");
            tempDiv.innerHTML = newVideos.map((v) => videoCard(v)).join("");

            const frag = document.createDocumentFragment();
            while (tempDiv.firstChild) {
              frag.appendChild(tempDiv.firstChild);
            }
            grid.appendChild(frag);
          }
        }
        if (sentinel) {
          sentinel.style.display = State.hasMoreSearch ? "block" : "none";
        }
        setupSearchObserver();
      });
    }
  }

  async function doLoadMoreRelated(initial = false) {
    if (State.view !== "watch" || !State.currentVideo) return;
    if (!initial && (State.loadingRelated || State.loadingMoreRelated || !State.hasMoreRelated)) return;

    const now = Date.now();
    if (!initial && (now - State.lastRelatedLoadTs < State.relatedCooldownMs)) return;

    const seed = State.relatedSeed || {};
    const sessionId = State.relatedSessionId;
    const page = State.nextRelatedPage;
    const videoId = State.currentVideo.id;

    if (!initial) {
      State.lastRelatedLoadTs = now;
      State.loadingMoreRelated = true;
      const old = el.querySelector("#yt-related-loader");
      if (old) old.remove();
      const relatedList = el.querySelector("#yt-related-list");
      const relatedSentinel = el.querySelector("#yt-related-sentinel");
      if (relatedList && relatedSentinel) {
        const loader = document.createElement("div");
        loader.id = "yt-related-loader";
        loader.innerHTML = `
          <div style="margin-top:10px;display:grid;gap:8px;">
            ${relatedSkeletonListHTML(2)}
            <div style="display:flex;align-items:center;justify-content:center;gap:8px;color:${COLORS.textMuted};font-size:12px;">
              <div style="width:12px;height:12px;border:2px solid ${COLORS.border};border-top-color:${COLORS.red};border-radius:50%;animation:yt-spin .8s linear infinite;"></div>
              次の10件を読み込み中…
            </div>
          </div>`;
        relatedSentinel.insertAdjacentElement("beforebegin", loader);
      }
    }

    try {
      const relData = await callBackend("related_videos", {
        video_id: videoId,
        title: seed.title || "",
        channel_name: seed.channel_name || "",
        channel_id: seed.channel_id || "",
        page,
        limit: 10,
      });

      if (State.relatedSessionId !== sessionId || State.currentVideo?.id !== videoId || State.view !== "watch") return;

      const incoming = relData.videos || [];
      const existing = new Set(State.relatedVideos.map((v) => v.id));
      const merged = initial
        ? incoming
        : [...State.relatedVideos, ...incoming.filter((v) => !existing.has(v.id))];

      State.relatedVideos = merged;
      State.nextRelatedPage = (relData.current_page || page) + 1;
      State.hasMoreRelated = relData.has_more === true;
    } catch {
      if (State.relatedSessionId !== sessionId || State.currentVideo?.id !== videoId || State.view !== "watch") return;
      State.hasMoreRelated = false;
      if (initial) State.relatedVideos = [];
    } finally {
      if (State.relatedSessionId !== sessionId || State.currentVideo?.id !== videoId || State.view !== "watch") return;
      if (initial) State.loadingRelated = false;
      else State.loadingMoreRelated = false;

      if (initial) {
        const loader = el.querySelector("#yt-related-loader");
        if (loader) loader.remove();
        if (!updateRelatedOnly() && State.view !== "watch") renderUI();
      } else {
        requestAnimationFrame(() => {
          const loader = el.querySelector("#yt-related-loader");
          if (loader) loader.remove();
          const list = el.querySelector("#yt-related-list");
          const sentinel = el.querySelector("#yt-related-sentinel");
          if (list) {
            const currentRenderedCount = list.querySelectorAll(".yt-related-card").length;
            const newRelated = State.relatedVideos
              .filter((v) => isVideoEntry(v))
              .slice(currentRenderedCount);

            if (newRelated.length > 0) {
              const tempDiv = document.createElement("div");
              tempDiv.innerHTML = newRelated.map((rv) => videoCard(rv, true)).join("");

              const frag = document.createDocumentFragment();
              while (tempDiv.firstChild) {
                frag.appendChild(tempDiv.firstChild);
              }
              list.appendChild(frag);
            }
          } else if (!updateRelatedOnly()) {
            if (State.view !== "watch") renderUI();
            return;
          }
          if (sentinel) {
            sentinel.style.display = State.hasMoreRelated ? "block" : "none";
          }
          setupRelatedObserver();
        });
      }
    }
  }

  async function doWatch(video) {
    _subtitleAttached = false;
    State.currentVideo  = video;
    State.view          = "watch";
    State.streamUrl     = "";
    State.subtitles     = [];
    State.relatedVideos = [];
    State.loadingMain   = true;
    State.loadingRelated= true;
    State.loadingMoreRelated = false;
    State.hasMoreRelated = false;
    State.nextRelatedPage = 1;
    State.lastRelatedLoadTs = 0;
    State.relatedSeed = null;
    State.relatedSessionId += 1;
    State.errorMsg      = "";
    State.downloadStatus= "";
    State.videoDescription = "";
    State.descriptionLoading = true;
    State.descExpanded = false;
    _subtitleAttached   = false;
    // コメントオブザーバーを切断（前の動画のセンチネル監視を解除）
    if (_commentsObserver) { _commentsObserver.disconnect(); _commentsObserver = null; }
    _commentsObservedSentinel = null;
    _commentsObserverLocked = false;
    if (_commentsObserverUnlockTimer) {
      clearTimeout(_commentsObserverUnlockTimer);
      _commentsObserverUnlockTimer = null;
    }
    if (_relatedObserver) { _relatedObserver.disconnect(); _relatedObserver = null; }
    _relatedObservedSentinel = null;
    _relatedObserverLocked = false;
    if (_relatedObserverUnlockTimer) {
      clearTimeout(_relatedObserverUnlockTimer);
      _relatedObserverUnlockTimer = null;
    }
    // コメントを前の動画から引き継がせない
    State.commentCount        = 0;
    State.comments            = [];
    State.commentsOffset      = 0;
    State.commentsExpanded    = false;
    State.loadingComments     = true;  // doLoadComments が呼ばれる前から loading 表示
    State.loadingMoreComments = false;
    State.hasMoreComments     = true;
    State.commentsError       = "";

    if (isLiveVideo(video)) {
      State.commentCount        = 0;
      State.comments            = [];
      State.commentsOffset      = 0;
      State.commentsExpanded    = false;
      State.loadingComments     = false;
      State.loadingMoreComments = false;
      State.hasMoreComments     = false;
      State.commentsError       = "";
    }

    safeRenderUI();

    // 概要欄・メタ情報は独立取得。再生開始を待たせない。
    callBackend("video_info", { video_id: video.id }, 25000)
      .then(async (info) => {
        if (State.currentVideo?.id !== video.id || !info) return;

        let meta = info;
        if (meta.error_code) {
          try {
            const retry = await callBackend("video_info", { video_id: video.id }, 30000);
            if (State.currentVideo?.id !== video.id || !retry) return;
            meta = retry;
          } catch {
            return;
          }
        }
        if (meta.error_code) return;

        State.currentVideo = {
          ...State.currentVideo,
          title: meta.title || State.currentVideo.title || "",
          uploader: meta.channel_name || State.currentVideo.uploader || "",
          channel_id: meta.channel_id || State.currentVideo.channel_id || "",
          view_count: meta.view_count ?? State.currentVideo.view_count ?? 0,
          upload_date: meta.upload_date || State.currentVideo.upload_date || "",
          duration: meta.duration ?? State.currentVideo.duration ?? 0,
          thumbnail: meta.thumbnail || State.currentVideo.thumbnail || "",
          description: meta.description || State.currentVideo.description || "",
          tags: Array.isArray(meta.tags) ? meta.tags : (State.currentVideo.tags || []),
        };
        State.videoDescription = String(meta.description || State.currentVideo.description || "").trim();
        State.descriptionLoading = false;
        // コメント総数を video_info から取得（yt-dlp が comment_count を返した場合）
        if (meta.comment_count > 0) {
          State.commentCount = meta.comment_count;
        }
        safeRenderUI();
      })
      .catch(() => {
        State.descriptionLoading = false;
      });

    // ① stream_url を先に単独取得（独立した30秒タイムアウト）
    try {
      const streamData = await callBackend("stream_url", { video_id: video.id });
      if (streamData.url) {
        State.streamUrl = streamData.url;
      } else if (streamData.error_code) {
        State.errorMsg = streamData.error || "動画を読み込めませんでした";
      }
    } catch (e) {
      State.errorMsg = e.message || "動画の読み込みに失敗しました";
      State.descriptionLoading = false;
    } finally {
      State.loadingMain = false;
      safeRenderUI(); // ← stream_url が取れた時点で即再生開始
    }

    // ② related_videos はその後に取得（独立した30秒タイムアウト）
    // URL直遷移時は title/uploader が空のことがあるため、必要なら video_info で補完する。
    try {
      let relTitle = video.title || "";
      let relChannelName = video.uploader || "";
      let relChannelId = video.channel_id || "";

      if (!relTitle && !relChannelName) {
        try {
          const seed = await callBackend("video_info", { video_id: video.id }, 15000);
          if (seed && !seed.error_code) {
            relTitle = seed.title || relTitle;
            relChannelName = seed.channel_name || relChannelName;
            relChannelId = seed.channel_id || relChannelId;
          }
        } catch {
          // 補完に失敗しても related_videos 自体は実行する
        }
      }

      if (State.currentVideo?.id === video.id) {
        State.relatedSeed = {
          title: relTitle,
          channel_name: relChannelName,
          channel_id: relChannelId,
        };
        State.hasMoreRelated = true;
        State.nextRelatedPage = 1;
        await doLoadMoreRelated(true);
      }
    } catch (e) {
      State.relatedVideos = [];
      State.hasMoreRelated = false;
    } finally {
      if (State.currentVideo?.id === video.id && State.loadingRelated) {
        State.loadingRelated = false;
        safeRenderUI();
      }
    }

    // 字幕は後追い取得。失敗しても視聴体験をブロックしない。
    if (State.currentVideo?.id === video.id && State.streamUrl) {
      callBackend("subtitles", { video_id: video.id }, 20000)
        .then((data) => {
          if (State.currentVideo?.id !== video.id) return;
          State.subtitles = data.subtitle_data || [];
          attachSubtitleTrack();
        })
        .catch(() => {});
    }

    // コメントも後追い取得（再生・字幕・関連動画をすべてブロックしない）
    // yt-dlp は最後まで実行させ、JS 側でレース条件をガードする
    if (!isLiveVideo(video)) {
      doLoadComments(video.id);
    }
  }

  async function doSuggest(q) {
    if (!q.trim()) {
      State.suggestions = [];
      State.showSuggestions = false;
      updateSuggestOnly();
      return;
    }
    try {
      const data = await callBackend("suggestions", { query: q });
      State.suggestions     = data.suggestions || [];
      State.showSuggestions = State.suggestions.length > 0;
    } catch {
      State.suggestions     = [];
      State.showSuggestions = false;
    }
    updateSuggestOnly();
  }

  async function doDownload(video) {
    State.downloadStatus = "downloading";
    if (!updateDownloadButtonOnly()) {
      renderUI();
    }
    try {
      let downloadUrl = "";
      if (State.currentVideo?.id === video.id && /^https?:\/\//.test(State.streamUrl || "")) {
        downloadUrl = State.streamUrl;
      }

      if (!downloadUrl) {
        const streamData = await callBackend("stream_url", { video_id: video.id }, 30000);
        if (streamData?.url && /^https?:\/\//.test(streamData.url)) {
          downloadUrl = streamData.url;
          if (State.currentVideo?.id === video.id) {
            State.streamUrl = streamData.url;
          }
        }
      }

      if (!/^https?:\/\//.test(downloadUrl)) {
        throw new Error("ダウンロードURLを取得できませんでした");
      }

      const safeTitle = String(video.title || "video").replace(/[\\/:*?"<>|]+/g, "_").trim() || "video";
      const a = document.createElement("a");
      a.href = downloadUrl;
      a.download = `${safeTitle}.mp4`;
      a.target = "_blank";
      a.rel = "noopener";
      document.body.appendChild(a);
      a.click();
      a.remove();
      State.downloadStatus = "done";
    } catch {
      State.downloadStatus = "error";
    }
    if (!updateDownloadButtonOnly()) {
      renderUI();
    }
  }

  // ============================================================
  // コメント取得（ページネーション対応）
  // ============================================================
  /**
   * doLoadComments(videoId, offset)
   *
   * ■ 呼び出し方
   *   - offset=0 : doWatch から fire-and-forget（初回ロード）
   *   - offset>0 : 「次の20件」ボタンから呼び出し（追加ロード）
   *
   * ■ レース条件防止（3か所のガード）
   *   1. await 直後：動画遷移済みなら結果を捨てて return
   *   2. catch 内：エラーも同様に破棄
   *   3. finally 内：renderUI も currentVideo 確認後のみ実行（ゾンビ更新防止）
   *
   * ■ yt-dlp との関係
   *   Python 側は中断させず正常完了させる。JS が結果を捨てるだけで
   *   yt-dlp が壊れる状況は発生しない。
   */
  async function doLoadComments(videoId, offset = 0) {
    const isInitial = offset === 0;

    if (isLiveVideo(State.currentVideo)) {
      State.loadingComments = false;
      State.loadingMoreComments = false;
      State.hasMoreComments = false;
      State.comments = [];
      State.commentsError = "";
      return;
    }

    if (isInitial) {
      // 初回：State は doWatch でリセット済みなので loadingComments を確認するだけ
      State.loadingComments = true;
      if (State.currentVideo?.id === videoId) {
        updateCommentsOnly();
      }
    } else {
      State.loadingMoreComments = true;
      if (State.currentVideo?.id === videoId) {
        const sentinel = el.querySelector("#yt-comments-sentinel");
        if (sentinel) {
          sentinel.style.display = "none";
          const existingFooter = el.querySelector("#yt-comments-loading-footer");
          if (!existingFooter) {
            const temp = document.createElement("div");
            temp.innerHTML = commentLoadingFooterHTML();
            const footer = temp.firstElementChild;
            if (footer) {
              sentinel.insertAdjacentElement("afterend", footer);
            }
          }
        }
      }
    }

    try {
      const data = await callBackend("comments", {
        video_id:     videoId,
        max_comments: 20,
        offset,
      }, 90000);

      // ── ガード① ──────────────────────────────────────────────
      if (State.currentVideo?.id !== videoId) return;

      const newComments = data.comments || [];
      if (isInitial) {
        State.comments = newComments;
      } else {
        // 重複排除してから追加（id が同じものは除外）
        const existingIds = new Set(State.comments.map(c => c.id));
        State.comments = [...State.comments, ...newComments.filter(c => !existingIds.has(c.id))];
      }
      State.commentsOffset  = offset + newComments.length;
      State.hasMoreComments = data.has_more === true;
      State.commentsError   = "";

      // 取得件数が commentCount より多ければ更新（video_info で取れなかったケース）
      if (State.commentCount === 0 && State.comments.length > 0) {
        State.commentCount = State.comments.length;
      }

    } catch (e) {
      // ── ガード② ──────────────────────────────────────────────
      if (State.currentVideo?.id !== videoId) return;
      State.commentsError   = e.message || "コメントを読み込めませんでした";
      State.hasMoreComments = false;

    } finally {
      // ── ガード③ ──────────────────────────────────────────────
      if (State.currentVideo?.id === videoId) {
        if (isInitial) {
          State.loadingComments = false;
          // コメントエリアだけ外科的に更新（プレイヤーを触らない）
          if (!updateCommentsOnly()) {
            // watch 中はプレイヤー保護のためフル再描画を避ける
            if (State.view !== "watch") renderUI();
          }
        } else {
          State.loadingMoreComments = false;
          requestAnimationFrame(() => {
            el.querySelector("#yt-comments-loading-footer")?.remove();

            const list = el.querySelector("#yt-comments-list");
            if (list) {
              const currentCount = list.querySelectorAll(":scope > div").length;
              const newComments = State.comments.slice(currentCount);

              if (newComments.length > 0) {
                const tmp = document.createElement("div");
                tmp.innerHTML = newComments.map(commentCardHTML).join("");

                const frag = document.createDocumentFragment();
                while (tmp.firstChild) {
                  frag.appendChild(tmp.firstChild);
                }
                list.appendChild(frag);
              }

              const sentinel = el.querySelector("#yt-comments-sentinel");
              if (sentinel) {
                sentinel.style.display = State.hasMoreComments ? "block" : "none";
              }
              setupCommentsObserver();
            } else {
              if (!updateCommentsOnly() && State.view !== "watch") renderUI();
            }
          });
        }
      }
      // currentVideo が変わっていたら何もしない（ゾンビ更新防止）
    }
  }

  async function doShortenUrl(videoId, streamUrl = "") {
    const fallbackUrl = `https://www.youtube.com/watch?v=${videoId}`;
    let effectiveStreamUrl = streamUrl;

    // 視聴開始直後などで streamUrl が未反映の場合は共有時に再取得する
    if (!effectiveStreamUrl || !/^https?:\/\//.test(effectiveStreamUrl)) {
      try {
        const streamData = await callBackend("stream_url", { video_id: videoId }, 30000);
        if (streamData?.url && /^https?:\/\//.test(streamData.url)) {
          effectiveStreamUrl = streamData.url;
          if (State.currentVideo?.id === videoId) {
            State.streamUrl = streamData.url;
          }
        }
      } catch {
        // 取得失敗時は fallback を使う
      }
    }

    const targetUrl = (effectiveStreamUrl && /^https?:\/\//.test(effectiveStreamUrl))
      ? effectiveStreamUrl
      : fallbackUrl;
    try {
      const data = await callBackend("shorten_url", {
        url: targetUrl,
        stream_url: effectiveStreamUrl,
        video_id: videoId,
      });
      if (data.short_url) {
        navigator.clipboard.writeText(data.short_url).catch(() => {});
        showToast("URLをコピーしました: " + data.short_url);
      }
    } catch {
      navigator.clipboard.writeText(targetUrl).catch(() => {});
      showToast("URLをコピーしました");
    }
  }

  // ============================================================
  // 字幕トラック（HTML5ネイティブ表示）
  // ============================================================
  function toVttTime(sec) {
    const safe = Math.max(0, Number(sec) || 0);
    const h = Math.floor(safe / 3600);
    const m = Math.floor((safe % 3600) / 60);
    const s = Math.floor(safe % 60);
    const ms = Math.floor((safe - Math.floor(safe)) * 1000);
    return `${String(h).padStart(2, "0")}:${String(m).padStart(2, "0")}:${String(s).padStart(2, "0")}.${String(ms).padStart(3, "0")}`;
  }

  function buildVtt(subtitles) {
    const cues = formatSubtitlesForVtt(subtitles);
    if (cues.length === 0) return "";
    const vttBody = cues
      .map((c, i) => `${i + 1}\n${toVttTime(c.start)} --> ${toVttTime(c.end)}\n${c.text}\n`)
      .join("\n");
    return `WEBVTT\n\n${vttBody}`;
  }

  function stripHtmlTags(s) {
    return String(s || "").replace(/<[^>]+>/g, "");
  }

  function normalizeSubtitleText(s) {
    return stripHtmlTags(s)
      .replace(/\r/g, "")
      .replace(/\n{3,}/g, "\n\n")
      .replace(/-->/g, "→")
      .trim();
  }

  function splitSubtitleText(text, maxLine = 40, maxChunk = 80) {
    if (!text) return [];
    const chunks = [];
    let pos = 0;
    while (pos < text.length) {
      let part = text.slice(pos, pos + maxChunk);
      if (part.length > maxLine) {
        part = `${part.slice(0, maxLine)}\n${part.slice(maxLine)}`;
      }
      chunks.push(part);
      pos += maxChunk;
    }
    return chunks;
  }

  function readabilityWeight(chunk) {
    const plain = String(chunk || "").replace(/\n/g, "");
    const length = Math.max(1, plain.length);
    const punctuation = (chunk.match(/[、。,.!?！？;；:：…・]/g) || []).length;
    const separators = (chunk.match(/[ ・—-]/g) || []).length;
    const isTwoLine = chunk.includes("\n");

    let bonus = 0;
    if (isTwoLine) bonus += 0.18;
    if (punctuation > 0) bonus += 0.15;
    if (punctuation >= 3) bonus += 0.10;
    if (separators >= 2) bonus += 0.06;

    const lines = chunk.split("\n");
    const avgLineLen = lines.reduce((acc, line) => acc + line.length, 0) / Math.max(1, lines.length);
    if (avgLineLen >= 30) bonus += 0.08;

    return length * (1 + bonus);
  }

  function formatSubtitlesForVtt(subtitles) {
    if (!Array.isArray(subtitles) || subtitles.length === 0) return [];

    const sorted = [...subtitles]
      .map((s) => ({
        start: Math.max(0, Number(s.start) || 0),
        duration: Math.max(0, Number(s.duration) || 0),
        text: normalizeSubtitleText(s.text),
      }))
      .filter((s) => s.text)
      .sort((a, b) => a.start - b.start);

    const adjusted = [];
    for (let i = 0; i < sorted.length; i++) {
      const cur = sorted[i];
      let end = cur.start + cur.duration;
      const next = sorted[i + 1];
      if (next && end > next.start) {
        end = next.start;
      }
      if (end <= cur.start) continue;
      adjusted.push({ start: cur.start, end, text: cur.text });
    }

    const MIN_TOTAL_SEC = 2.0;
    const MAX_TOTAL_SEC = 12.0;
    const MIN_CHUNK_SEC = 1.3;
    const MAX_CHUNK_SEC = 7.0;
    const MIN_AFTER_SCALE_SEC = 1.0;

    const out = [];
    for (const cue of adjusted) {
      const window = cue.end - cue.start;
      if (window <= 0) continue;

      const chunks = splitSubtitleText(cue.text);
      if (chunks.length === 0) continue;

      const baseTotal = cue.text.replace(/\n/g, "").length * 0.15;
      const desiredTotal = Math.max(MIN_TOTAL_SEC, Math.min(MAX_TOTAL_SEC, baseTotal));
      const effectiveTotal = Math.min(desiredTotal, window);

      const weights = chunks.map(readabilityWeight);
      const weightSum = Math.max(1e-6, weights.reduce((a, b) => a + b, 0));

      let durations = weights.map((w) => {
        const d = effectiveTotal * (w / weightSum);
        return Math.max(MIN_CHUNK_SEC, Math.min(MAX_CHUNK_SEC, d));
      });

      let total = durations.reduce((a, b) => a + b, 0);
      if (total > window) {
        const scale = total > 0 ? (window / total) : 1;
        durations = durations.map((d) => Math.max(MIN_AFTER_SCALE_SEC, Math.min(MAX_CHUNK_SEC, d * scale)));

        let overflow = durations.reduce((a, b) => a + b, 0) - window;
        for (let i = durations.length - 1; i >= 0 && overflow > 1e-6; i--) {
          const reducible = Math.max(0, durations[i] - MIN_AFTER_SCALE_SEC);
          const delta = Math.min(reducible, overflow);
          durations[i] -= delta;
          overflow -= delta;
        }
      }

      let cursor = cue.start;
      for (let i = 0; i < chunks.length; i++) {
        if (cursor >= cue.end - 1e-6) break;
        const start = cursor;
        const end = Math.min(cue.end, start + Math.max(0, durations[i] || 0));
        if (end <= start + 1e-6) continue;
        out.push({ start, end, text: chunks[i] });
        cursor = end;
      }
    }

    return out;
  }

  function attachSubtitleTrack() {
    if (_subtitleAttached) return;

    const video = el.querySelector("#yt-video-player");
    if (!video || State.subtitles.length === 0) return;
    const vtt = buildVtt(State.subtitles);
    if (!vtt) return;

    _subtitleAttached = true;

    const track = document.createElement("track");
    track.kind = "subtitles";
    track.label = "字幕";
    track.srclang = "ja";
    track.default = true;
    track.src = `data:text/vtt;charset=utf-8,${encodeURIComponent(vtt)}`;
    video.appendChild(track);

    const showLastTrack = () => {
      try {
        const tracks = video.textTracks;
        for (let i = 0; i < tracks.length; i++) {
          tracks[i].mode = "hidden";
        }
        if (tracks.length > 0) {
          tracks[tracks.length - 1].mode = "showing";
        }
      } catch {}
    };

    showLastTrack();
    video.addEventListener("loadedmetadata", showLastTrack, { once: true });
  }

  // ============================================================
  // トースト通知
  // ============================================================
  function showToast(msg) {
    const t = el.querySelector("#yt-toast");
    if (!t) return;
    t.textContent = msg;
    t.style.opacity = "1";
    t.style.bottom  = "32px";
    setTimeout(() => { t.style.opacity = "0"; t.style.bottom = "24px"; }, 3000);
  }

  // ============================================================
  // サムネイル支配色抽出（Canvas API）
  // ============================================================
  /**
   * imgEl の平均色（RGB）を返す。
   */
  function extractDominantColor(imgEl, callback) {
    try {
      const SIZE = 20;
      const canvas = document.createElement("canvas");
      canvas.width = canvas.height = SIZE;
      const ctx = canvas.getContext("2d");
      ctx.drawImage(imgEl, 0, 0, SIZE, SIZE);
      const d = ctx.getImageData(0, 0, SIZE, SIZE).data;

      let rSum = 0;
      let gSum = 0;
      let bSum = 0;
      let count = 0;
      for (let i = 0; i < d.length; i += 4) {
        if (d[i + 3] < 24) continue;
        rSum += d[i];
        gSum += d[i + 1];
        bSum += d[i + 2];
        count += 1;
      }

      if (!count) return callback(null);

      const r = Math.round(rSum / count);
      const g = Math.round(gSum / count);
      const b2 = Math.round(bSum / count);

      callback(`rgb(${r},${g},${b2})`);
    } catch {
      callback(null);
    }
  }

  function toGlowColor(color, alpha = 0.42) {
    const m = String(color || "").match(/rgb\(\s*(\d+)\s*,\s*(\d+)\s*,\s*(\d+)\s*\)/i);
    if (!m) return `rgba(255,0,0,${alpha})`;
    const r = Math.max(0, Math.min(255, Number(m[1]) || 0));
    const g = Math.max(0, Math.min(255, Number(m[2]) || 0));
    const b = Math.max(0, Math.min(255, Number(m[3]) || 0));
    return `rgba(${r},${g},${b},${alpha})`;
  }

  function initializeThumbnailGlow() {
    el.querySelectorAll(".yt-video-card .yt-thumb-img").forEach((img) => {
      const card = img.closest(".yt-video-card");
      const videoId = img.dataset.id || card?.dataset.id || "";
      if (!card || !videoId) return;

      if (_colorCache[videoId]) {
        card.style.setProperty("--thumb-glow-shadow", toGlowColor(_colorCache[videoId], 0.42));
        card.style.setProperty("--thumb-glow-surface", toGlowColor(_colorCache[videoId], 0.2));
        return;
      }

      const applyColor = () => {
        extractDominantColor(img, (color) => {
          if (!color) return;
          _colorCache[videoId] = color;
          card.style.setProperty("--thumb-glow-shadow", toGlowColor(color, 0.42));
          card.style.setProperty("--thumb-glow-surface", toGlowColor(color, 0.2));
        });
      };

      if (img.complete && img.naturalWidth > 0) applyColor();
      else img.addEventListener("load", applyColor, { once: true });
    });
  }

  // ============================================================
  // アンビエントモード（動画再生中フレームをプレイヤー背後に投影）
  // ============================================================
  function startAmbientMode(videoEl) {
    stopAmbientMode();
    const canvasEl = el.querySelector("#yt-ambient-canvas");
    if (!canvasEl || !videoEl) return;

    canvasEl.width  = 32;
    canvasEl.height = 18;
    _ambientCtx = canvasEl.getContext("2d");
    let lastTs = 0;

    function drawFrame(ts) {
      _ambientRaf = requestAnimationFrame(drawFrame);
      if (!_ambientCtx || !videoEl) return;
      if (ts - lastTs < 100) return;
      lastTs = ts;
      // readyState >= 2 (HAVE_CURRENT_DATA) で描画可能
      if (videoEl.readyState < 2) return;
      try {
        _ambientCtx.drawImage(videoEl, 0, 0, 32, 18);
      } catch { /* tainted canvas 等は無視 */ }
    }
    _ambientRaf = requestAnimationFrame(drawFrame);
  }

  function stopAmbientMode() {
    if (_ambientRaf !== null) {
      cancelAnimationFrame(_ambientRaf);
      _ambientRaf = null;
    }
    _ambientCtx = null;
  }

  // ============================================================
  // HTML生成ヘルパー
  // ============================================================
  function videoCard(v, compact = false) {
    const thumb = getThumbnailSrc(v);
    const dur   = fmtDuration(v.duration);
    const views = fmtViews(v.view_count);
    const date  = fmtDate(v.upload_date);
    const live  = isLiveVideo(v);

    if (compact) {
      return `
        <div class="yt-related-card" data-id="${v.id}" style="
          display:flex; gap:8px; cursor:pointer; padding:8px 0;
          border-bottom:1px solid ${COLORS.border};
        ">
          <div style="position:relative;flex-shrink:0;width:120px;height:68px;border-radius:4px;overflow:hidden;background:#000;">
            <img src="${thumb}" alt="" style="width:100%;height:100%;object-fit:cover;"
              onerror="this.src='https://img.youtube.com/vi/${v.id}/mqdefault.jpg'">
            ${live ? liveBadgeHTML(true) : (dur ? `<span style="position:absolute;bottom:3px;right:3px;background:rgba(0,0,0,.85);color:#fff;font-size:11px;padding:1px 4px;border-radius:3px;">${dur}</span>` : "")}
          </div>
          <div style="flex:1;min-width:0;">
            <div style="color:${COLORS.text};font-size:13px;font-weight:600;line-height:1.3;
              display:-webkit-box;-webkit-line-clamp:2;-webkit-box-orient:vertical;overflow:hidden;">${esc(v.title)}</div>
            <div style="color:${COLORS.textMuted};font-size:12px;margin-top:4px;">${esc(v.uploader || "")}</div>
            <div style="color:${COLORS.textDim};font-size:12px;">${[views,date].filter(Boolean).join(" · ")}</div>
          </div>
        </div>`;
    }

    return `
      <div class="yt-video-card" data-id="${v.id}" style="--thumb-glow-shadow:transparent;--thumb-glow-surface:transparent;">
        <div class="yt-thumb-wrap" data-id="${v.id}" style="
          position:relative;padding-bottom:56.25%;border-radius:10px;
        ">
          <!-- クリップ層: 角丸・overflow担当 -->
          <div style="position:absolute;inset:0;border-radius:10px;overflow:hidden;background:#000;z-index:1;">
            <img class="yt-thumb-img" data-id="${v.id}" src="${thumb}" alt="" draggable="false" style="width:100%;height:100%;object-fit:cover;"
              onerror="this.src='https://img.youtube.com/vi/${v.id}/mqdefault.jpg'">
            ${live ? liveBadgeHTML(false) : (dur ? `<span style="position:absolute;bottom:6px;right:6px;background:rgba(0,0,0,.85);color:#fff;font-size:12px;padding:2px 5px;border-radius:3px;font-weight:600;">${dur}</span>` : "")}
          </div>
        </div>
        <div class="yt-video-meta" style="padding:10px 2px 8px;">
          <div style="color:${COLORS.text};font-size:14px;font-weight:600;line-height:1.35;
            display:-webkit-box;-webkit-line-clamp:2;-webkit-box-orient:vertical;overflow:hidden;margin-bottom:5px;">${esc(v.title)}</div>
          <div style="color:${COLORS.textMuted};font-size:13px;margin-bottom:3px;">${esc(v.uploader || "")}</div>
          <div style="color:${COLORS.textDim};font-size:12px;">${[views,date].filter(Boolean).join(" · ")}</div>
        </div>
      </div>`;
  }

  function esc(s) {
    return String(s || "")
      .replace(/&/g,"&amp;").replace(/</g,"&lt;").replace(/>/g,"&gt;")
      .replace(/"/g,"&quot;");
  }

  function spinner(size = 36) {
    return `<div style="display:flex;justify-content:center;align-items:center;padding:40px 0;">
      <div style="width:${size}px;height:${size}px;border:3px solid ${COLORS.border};
        border-top-color:${COLORS.red};border-radius:50%;animation:yt-spin 0.7s linear infinite;"></div>
    </div>`;
  }

  function searchSkeletonCardHTML() {
    return `
      <div style="display:grid;grid-template-rows:auto auto;gap:10px;">
        <div style="width:100%;aspect-ratio:16/9;border-radius:12px;background:linear-gradient(90deg,${COLORS.surface2},${COLORS.border},${COLORS.surface2});background-size:200% 100%;animation:yt-shimmer 1.4s ease-in-out infinite;"></div>
        <div style="display:flex;gap:10px;align-items:flex-start;">
          <div style="width:36px;height:36px;border-radius:50%;flex-shrink:0;background:linear-gradient(90deg,${COLORS.surface2},${COLORS.border},${COLORS.surface2});background-size:200% 100%;animation:yt-shimmer 1.4s ease-in-out infinite;"></div>
          <div style="display:grid;gap:8px;flex:1;min-width:0;">
            <div style="height:12px;border-radius:999px;background:linear-gradient(90deg,${COLORS.surface2},${COLORS.border},${COLORS.surface2});background-size:200% 100%;animation:yt-shimmer 1.4s ease-in-out infinite;"></div>
            <div style="height:10px;width:68%;border-radius:999px;background:linear-gradient(90deg,${COLORS.surface2},${COLORS.border},${COLORS.surface2});background-size:200% 100%;animation:yt-shimmer 1.4s ease-in-out infinite;"></div>
          </div>
        </div>
      </div>`;
  }

  function searchSkeletonGridHTML(count = 8) {
    return `
      <div style="display:grid;grid-template-columns:repeat(auto-fill,minmax(280px,1fr));gap:20px;">
        ${Array.from({ length: count }, () => searchSkeletonCardHTML()).join("")}
      </div>`;
  }

  function relatedSkeletonCardHTML() {
    return `
      <div style="display:flex;gap:8px;padding:8px 0;border-bottom:1px solid ${COLORS.border};">
        <div style="width:120px;height:68px;border-radius:6px;flex-shrink:0;background:linear-gradient(90deg,${COLORS.surface2},${COLORS.border},${COLORS.surface2});background-size:200% 100%;animation:yt-shimmer 1.4s ease-in-out infinite;"></div>
        <div style="flex:1;min-width:0;display:grid;gap:8px;padding-top:2px;">
          <div style="height:11px;border-radius:999px;background:linear-gradient(90deg,${COLORS.surface2},${COLORS.border},${COLORS.surface2});background-size:200% 100%;animation:yt-shimmer 1.4s ease-in-out infinite;"></div>
          <div style="height:10px;width:72%;border-radius:999px;background:linear-gradient(90deg,${COLORS.surface2},${COLORS.border},${COLORS.surface2});background-size:200% 100%;animation:yt-shimmer 1.4s ease-in-out infinite;"></div>
          <div style="height:10px;width:54%;border-radius:999px;background:linear-gradient(90deg,${COLORS.surface2},${COLORS.border},${COLORS.surface2});background-size:200% 100%;animation:yt-shimmer 1.4s ease-in-out infinite;"></div>
        </div>
      </div>`;
  }

  function relatedSkeletonListHTML(count = 4) {
    return `<div style="display:grid;gap:0;">${Array.from({ length: count }, () => relatedSkeletonCardHTML()).join("")}</div>`;
  }

  function buildRelatedPanelHTML() {
    if (State.loadingRelated && State.relatedVideos.length === 0) {
      return relatedSkeletonListHTML(4);
    }

    if (State.relatedVideos.length === 0) {
      return `<div style="color:${COLORS.textMuted};font-size:13px;">関連動画が見つかりませんでした</div>`;
    }

    return `
      <div id="yt-related-list">${State.relatedVideos.map((rv) => videoCard(rv, true)).join("")}</div>
      ${State.loadingMoreRelated
        ? `<div style="margin-top:10px;display:grid;gap:8px;">
            ${relatedSkeletonListHTML(2)}
            <div style="display:flex;align-items:center;justify-content:center;gap:8px;color:${COLORS.textMuted};font-size:12px;">
              <div style="width:12px;height:12px;border:2px solid ${COLORS.border};border-top-color:${COLORS.red};border-radius:50%;animation:yt-spin .8s linear infinite;"></div>
              次の10件を読み込み中…
            </div>
          </div>`
        : ""}
      ${(!State.loadingRelated && State.hasMoreRelated && !State.loadingMoreRelated)
        ? `<div id="yt-related-sentinel" style="height:1px;margin-top:6px;"></div>`
        : ""}
    `;
  }

  function buildSuggestHTML() {
    if (!State.showSuggestions || State.suggestions.length === 0) return "";
    return `
      <div id="yt-suggest-list" style="
        position:absolute;top:44px;left:0;right:48px;
        background:${COLORS.surface};border:1px solid ${COLORS.border};
        border-radius:0 0 8px 8px;z-index:200;overflow:hidden;
        box-shadow:0 4px 16px rgba(0,0,0,.5);
      ">
        ${State.suggestions.map(s => `
          <div class="yt-suggest-item" data-q="${esc(s)}" style="
            padding:10px 16px;cursor:pointer;color:${COLORS.text};
            font-size:14px;font-family:Roboto,Arial,sans-serif;
            transition:background .1s;
          " onmouseover="this.style.background='${COLORS.surface2}'"
             onmouseout="this.style.background='transparent'">
            <span style="display:inline-flex;align-items:center;gap:8px;">
              ${icon("search", 16, COLORS.textMuted)}
              <span>${esc(s)}</span>
            </span>
          </div>
        `).join("")}
      </div>`;
  }

  function bindSuggestEvents() {
    el.querySelectorAll(".yt-suggest-item").forEach(item => {
      item.addEventListener("click", () => {
        const q = item.dataset.q;
        State.query = q;
        State.showSuggestions = false;
        doSearch(q);
      });
    });
  }

  function updateSuggestOnly() {
    const container = el.querySelector("#yt-search-input")?.parentElement;
    if (!container) return;

    const existing = el.querySelector("#yt-suggest-list");
    if (existing) existing.remove();

    if (State.showSuggestions && State.suggestions.length > 0) {
      container.insertAdjacentHTML("beforeend", buildSuggestHTML());
      bindSuggestEvents();
    }
  }

  // ============================================================
  // コメント HTML ビルダー & 外科的更新
  // ============================================================

  /** コメントアバター（author_thumbnail 優先、なければ頭文字フォールバック） */
  function commentAvatar(c, size = 36) {
    if (c.author_thumbnail) {
      return `<img src="${esc(c.author_thumbnail)}" alt=""
        style="width:${size}px;height:${size}px;border-radius:50%;object-fit:cover;flex-shrink:0;"
        onerror="this.style.display='none';this.nextElementSibling.style.display='flex';">
        <div style="display:none;width:${size}px;height:${size}px;border-radius:50%;flex-shrink:0;
          background:${COLORS.surface2};border:1px solid ${COLORS.border};
          align-items:center;justify-content:center;color:${COLORS.textMuted};font-size:${Math.round(size*0.4)}px;font-weight:700;">
          ${esc((c.author||"?")[0].toUpperCase())}
        </div>`;
    }
    return `<div style="width:${size}px;height:${size}px;border-radius:50%;flex-shrink:0;
      background:${COLORS.surface2};border:1px solid ${COLORS.border};
      display:flex;align-items:center;justify-content:center;
      color:${COLORS.textMuted};font-size:${Math.round(size*0.4)}px;font-weight:700;">
      ${esc((c.author||"?")[0].toUpperCase())}
    </div>`;
  }

  /** 1件のコメントカード HTML */
  function commentCardHTML(c) {
    const dateStr = c.timestamp
      ? new Date(c.timestamp*1000).toLocaleDateString("ja-JP",{year:"numeric",month:"short",day:"numeric"})
      : "";
    return `
      <div style="display:flex;gap:12px;padding:14px 0;border-bottom:1px solid ${COLORS.border};">
        <!-- アバター -->
        <div style="display:flex;flex-shrink:0;">
          ${commentAvatar(c, 36)}
        </div>
        <!-- 本文 -->
        <div style="flex:1;min-width:0;">
          <div style="display:flex;align-items:center;gap:8px;margin-bottom:4px;flex-wrap:wrap;">
            <span style="color:${COLORS.text};font-size:13px;font-weight:500;">${esc(c.author)}</span>
            ${c.is_pinned ? `<span style="display:inline-flex;align-items:center;gap:4px;color:${COLORS.textMuted};font-size:11px;">
              <svg viewBox="0 0 24 24" width="12" height="12"><path fill="currentColor" d="M17 4v6l2 4H5l2-4V4h10zm-5 16c1.1 0 2-.9 2-2h-4c0 1.1.9 2 2 2zm5-18H7v2h10V2z"/></svg>
              固定コメント</span>` : ""}
            ${dateStr ? `<span style="color:${COLORS.textDim};font-size:12px;">${dateStr}</span>` : ""}
          </div>
          <div style="color:${COLORS.text};font-size:14px;line-height:1.6;
            white-space:pre-wrap;word-break:break-word;">${esc(c.text)}</div>
          ${c.like_count > 0 ? `
            <div style="margin-top:6px;display:inline-flex;align-items:center;gap:5px;
              color:${COLORS.textMuted};font-size:13px;">
              <svg viewBox="0 0 24 24" width="14" height="14"><path fill="currentColor"
                d="M1 21h4V9H1v12zm22-11c0-1.1-.9-2-2-2h-6.31l.95-4.57.03-.32c0-.41-.17-.79-.44-1.06L14.17 1 7.59 7.59C7.22 7.95 7 8.45 7 9v10c0 1.1.9 2 2 2h9c.83 0 1.54-.5 1.84-1.22l3.02-7.05c.09-.23.14-.47.14-.73v-2z"/></svg>
              ${c.like_count.toLocaleString()}
            </div>` : ""}
        </div>
      </div>`;
  }

  function commentSkeletonCardHTML() {
    return `
      <div style="display:flex;gap:12px;padding:14px 0;border-bottom:1px solid ${COLORS.border};opacity:.95;">
        <div style="width:36px;height:36px;border-radius:50%;flex-shrink:0;background:linear-gradient(90deg,${COLORS.surface2},${COLORS.border},${COLORS.surface2});background-size:200% 100%;animation:yt-shimmer 1.4s ease-in-out infinite;"></div>
        <div style="flex:1;min-width:0;">
          <div style="display:flex;align-items:center;gap:8px;margin-bottom:10px;flex-wrap:wrap;">
            <div style="width:120px;height:12px;border-radius:999px;background:linear-gradient(90deg,${COLORS.surface2},${COLORS.border},${COLORS.surface2});background-size:200% 100%;animation:yt-shimmer 1.4s ease-in-out infinite;"></div>
            <div style="width:64px;height:10px;border-radius:999px;background:linear-gradient(90deg,${COLORS.surface2},${COLORS.border},${COLORS.surface2});background-size:200% 100%;animation:yt-shimmer 1.4s ease-in-out infinite;"></div>
          </div>
          <div style="display:grid;gap:8px;">
            <div style="height:10px;border-radius:999px;background:linear-gradient(90deg,${COLORS.surface2},${COLORS.border},${COLORS.surface2});background-size:200% 100%;animation:yt-shimmer 1.4s ease-in-out infinite;"></div>
            <div style="height:10px;width:92%;border-radius:999px;background:linear-gradient(90deg,${COLORS.surface2},${COLORS.border},${COLORS.surface2});background-size:200% 100%;animation:yt-shimmer 1.4s ease-in-out infinite;"></div>
          </div>
        </div>
      </div>`;
  }

  function commentLoadingFooterHTML() {
    return `
      <div id="yt-comments-loading-footer" style="margin-top:10px;padding:14px 14px 6px;border-radius:14px;border:1px solid ${COLORS.border};background:${COLORS.surface2};">
        <div style="display:flex;align-items:center;justify-content:space-between;gap:12px;margin-bottom:12px;">
          <div style="display:flex;align-items:center;gap:10px;color:${COLORS.textMuted};font-size:13px;font-weight:600;">
            <div style="width:12px;height:12px;border:2px solid ${COLORS.border};border-top-color:${COLORS.red};border-radius:50%;animation:yt-spin 0.8s linear infinite;flex-shrink:0;"></div>
            次の20件を読み込み中…
          </div>
          <div style="color:${COLORS.textDim};font-size:12px;white-space:nowrap;">下まで来ました</div>
        </div>
        <div style="display:grid;gap:0;">
          ${Array.from({ length: 3 }, () => commentSkeletonCardHTML()).join("")}
        </div>
      </div>`;
  }

  /** コメントセクション全体の HTML を生成 */
  function buildCommentsHTML() {
    const totalLabel = State.commentCount > 0
      ? State.commentCount.toLocaleString() + "件"
      : (State.comments.length > 0 ? State.comments.length + "件" : "");

    // ── 折りたたみ ──────────────────────────────────────────────────────────
    if (!State.commentsExpanded) {
      const preview = State.comments[0];
      const hasPreview = !!preview;
      return `
        <div id="yt-comments-expand" style="
          background:${COLORS.surface2};border-radius:12px;
          padding:14px 16px;cursor:pointer;
          transition:background .15s;
        " onmouseover="this.style.background='#303030'"
           onmouseout="this.style.background='${COLORS.surface2}'">
          <div style="display:flex;align-items:center;justify-content:space-between;
            ${hasPreview || State.loadingComments ? "margin-bottom:12px;" : ""}">
            <span style="color:${COLORS.text};font-size:15px;font-weight:700;display:flex;align-items:center;gap:8px;">
              コメント
              ${totalLabel ? `<span style="color:${COLORS.textMuted};font-size:14px;font-weight:400;">${totalLabel}</span>` : ""}
            </span>
            <span style="color:${COLORS.textMuted};font-size:13px;">▼</span>
          </div>
          ${State.loadingComments && !hasPreview ? `
            <div style="display:flex;align-items:center;gap:8px;color:${COLORS.textMuted};font-size:13px;">
              <div style="width:13px;height:13px;border:2px solid ${COLORS.border};
                border-top-color:${COLORS.red};border-radius:50%;
                animation:yt-spin 0.7s linear infinite;flex-shrink:0;"></div>
              読み込み中…
            </div>
          ` : hasPreview ? `
            <div style="display:flex;gap:10px;pointer-events:none;">
              <div style="display:flex;flex-shrink:0;">${commentAvatar(preview, 28)}</div>
              <div style="flex:1;min-width:0;">
                <div style="color:${COLORS.textMuted};font-size:12px;font-weight:500;margin-bottom:2px;">
                  ${esc(preview.author)}
                </div>
                <div style="color:${COLORS.text};font-size:13px;
                  white-space:nowrap;overflow:hidden;text-overflow:ellipsis;">
                  ${esc(preview.text)}
                </div>
              </div>
            </div>
          ` : ""}
        </div>`;
    }

    // ── 展開 ────────────────────────────────────────────────────────────────
    const commentsBody = State.loadingComments
      ? `<div style="display:grid;gap:0;padding-top:4px;">
          ${Array.from({ length: 3 }, () => commentSkeletonCardHTML()).join("")}
        </div>`
      : State.commentsError
        ? `<div style="color:${COLORS.textMuted};font-size:13px;padding:12px 0;">${esc(State.commentsError)}</div>`
        : State.comments.length === 0
          ? `<div style="color:${COLORS.textMuted};font-size:14px;padding:12px 0;">コメントはありません</div>`
          : `<div id="yt-comments-list" style="display:grid;gap:0;">${State.comments.map(commentCardHTML).join("")}</div>
              ${State.loadingMoreComments ? commentLoadingFooterHTML() : ""}`;

    const sentinelVisible = !State.loadingComments && State.hasMoreComments && !State.loadingMoreComments;
    const sentinelOrSpinner = `<div id="yt-comments-sentinel" style="height:1px;margin-top:4px;display:${sentinelVisible ? "block" : "none"};"></div>`;

    return `
      <div>
        <!-- ヘッダー -->
        <div style="display:flex;align-items:center;justify-content:space-between;margin-bottom:16px;">
          <h3 style="color:${COLORS.text};font-size:16px;font-weight:700;margin:0;
            display:flex;align-items:center;gap:8px;">
            コメント
            ${totalLabel ? `<span style="color:${COLORS.textMuted};font-size:14px;font-weight:400;">${totalLabel}</span>` : ""}
          </h3>
          <button id="yt-comments-collapse" style="
            background:transparent;border:none;cursor:pointer;
            color:${COLORS.textMuted};font-size:13px;padding:4px 8px;border-radius:6px;
            transition:background .12s;
          " onmouseover="this.style.background='${COLORS.surface2}'"
             onmouseout="this.style.background='transparent'">▲ 閉じる</button>
        </div>
        <!-- コメント一覧 -->
        ${commentsBody}
        <!-- 無限スクロール センチネル / ローディング -->
        ${sentinelOrSpinner}
      </div>`;
  }

  /** コメントエリアのみ外科的に DOM 更新（プレイヤーに触らない）
   *  戻り値: 更新成功なら true、セクション要素が見つからなければ false
   */
  function updateCommentsOnly() {
    const section = el.querySelector("#yt-comments-section");
    if (!section) return false;

    section.innerHTML = buildCommentsHTML();
    bindCommentEvents();
    setupCommentsObserver();

    return true;
  }

  function findScrollableAncestor(node) {
    let cur = node;
    while (cur && cur !== document.body) {
      const st = window.getComputedStyle(cur);
      const y = st.overflowY || "";
      if ((y.includes("auto") || y.includes("scroll")) && cur.scrollHeight > cur.clientHeight) {
        return cur;
      }
      cur = cur.parentElement;
    }
    return null;
  }

  function withScrollPositionLocked(fn) {
    const scroller = findScrollableAncestor(el.querySelector("#yt-comments-section"))
      || findScrollableAncestor(el)
      || null;
    const beforeWindowY = window.scrollY;
    const beforeWindowX = window.scrollX;
    const beforeLocalY = scroller ? scroller.scrollTop : null;

    fn();

    requestAnimationFrame(() => {
      if (scroller && beforeLocalY !== null) {
        scroller.scrollTop = beforeLocalY;
      }
      window.scrollTo({ top: beforeWindowY, left: beforeWindowX, behavior: "auto" });
    });
  }

  function lockCommentsObserver(ms = 500) {
    _commentsObserverLocked = true;
    if (_commentsObserverUnlockTimer) {
      clearTimeout(_commentsObserverUnlockTimer);
    }
    _commentsObserverUnlockTimer = setTimeout(() => {
      _commentsObserverLocked = false;
      _commentsObserverUnlockTimer = null;
    }, ms);
  }

  function lockRelatedObserver(ms = 500) {
    _relatedObserverLocked = true;
    if (_relatedObserverUnlockTimer) {
      clearTimeout(_relatedObserverUnlockTimer);
    }
    _relatedObserverUnlockTimer = setTimeout(() => {
      _relatedObserverLocked = false;
      _relatedObserverUnlockTimer = null;
    }, ms);
  }

  function lockSearchObserver(ms = 500) {
    _searchObserverLocked = true;
    if (_searchObserverUnlockTimer) {
      clearTimeout(_searchObserverUnlockTimer);
    }
    _searchObserverUnlockTimer = setTimeout(() => {
      _searchObserverLocked = false;
      _searchObserverUnlockTimer = null;
    }, ms);
  }

  function getActiveVideoElement() {
    return el.querySelector("#yt-video-player");
  }

  function isTypingContext(target) {
    const tag = String(target?.tagName || "").toUpperCase();
    if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT") return true;
    if (tag === "BUTTON" || tag === "A") return true;
    if (target?.closest?.("button, a, [role='button']")) return true;
    if (target?.isContentEditable) return true;
    return false;
  }

  function toggleVideoPlayback() {
    const vidEl = getActiveVideoElement();
    if (!vidEl) return;
    if (vidEl.paused) vidEl.play().catch(() => {});
    else vidEl.pause();
  }

  function seekVideoBy(deltaSeconds) {
    const vidEl = getActiveVideoElement();
    if (!vidEl || !Number.isFinite(vidEl.duration)) return;
    const nextTime = Math.max(0, Math.min(vidEl.duration - 0.25, (Number.isFinite(vidEl.currentTime) ? vidEl.currentTime : 0) + deltaSeconds));
    vidEl.currentTime = nextTime;
  }

  function toggleTheaterMode() {
    if (State.view !== "watch") return;
    State.theaterMode = !State.theaterMode;
    renderUI();
  }

  function handleGlobalKeyboardShortcuts(e) {
    if (e.defaultPrevented) return;
    if (isTypingContext(e.target)) return;

    const key = e.key;
    const lower = String(key || "").toLowerCase();

    if (lower === "/") {
      e.preventDefault();
      const searchInput = el.querySelector("#yt-search-input");
      if (searchInput) {
        searchInput.focus();
        searchInput.select?.();
      }
      return;
    }

    if (lower === "escape") {
      if (State.showSuggestions) {
        e.preventDefault();
        State.showSuggestions = false;
        updateSuggestOnly();
        return;
      }
      if (State.view === "watch" && State.commentsExpanded) {
        e.preventDefault();
        State.commentsExpanded = false;
        updateCommentsOnly();
        return;
      }
      if (State.view === "watch" && State.descExpanded) {
        e.preventDefault();
        State.descExpanded = false;
        updateDescriptionExpansionOnly();
        return;
      }
      return;
    }

    if (lower === "k" || key === "ArrowUp") {
      if (State.view === "watch") {
        e.preventDefault();
        toggleVideoPlayback();
      }
      return;
    }

    if (lower === "j" || key === "ArrowLeft") {
      if (State.view === "watch") {
        e.preventDefault();
        seekVideoBy(-10);
      }
      return;
    }

    if (lower === "l" || key === "ArrowRight") {
      if (State.view === "watch") {
        e.preventDefault();
        seekVideoBy(10);
      }
      return;
    }

    if (key === " ") {
      if (State.view === "watch") {
        e.preventDefault();
        toggleVideoPlayback();
      }
      return;
    }

    if (lower === "m") {
      if (State.view === "watch") {
        e.preventDefault();
        const vidEl = getActiveVideoElement();
        if (vidEl) vidEl.muted = !vidEl.muted;
      }
      return;
    }

    if (lower === "f") {
      if (State.view === "watch") {
        e.preventDefault();
        toggleTheaterMode();
      }
      return;
    }
  }

  function updateRelatedOnly() {
    const panel = el.querySelector("#yt-related-panel");
    if (!panel) return false;
    panel.innerHTML = buildRelatedPanelHTML();
    bindVideoCardClickEvents(panel);
    setupRelatedObserver();
    return true;
  }

  function updateCommentsKeepingViewport() {
    const section = el.querySelector("#yt-comments-section");
    if (!section) return updateCommentsOnly();

    const beforeTop = section.getBoundingClientRect().top;
    const beforeY = window.scrollY;
    const ok = updateCommentsOnly();
    if (!ok) return false;

    const afterTop = section.getBoundingClientRect().top;
    const delta = afterTop - beforeTop;
    if (Math.abs(delta) > 0.5) {
      window.scrollTo({ top: beforeY + delta, behavior: "auto" });
    }
    return true;
  }

  /** コメント関連のイベントのみをバインド（bindEvents の部分集合） */
  function bindCommentEvents() {
    // 折りたたみパネルをクリックで展開（renderUI を呼ばない）
    el.querySelector("#yt-comments-expand")?.addEventListener("click", () => {
      lockCommentsObserver(700);
      State.commentsExpanded = true;
      updateCommentsOnly();
    });
    // 閉じるボタン
    el.querySelector("#yt-comments-collapse")?.addEventListener("click", (e) => {
      e.stopPropagation();
      lockCommentsObserver(700);
      State.commentsExpanded = false;
      updateCommentsOnly();
    });
  }

  /** IntersectionObserver でセンチネルを監視し、画面内に入ったら次ページを取得 */
  function setupCommentsObserver() {
    const sentinel = el.querySelector("#yt-comments-sentinel");
    if (!_commentsObserver) {
      _commentsObserver = new IntersectionObserver((entries) => {
        if (_commentsObserverLocked || State.loadingComments || State.loadingMoreComments) return;
        if (!State.currentVideo || !State.hasMoreComments) return;

        for (const entry of entries) {
          if (!entry.isIntersecting) continue;

          const currentVideoId = State.currentVideo.id;
          lockCommentsObserver(1200);
          doLoadComments(currentVideoId, State.commentsOffset)
            .finally(() => {
              lockCommentsObserver(500);
            });
          break;
        }
      }, {
        threshold: 0.1,
        rootMargin: "0px 0px",
      });
    }

    if (!sentinel || !State.currentVideo || !State.hasMoreComments) {
      if (_commentsObserver && _commentsObservedSentinel) {
        _commentsObserver.unobserve(_commentsObservedSentinel);
        _commentsObservedSentinel = null;
      }
      return;
    }

    if (_commentsObservedSentinel !== sentinel) {
      if (_commentsObservedSentinel) {
        _commentsObserver.unobserve(_commentsObservedSentinel);
      }
      lockCommentsObserver(800); // observe直後の即時発火を防ぐ
      _commentsObserver.observe(sentinel);
      _commentsObservedSentinel = sentinel;
    }
  }

  function setupSearchObserver() {
    const sentinel = el.querySelector("#yt-search-sentinel");
    if (!_searchObserver) {
      _searchObserver = new IntersectionObserver((entries) => {
        if (_searchObserverLocked || State.loadingMoreSearch || State.loadingMain || State.view !== "search") return;

        for (const entry of entries) {
          if (!entry.isIntersecting) continue;
          lockSearchObserver(1200);
          doLoadMoreSearch().finally(() => lockSearchObserver(500));
          break;
        }
      }, {
        threshold: 0.1,
        rootMargin: "0px 0px 100px 0px",
      });
    }

    if (!sentinel || State.view !== "search" || !State.hasMoreSearch) {
      if (_searchObserver && _searchObservedSentinel) {
        _searchObserver.unobserve(_searchObservedSentinel);
        _searchObservedSentinel = null;
      }
      return;
    }

    if (_searchObservedSentinel !== sentinel) {
      if (_searchObservedSentinel) {
        _searchObserver.unobserve(_searchObservedSentinel);
      }
      lockSearchObserver(800); // observe直後の即時発火を防ぐ
      _searchObserver.observe(sentinel);
      _searchObservedSentinel = sentinel;
    }
  }

  function setupRelatedObserver() {
    const sentinel = el.querySelector("#yt-related-sentinel");
    if (!_relatedObserver) {
      _relatedObserver = new IntersectionObserver((entries) => {
        if (_relatedObserverLocked) return;
        if (State.view !== "watch" || !State.currentVideo || State.loadingRelated || State.loadingMoreRelated) return;

        for (const entry of entries) {
          if (!entry.isIntersecting) continue;
          lockRelatedObserver(1200);
          doLoadMoreRelated(false).finally(() => {
            lockRelatedObserver(500);
          });
          break;
        }
      }, {
        threshold: 0.1,
        rootMargin: "0px 0px 100px 0px",
      });
    }

    if (!sentinel || State.view !== "watch" || !State.currentVideo || !State.hasMoreRelated) {
      if (_relatedObserver && _relatedObservedSentinel) {
        _relatedObserver.unobserve(_relatedObservedSentinel);
        _relatedObservedSentinel = null;
      }
      return;
    }

    if (_relatedObservedSentinel !== sentinel) {
      if (_relatedObservedSentinel) {
        _relatedObserver.unobserve(_relatedObservedSentinel);
      }
      lockRelatedObserver(800); // observe直後の即時発火を防ぐ
      _relatedObserver.observe(sentinel);
      _relatedObservedSentinel = sentinel;
    }
  }

  // ============================================================
  // メインHTML
  // ============================================================
  function renderUI() {
    // フルレンダー前にコメントオブザーバーを解除（sentinel が消えるため）
    if (_commentsObserver) { _commentsObserver.disconnect(); _commentsObserver = null; }
    _commentsObservedSentinel = null;
    _commentsObserverLocked = false;
    if (_commentsObserverUnlockTimer) {
      clearTimeout(_commentsObserverUnlockTimer);
      _commentsObserverUnlockTimer = null;
    }
    if (_searchObserver) { _searchObserver.disconnect(); _searchObserver = null; }
    _searchObservedSentinel = null;
    _searchObserverLocked = false;
    if (_searchObserverUnlockTimer) {
      clearTimeout(_searchObserverUnlockTimer);
      _searchObserverUnlockTimer = null;
    }
    if (_relatedObserver) { _relatedObserver.disconnect(); _relatedObserver = null; }
    _relatedObservedSentinel = null;
    _relatedObserverLocked = false;
    if (_relatedObserverUnlockTimer) {
      clearTimeout(_relatedObserverUnlockTimer);
      _relatedObserverUnlockTimer = null;
    }

    if (State.view === "watch") {
      _playerSnapshot = capturePlayerSnapshot();
    }

    // watch 再描画時は既存 video 要素を退避して再利用し、点滅を抑える
    let preservedVideoEl = null;
    if (State.view === "watch" && State.streamUrl) {
      const currentId = State.currentVideo?.id || "";
      const existingVideoEl = el.querySelector("#yt-video-player");
      if (existingVideoEl && (existingVideoEl.dataset.videoId || "") === currentId) {
        preservedVideoEl = existingVideoEl;
        existingVideoEl.remove();
      }
    }

    // renderUI前にフォーカス状態を保存
    const activeId = document.activeElement?.id;
    const selStart = document.activeElement?.selectionStart;
    const selEnd   = document.activeElement?.selectionEnd;

    // ─ ナビゲーションバー ─
    const navbar = `
      <div style="
        position:sticky;top:0;z-index:100;
        background:linear-gradient(180deg,#111 0%,${COLORS.bg} 100%);
        backdrop-filter:blur(8px);
        border-bottom:1px solid ${COLORS.border};
        display:flex;align-items:center;gap:12px;
        padding:8px 16px;min-height:56px;
      ">
        <!-- ロゴ -->
        <div id="yt-logo" style="cursor:pointer;display:flex;align-items:center;gap:4px;flex-shrink:0;">
          <svg width="104" height="22" viewBox="0 0 104 22" aria-hidden="true" focusable="false">
            <rect x="0" y="1" width="31" height="20" rx="6" fill="${COLORS.red}"/>
            <polygon points="12,6 12,16 21,11" fill="#fff"/>
            <text x="37" y="16" font-family="Roboto, Arial, sans-serif" font-size="16" font-weight="700" letter-spacing="-.2" fill="${COLORS.text}">YouTube</text>
          </svg>
        </div>

        <!-- 検索バー -->
        <div style="flex:1;display:flex;align-items:center;max-width:560px;margin:0 auto;position:relative;">
          <div style="display:flex;flex:1;border-radius:20px 0 0 20px;overflow:hidden;border:1px solid ${COLORS.inputBor};border-right:none;">
            <input id="yt-search-input" type="text"
              placeholder="検索"
              value="${esc(State.query)}"
              style="
                flex:1;background:${COLORS.inputBg};color:${COLORS.text};
                border:none;outline:none;padding:8px 16px;font-size:15px;
                font-family:Roboto,Arial,sans-serif;
              ">
          </div>
          <button id="yt-search-btn" style="
            background:${COLORS.surface2};color:${COLORS.text};
            border:1px solid ${COLORS.inputBor};border-radius:0 20px 20px 0;
            padding:0 20px;height:40px;cursor:pointer;font-size:18px;
            transition:background .15s;
          " onmouseover="this.style.background='${COLORS.border}'"
             onmouseout="this.style.background='${COLORS.surface2}'">
            <span style="display:inline-flex;align-items:center;justify-content:center;">${icon("search", 20)}</span>
          </button>
          <!-- サジェスト -->
          ${buildSuggestHTML()}
        </div>
      </div>`;

    // ─ ホームビュー ─
    function homeView() {
      return `
        <div style="max-width:1280px;margin:0 auto;padding:24px 16px;">
          <h2 style="color:${COLORS.textMuted};font-size:14px;margin-bottom:20px;font-weight:400;">
            キーワードを入力して検索してください
          </h2>
          <div style="display:flex;flex-wrap:wrap;gap:10px;">
            ${RECOMMENDED_QUERIES.map(q => `
              <button class="yt-chip" data-q="${esc(q)}" style="
                background:${COLORS.surface2};color:${COLORS.text};
                border:none;border-radius:20px;padding:8px 16px;
                cursor:pointer;font-size:14px;transition:background .15s;
              " onmouseover="this.style.background='${COLORS.border}'"
                 onmouseout="this.style.background='${COLORS.surface2}'">${esc(q)}</button>
            `).join("")}
          </div>
        </div>`;
    }

    // ─ 検索結果ビュー ─
    function searchView() {
      if (State.loadingMain && State.videos.length === 0) {
        return `<div style="max-width:1280px;margin:0 auto;padding:16px 16px;">${searchSkeletonGridHTML(8)}</div>`;
      }
      if (State.errorMsg) return `<div style="color:#f44;padding:32px;text-align:center;">${esc(State.errorMsg)}</div>`;
      const videos = State.videos.filter((v) => isVideoEntry(v));
      if (!videos.length) return `<div style="color:${COLORS.textMuted};padding:32px;text-align:center;">動画が見つかりませんでした</div>`;

      const label = State.queryType === "channel" && State.channelName
        ? `チャンネル: ${esc(State.channelName)}`
        : State.queryType === "hashtag"
          ? `ハッシュタグ: ${esc(State.query)}`
          : `検索結果: ${esc(State.query)}`;

      return `
        <div style="max-width:1280px;margin:0 auto;padding:16px 16px;">
          <div style="color:${COLORS.textMuted};font-size:13px;margin-bottom:16px;">${label}</div>
          <div id="yt-search-grid" style="
            display:grid;
            grid-template-columns:repeat(auto-fill,minmax(280px,1fr));
            gap:20px;
          ">
            ${videos.map(v => videoCard(v)).join("")}
          </div>
          ${State.loadingMoreSearch ? `
            <div style="margin-top:20px;display:grid;gap:16px;">
              ${searchSkeletonGridHTML(4)}
              <div style="display:flex;align-items:center;justify-content:center;gap:10px;color:${COLORS.textMuted};font-size:13px;">
                <div style="width:14px;height:14px;border:2px solid ${COLORS.border};border-top-color:${COLORS.red};border-radius:50%;animation:yt-spin .8s linear infinite;"></div>
                次の20件を読み込み中…
              </div>
            </div>
          ` : ""}
          ${(!State.loadingMain && State.hasMoreSearch && !State.loadingMoreSearch)
            ? `<div id="yt-search-sentinel" style="height:1px;margin-top:8px;"></div>`
            : ""}
        </div>`;
    }

    // ─ 視聴ビュー ─
    function watchView() {
      const v = State.currentVideo;
      if (!v) return "";

      const isLive = isLiveVideo(v);

      const streamSrc   = State.streamUrl;
      const dlLabel     = getDownloadLabel();
      const theaterMode = !!State.theaterMode;

      const description    = String(State.videoDescription || v.description || "").trim();
      const watchTags      = collectWatchTags(v, description);
      const hasDescription = description.length > 0;
      const hasLongDesc    = description.length > 200 || description.includes("\n");
      const descClamp      = State.descExpanded ? "none" : "3";
      const descBody       = State.descriptionLoading
        ? "概要欄を読み込み中…"
        : (hasDescription ? renderDescriptionWithTimestamps(description) : "概要欄はありません");

      return `
        <div style="max-width:${theaterMode?"100%":"1400px"};margin:0 auto;padding:12px 16px 32px;display:flex;gap:24px;flex-wrap:wrap;align-items:flex-start;">

          <!-- ══ メイン列 ══ -->
          <div style="flex:1;min-width:0;">

            <!-- プレイヤー -->
            <div style="position:relative;border-radius:12px;overflow:visible;margin-bottom:12px;">
              <canvas id="yt-ambient-canvas" style="
                position:absolute;inset:-28px;
                width:calc(100% + 56px);height:calc(100% + 56px);
                border-radius:12px;
                filter:blur(28px) saturate(1.3) brightness(0.6);
                opacity:0.25;z-index:0;pointer-events:none;
              "></canvas>
              <div style="position:relative;background:#000;border-radius:12px;overflow:hidden;
                box-shadow:0 4px 32px rgba(0,0,0,.9);z-index:1;">
                ${(()=>{
                  if (State.loadingMain) return spinner(48);
                  if (streamSrc) return `<video id="yt-video-player" data-video-id="${esc(v.id)}" controls preload="metadata"
                    style="width:100%;display:block;max-height:${theaterMode?"78vh":"520px"};background:#000;"></video>`;
                  if (State.errorMsg) return `<div style="display:flex;align-items:center;justify-content:center;
                    height:320px;color:#f44;font-size:15px;">${esc(State.errorMsg)}</div>`;
                  return `<div style="display:flex;align-items:center;justify-content:center;
                    height:320px;color:${COLORS.textMuted};font-size:15px;">動画を読み込み中です…</div>`;
                })()}
              </div>
            </div>

            <!-- タイトル -->
            <h1 style="color:${COLORS.text};font-size:18px;font-weight:700;margin:0 0 10px;line-height:1.4;">
              ${esc(v.title)}
            </h1>

            <!-- チャンネル行 + アクションボタン -->
            <div style="display:flex;align-items:center;flex-wrap:wrap;gap:8px;padding-bottom:12px;border-bottom:1px solid ${COLORS.border};margin-bottom:12px;">
              <!-- アバター + チャンネル名 -->
              <div style="display:flex;align-items:center;gap:10px;flex:1;min-width:0;">
                <div style="width:40px;height:40px;border-radius:50%;background:${COLORS.red};flex-shrink:0;
                  display:flex;align-items:center;justify-content:center;font-size:17px;font-weight:700;color:#fff;">
                  ${esc((v.uploader||"?")[0].toUpperCase())}
                </div>
                <div class="yt-channel-link" data-channel="${esc(v.uploader||"")}"
                  style="display:flex;flex-direction:column;cursor:pointer;min-width:0;"
                  onmouseover="this.querySelector('.yt-ch-name').style.color='${COLORS.red}'"
                  onmouseout="this.querySelector('.yt-ch-name').style.color='${COLORS.text}'">
                  <span class="yt-ch-name" style="color:${COLORS.text};font-size:14px;font-weight:600;
                    white-space:nowrap;overflow:hidden;text-overflow:ellipsis;transition:color .15s;">
                    ${esc(v.uploader||"")}
                  </span>
                </div>
              </div>

              <!-- アクションボタン群（YouTube風ピル） -->
              <div style="display:flex;align-items:center;gap:8px;flex-shrink:0;flex-wrap:wrap;">
                <!-- シェア -->
                <button id="yt-share-btn" data-id="${v.id}" style="
                  display:flex;align-items:center;gap:6px;
                  background:${COLORS.surface2};color:${COLORS.text};border:none;
                  border-radius:20px;padding:7px 14px;cursor:pointer;font-size:13px;font-weight:500;
                  transition:background .15s;
                " onmouseover="this.style.background='${COLORS.border}'"
                   onmouseout="this.style.background='${COLORS.surface2}'">
                  ${icon("share",16)} シェア
                </button>
                <!-- ダウンロード -->
                <button id="yt-dl-btn" style="
                  display:flex;align-items:center;gap:6px;
                  background:${State.downloadStatus==="downloading"?COLORS.surface:COLORS.surface2};
                  color:${COLORS.text};border:none;border-radius:20px;
                  padding:7px 14px;cursor:pointer;font-size:13px;font-weight:500;
                  transition:background .15s;
                " onmouseover="this.style.background='${COLORS.border}'"
                   onmouseout="this.style.background='${State.downloadStatus==='downloading'?COLORS.surface:COLORS.surface2}'">
                  ${icon("download",16)} ${dlLabel}
                </button>
              </div>
            </div>

            <!-- 概要欄カード（YouTube風） -->
            <div id="yt-desc-card" style="
              background:${COLORS.surface2};border-radius:12px;padding:12px 14px;
              margin-bottom:14px;cursor:pointer;
            " onclick="
              const btn=this.querySelector('#yt-desc-toggle');
              if(btn) btn.click();
            ">
              <!-- メタ行 -->
              <div style="display:flex;align-items:center;gap:8px;margin-bottom:6px;flex-wrap:wrap;">
                ${fmtViews(v.view_count) ? `<span style="color:${COLORS.text};font-size:13px;font-weight:700;">${fmtViews(v.view_count)}</span>` : ""}
                ${fmtDate(v.upload_date) ? `<span style="color:${COLORS.text};font-size:13px;font-weight:700;">${fmtDate(v.upload_date)}</span>` : ""}
              </div>
              <!-- 本文 -->
              <div id="yt-description-body" style="
                color:${COLORS.text};font-size:14px;line-height:1.5;
                white-space:pre-wrap;word-break:break-word;
                display:-webkit-box;-webkit-box-orient:vertical;
                -webkit-line-clamp:${descClamp};overflow:hidden;
              ">${descBody}</div>
              ${!State.descriptionLoading && hasDescription && hasLongDesc ? `
                <button id="yt-desc-toggle" style="
                  margin-top:8px;background:transparent;border:none;padding:0;
                  color:${COLORS.text};font-size:13px;font-weight:700;cursor:pointer;
                " onclick="event.stopPropagation();">
                  ${State.descExpanded ? "閉じる" : "もっと見る"}
                </button>
              ` : ""}
              ${watchTags.length > 0 ? `
                <div id="yt-watch-tags" style="margin-top:10px;display:${State.descExpanded?"flex":"none"};flex-wrap:wrap;gap:8px;">
                  ${watchTags.map(tag=>`
                    <button class="yt-tag-link" data-tag="${encodeURIComponent(tag)}" style="
                      background:transparent;border:none;padding:0;margin:0;
                      color:#3ea6ff;font-size:13px;cursor:pointer;
                    " onmouseover="this.style.textDecoration='underline'"
                       onmouseout="this.style.textDecoration='none'"
                       onclick="event.stopPropagation();">
                      #${esc(tag)}
                    </button>
                  `).join("")}
                </div>
              ` : ""}
            </div>

            ${!isLive ? `
              <!-- ══ コメントセクション（外科的更新ターゲット） ══ -->
              <div id="yt-comments-section">
                ${buildCommentsHTML()}
              </div>
            ` : ""}

          </div>

          <!-- ══ サイドバー ══ -->
          <div style="width:340px;flex-shrink:0;display:${theaterMode?"none":"block"};">
            <h3 style="color:${COLORS.text};font-size:14px;font-weight:600;margin:0 0 12px;">次の動画</h3>
            <div id="yt-related-panel">${buildRelatedPanelHTML()}</div>
          </div>
        </div>`;
    }
    // ─ メインコンテンツ切替 ─
    let mainContent;
    if (State.view === "home")   mainContent = homeView();
    else if (State.view === "search") mainContent = searchView();
    else if (State.view === "watch")  mainContent = watchView();
    else mainContent = homeView();

    // ─ 全体HTML ─
    el.innerHTML = `
      <style>
        @keyframes yt-spin {
          from { transform:rotate(0deg); }
          to   { transform:rotate(360deg); }
        }
        @keyframes yt-shimmer {
          0% { background-position: 200% 0; }
          100% { background-position: -200% 0; }
        }
        #yt-widget *{box-sizing:border-box;}
        #yt-widget input::placeholder{color:#717171;}
        #yt-widget video::-webkit-media-controls{background:rgba(0,0,0,.3);}
        #yt-widget ::-webkit-scrollbar{width:6px;}
        #yt-widget ::-webkit-scrollbar-track{background:${COLORS.surface};}
        #yt-widget ::-webkit-scrollbar-thumb{background:${COLORS.border};border-radius:3px;}
        #yt-widget .yt-video-card{
          cursor:pointer;
          border-radius:12px;
          background:transparent;
          border:1px solid transparent;
          padding:8px;
          transition:transform .16s ease, background .16s ease;
          user-select:none;
          -webkit-user-select:none;
        }
        #yt-widget .yt-video-card:hover{
          background:var(--thumb-glow-surface);
          border-color:transparent;
          box-shadow:0 6px 20px rgba(0,0,0,.4);
        }
        #yt-widget .yt-video-card img{
          -webkit-user-drag:none;
        }
        #yt-widget .yt-video-card .yt-thumb-wrap{
          overflow:hidden;
          transition:none;
        }
        #yt-widget .yt-video-card:hover .yt-thumb-wrap{
          box-shadow:none;
          filter:none;
        }
        #yt-video-player{
          will-change:transform;
          transform:translateZ(0);
          isolation:isolate;
        }
        #yt-comments-section,
        #yt-related-panel,
        #yt-search-grid{
          contain:layout style paint;
        }
        #yt-widget #yt-comments-section > div{
          background:${COLORS.surface};
          border:1px solid ${COLORS.border};
          border-radius:18px;
          padding:18px;
          box-shadow:0 16px 36px rgba(0,0,0,.18);
        }
        #yt-widget #yt-comments-section > div > div:last-child{
          border-bottom:none;
        }
      </style>

      <div id="yt-widget" style="
        background:${COLORS.bg};
        color:${COLORS.text};
        font-family:Roboto,Arial,sans-serif;
        min-height:600px;
        position:relative;
        border-radius:8px;
        overflow:hidden;
      ">
        ${navbar}
        <main style="min-height:500px;">
          ${mainContent}
        </main>

        <!-- トースト -->
        <div id="yt-toast" style="
          position:fixed;bottom:24px;left:50%;transform:translateX(-50%);
          background:#fff;color:#000;border-radius:6px;padding:10px 20px;
          font-size:14px;opacity:0;transition:opacity .3s,bottom .3s;
          box-shadow:0 4px 16px rgba(0,0,0,.3);z-index:1000;pointer-events:none;
          white-space:nowrap;
        "></div>
      </div>`;

    // プレイヤーアップデート（視聴画面で）
    if (State.view === "watch" && State.streamUrl) {
      let vidEl = el.querySelector("#yt-video-player");
      if (preservedVideoEl && vidEl) {
        vidEl.replaceWith(preservedVideoEl);
        vidEl = preservedVideoEl;
      }
      if (vidEl) {
        vidEl.dataset.videoId = State.currentVideo?.id || "";
        if (!vidEl.src) {
          vidEl.src = State.streamUrl;
        }
        restorePlayerSnapshot(vidEl);
        // アンビエントモード起動（src がセットされた後）
        startAmbientMode(vidEl);
      }
    } else {
      _playerSnapshot = null;
      stopAmbientMode(); // 視聴画面以外ではアンビエントを停止
    }

    bindEvents();
    if (!_keyboardBound) {
      el.addEventListener("keydown", handleGlobalKeyboardShortcuts, true);
      _keyboardBound = true;
    }
    initializeThumbnailGlow();
    if (State.view === 'watch' && !isLiveVideo(State.currentVideo)) setupCommentsObserver();
    if (State.view === 'search') setupSearchObserver();
    if (State.view === 'watch') setupRelatedObserver();

    // フォーカスとカーソル位置を復元
    if (activeId) {
      const el2 = el.querySelector(`#${activeId}`);
      if (el2) {
        el2.focus();
        if (selStart !== undefined) {
          el2.setSelectionRange(selStart, selEnd);
        }
      }
    }
  }

  // ============================================================
  // イベントバインド
  // ============================================================
  let _suggestTimer = null;

  function bindVideoCardClickEvents(scope = el) {
    if (_videoCardDelegationBound) return;
    el.addEventListener("click", (e) => {
      const card = e.target.closest(".yt-video-card, .yt-related-card");
      if (!card || !el.contains(card)) return;
      const id = card.dataset.id;
      const allVids = [...State.videos, ...State.relatedVideos];
      const video = allVids.find((v) => v.id === id) || { id };
      doWatch(video);
    });
    _videoCardDelegationBound = true;
  }

  function bindEvents() {
    // ロゴ
    el.querySelector("#yt-logo")?.addEventListener("click", () => {
      State.view  = "home";
      State.query = "";
      State.showSuggestions = false;
      renderUI();
    });

    // 検索インプット
    const inp = el.querySelector("#yt-search-input");
    inp?.addEventListener("input", (e) => {
      State.query = e.target.value;
      clearTimeout(_suggestTimer);
      _suggestTimer = setTimeout(() => doSuggest(State.query), 300);
    });
    inp?.addEventListener("keydown", (e) => {
      if (e.key === "Enter") {
        State.showSuggestions = false;
        doSearch(State.query);
      }
      if (e.key === "Escape") {
        State.showSuggestions = false;
        updateSuggestOnly();
      }
    });

    // 検索ボタン
    el.querySelector("#yt-search-btn")?.addEventListener("click", () => {
      State.showSuggestions = false;
      doSearch(State.query);
    });

    // サジェスト項目
    bindSuggestEvents();

    // 検索外クリックでサジェスト閉じる
    el.querySelector("#yt-widget")?.addEventListener("click", (e) => {
      if (!e.target.closest("#yt-suggest-list") && !e.target.closest("#yt-search-input")) {
        if (State.showSuggestions) {
          State.showSuggestions = false;
          updateSuggestOnly();
        }
      }
    });

    // おすすめチップ
    el.querySelectorAll(".yt-chip").forEach(chip => {
      chip.addEventListener("click", () => doSearch(chip.dataset.q));
    });

    // 動画カード（検索結果 / 関連）
    bindVideoCardClickEvents(el);

    // チャンネルリンク
    el.querySelectorAll(".yt-channel-link").forEach(link => {
      link.addEventListener("click", () => {
        const ch = link.dataset.channel;
        doSearch("channel:" + ch);
      });
    });

    // シェアボタン
    el.querySelector("#yt-share-btn")?.addEventListener("click", () => {
      if (State.currentVideo) doShortenUrl(State.currentVideo.id, State.streamUrl);
    });

    // ダウンロードボタン
    el.querySelector("#yt-dl-btn")?.addEventListener("click", () => {
      if (State.currentVideo && State.downloadStatus !== "downloading") {
        doDownload(State.currentVideo);
      }
    });

    // 概要欄トグル
    el.querySelector("#yt-desc-toggle")?.addEventListener("click", () => {
      State.descExpanded = !State.descExpanded;
      if (!updateDescriptionExpansionOnly()) {
        renderUI();
      }
    });

    // 概要欄タイムスタンプ
    bindWatchTimestampEvents();

    // タグクリックでハッシュタグ検索
    el.querySelectorAll(".yt-tag-link").forEach((btn) => {
      btn.addEventListener("click", () => {
        const raw = decodeURIComponent(btn.dataset.tag || "");
        const tag = normalizeTag(raw);
        if (!tag) return;
        State.showSuggestions = false;
        doSearch(`#${tag}`);
      });
    });

    // コメント：expand/collapse + IntersectionObserver（外科的更新専用）
    bindCommentEvents();

  }

  // ============================================================
  // 初期描画
  // ============================================================
  renderUI();
}

export default { render };
