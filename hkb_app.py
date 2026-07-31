# -*- coding: utf-8 -*-
"""
hkb_app.py  ―  HKB_mini アプリケーション本体
Colab で実行する場合は最初の !pip / !curl / !deno セルを別途実行してください。
"""

# ==============================================================================
# パス設定
# ここを編集することで各パスをカスタマイズできます
# ==============================================================================

# ------------------------------------------------------------------------------
# hkb_ui.html の場所を指定してください
#
# 【変更不要・CDNから自動取得】→ このままでOK
#   UI_HTML_PATH = "https://cdn.jsdelivr.net/gh/NobukiAkiyama/widget@main/hkb_ui.html"
#
# 【ローカルファイルを使う場合】→ 下のURLをパスに書き換える
#   書き方: パスを " " （ダブルクォート）で囲む
#
#   例（Google Drive）: UI_HTML_PATH = "/content/drive/MyDrive/hkb_ui.html"
#   例（Colabルート）:  UI_HTML_PATH = "/content/hkb_ui.html"
#
#   ❌ NG: UI_HTML_PATH = /content/hkb_ui.html    ← クォートなしはエラー
#   ✅ OK: UI_HTML_PATH = "/content/hkb_ui.html"  ← クォートありが正しい
# ------------------------------------------------------------------------------
UI_HTML_PATH = "https://cdn.jsdelivr.net/gh/NobukiAkiyama/widget@main/hkb_ui.html"

# ==============================================================================

import requests
import ipywidgets as widgets
import re
import random
from bs4 import BeautifulSoup
import yt_dlp
from youtube_transcript_api import YouTubeTranscriptApi, TranscriptsDisabled, NoTranscriptFound
import json
import os
import time
import hashlib
import threading
import logging
from datetime import datetime, timedelta
from collections import OrderedDict, deque
from enum import Enum
from IPython.display import HTML, display, clear_output
import base64
from base64 import b64encode
from string import Template
from typing import Dict, Any, Optional

# =============================================================================
# UI テンプレートパス設定（内部変数）
# =============================================================================

# 内部で使用するパス（冒頭の UI_HTML_PATH から自動設定される）
_UI_TEMPLATE_PATH: str = None
_ui_templates: Dict[str, str] = {}


def _initialize_ui_path() -> None:
    """冒頭の UI_HTML_PATH を _UI_TEMPLATE_PATH に反映する（内部用）"""
    global _UI_TEMPLATE_PATH
    if _UI_TEMPLATE_PATH is None:
        if UI_HTML_PATH is None:
            # デフォルト: hkb_app.py と同じフォルダの hkb_ui.html
            _UI_TEMPLATE_PATH = os.path.join(os.path.dirname(os.path.abspath(__file__)), "hkb_ui.html")
        else:
            _UI_TEMPLATE_PATH = UI_HTML_PATH


def set_ui_path(path: str) -> None:
    """
    hkb_ui.html のパスを変更する。

    Parameters
    ----------
    path : str
        hkb_ui.html のファイルパス。
        例: "/content/drive/MyDrive/hkb_ui.html"

    Notes
    -----
    start() を呼ぶ前に実行すること。
    start(ui_path=...) で直接渡す方法でも同じ効果が得られる。
    """
    global _UI_TEMPLATE_PATH, _ui_templates
    _UI_TEMPLATE_PATH = path
    _ui_templates = {}   # 再読み込みのためキャッシュをクリア
    print(f"✅ UIテンプレートパスを変更しました: {path}")


def _load_ui_templates() -> None:
    """hkb_ui.html を読み込んでセクションごとに分割する（内部用）。"""
    global _ui_templates
    if _ui_templates:
        return  # 既に読み込み済み

    _initialize_ui_path()

    print(f"📂 UIテンプレートパス: {_UI_TEMPLATE_PATH}")  # デバッグ出力

    # CDN（HTTPSから始まる場合）はrequestsでダウンロード
    if _UI_TEMPLATE_PATH.startswith("http://") or _UI_TEMPLATE_PATH.startswith("https://"):
        try:
            import requests as _requests
            print(f"🌐 CDNからダウンロード中...")
            response = _requests.get(_UI_TEMPLATE_PATH, timeout=30)
            response.raise_for_status()
            raw = response.text
            print(f"✅ CDNダウンロード完了（{len(raw)}文字）")
        except Exception as e:
            raise FileNotFoundError(
                f"\n"
                f"━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━\n"
                f" CDNから hkb_ui.html をダウンロードできませんでした\n"
                f"━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━\n"
                f" URL: {_UI_TEMPLATE_PATH}\n"
                f" エラー: {e}\n"
                f"\n"
                f" 解決方法:\n"
                f"   A) URLが正しいか確認する\n"
                f"   B) ネットワーク接続を確認する\n"
                f"   C) ローカルファイルパスに変更する\n"
                f"━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━"
            )
    else:
        # ローカルファイル
        if not os.path.exists(_UI_TEMPLATE_PATH):
            raise FileNotFoundError(
                "\n"
                "━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━\n"
                " hkb_ui.html が見つかりません\n"
                "━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━\n"
                f" 探したパス: {_UI_TEMPLATE_PATH}\n"
                "\n"
                " 解決方法:\n"
                "   A) hkb_ui.html を hkb_app.py と同じフォルダに置く\n"
                "   B) start() にパスを渡す\n"
                "        hkb_app.start('/content/drive/MyDrive/hkb_ui.html')\n"
                "   C) ファイル冒頭の UI_HTML_PATH を編集する\n"
                "        UI_HTML_PATH = '/content/hkb_ui.html'\n"
                "━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━"
            )

        with open(_UI_TEMPLATE_PATH, "r", encoding="utf-8") as f:
            raw = f.read()
        
        print(f"📄 hkb_ui.html を読み込みました（{len(raw)}文字）")  # デバッグ出力

    import re as _re
    for m in _re.finditer(
        r'<!--\s*SECTION:(\w+)\s*-->.*?<template[^>]*>(.*?)</template>',
        raw, _re.DOTALL
    ):
        _ui_templates[m.group(1)] = m.group(2).strip()
    
    print(f"🔍 抽出されたセクション: {list(_ui_templates.keys())}")  # デバッグ出力

    missing = {"player", "results", "error"} - set(_ui_templates)
    if missing:
        raise ValueError(
            f"hkb_ui.html に必要なセクションが不足しています: {missing}\n"
            "hkb_ui.html が正しいファイルか確認してください。"
        )
    print(f"✅ UIテンプレートを読み込みました: {_UI_TEMPLATE_PATH}")


def _render(section: str, **kwargs) -> str:
    """指定セクションのテンプレートに変数を埋め込んで返す。"""
    _load_ui_templates()
    return Template(_ui_templates[section]).safe_substitute(kwargs)


# =============================================================================
# ログ管理
# =============================================================================

class LogManager:
    """システムログを管理するクラス"""

    def __init__(self, max_logs=1000):
        self.max_logs = max_logs
        self.logs = deque(maxlen=max_logs)
        self.log_file = "system_logs.txt"
        logging.basicConfig(
            level=logging.INFO,
            format='%(asctime)s - %(levelname)s - %(message)s',
            handlers=[
                logging.FileHandler(self.log_file, encoding='utf-8'),
                logging.StreamHandler()
            ]
        )
        self.logger = logging.getLogger(__name__)

    def log(self, level, message, context=""):
        timestamp = datetime.now().strftime("%Y-%m-%d %H:%M:%S")
        entry = {'timestamp': timestamp, 'level': level, 'message': message, 'context': context}
        self.logs.append(entry)
        text = f"[{timestamp}] {level}: {message}"
        if context:
            text += f" (Context: {context})"
        getattr(self.logger, level.lower(), self.logger.info)(text)

    def get_recent_logs(self, count=50):
        return list(self.logs)[-count:]

    def get_error_logs(self, count=20):
        return [l for l in self.logs if l['level'] == 'ERROR'][-count:]

    def clear_logs(self):
        self.logs.clear()


log_manager = LogManager()

# =============================================================================
# キャッシュ管理
# =============================================================================

class CacheType(Enum):
    SEARCH         = "search"
    HASHTAG        = "hashtag"
    VIDEO          = "video"
    RELATED_HISTORY = "related_history"


class SimpleCacheManager:
    """シンプルなメモリ内 LRU キャッシュ（ファイル I/O なし）"""

    def __init__(self, max_size: int = 50, default_expiry_hours: int = 24):
        self.max_size = max_size
        self.default_expiry_hours = default_expiry_hours
        self._cache: OrderedDict = OrderedDict()
        self._lock = threading.Lock()

    def _make_key(self, key: str, cache_type: CacheType) -> str:
        return hashlib.md5(f"{cache_type.value}:{key}".encode()).hexdigest()

    def get(self, key: str, cache_type: CacheType) -> Optional[Any]:
        with self._lock:
            k = self._make_key(key, cache_type)
            if k not in self._cache:
                return None
            entry = self._cache[k]
            if time.time() >= entry['expiry']:
                del self._cache[k]
                return None
            self._cache.move_to_end(k)
            return entry['data']

    def set(self, key: str, data: Any, cache_type: CacheType,
            expiry_hours: Optional[int] = None) -> None:
        with self._lock:
            if expiry_hours is None:
                expiry_hours = self.default_expiry_hours
            k = self._make_key(key, cache_type)
            if len(self._cache) >= self.max_size and k not in self._cache:
                self._cache.popitem(last=False)
            self._cache[k] = {'data': data, 'expiry': time.time() + expiry_hours * 3600}
            self._cache.move_to_end(k)

    def invalidate(self, key: str, cache_type: CacheType) -> None:
        with self._lock:
            self._cache.pop(self._make_key(key, cache_type), None)

    def cleanup_expired(self) -> int:
        with self._lock:
            now = time.time()
            expired = [k for k, v in self._cache.items() if now >= v['expiry']]
            for k in expired:
                del self._cache[k]
            return len(expired)

    def get_stats(self) -> Dict[str, Any]:
        return {'memory_cache_size': len(self._cache), 'max_memory_size': self.max_size}


CACHE_DIR = "video_cache"
CACHE_SUBDIRS = {
    "search":     os.path.join(CACHE_DIR, "search"),
    "video_info": os.path.join(CACHE_DIR, "video_info"),
    "related":    os.path.join(CACHE_DIR, "related"),
    "stream":     os.path.join(CACHE_DIR, "stream"),
    "archives":   os.path.join(CACHE_DIR, "archives"),
    "thumbnails": os.path.join(CACHE_DIR, "thumbnails"),
}

cache_manager = SimpleCacheManager()

last_video_id    = None
last_video_cache = {
    "video_id": None, "video_url": None, "video_info": None,
    "related_videos": None, "channel_videos": None,
    "shortened_url": None, "subtitle_data": None,
    "stream_url": None, "stream_url_timestamp": None,
}

search_cache = {
    "query": None, "total_results": 0, "current_page": 1,
    "results_per_page": 10, "all_videos": [], "current_videos": [],
    "last_search_time": None, "cache_valid": False, "total_pages": 0,
}
hashtag_search_cache = {
    "query": None, "total_results": 0, "current_page": 1,
    "results_per_page": 10, "all_videos": [], "current_videos": [],
    "last_search_time": None, "cache_valid": False, "total_pages": 0,
}


# =============================================================================
# キャッシュディレクトリ・検索キャッシュ ユーティリティ
# =============================================================================

def initialize_cache_directories():
    os.makedirs(CACHE_DIR, exist_ok=True)
    for p in CACHE_SUBDIRS.values():
        os.makedirs(p, exist_ok=True)

def _get_cache_config(query):
    if query and query.startswith('#'):
        return hashtag_search_cache, os.path.join(CACHE_DIR, "hashtag_cache.json")
    return search_cache, os.path.join(CACHE_DIR, "search_cache.json")

def get_active_cache(query):
    return hashtag_search_cache if (query and query.startswith('#')) else search_cache

def save_video_cache_per_video(video_id, cache):
    os.makedirs(CACHE_SUBDIRS["video_info"], exist_ok=True)
    with open(os.path.join(CACHE_SUBDIRS["video_info"], f"{video_id}.json"), "w", encoding="utf-8") as f:
        json.dump(cache, f, ensure_ascii=False)

def load_video_cache_per_video(video_id):
    path = os.path.join(CACHE_SUBDIRS["video_info"], f"{video_id}.json")
    if os.path.exists(path):
        with open(path, "r", encoding="utf-8") as f:
            return json.load(f)
    return None

def save_search_cache(query):
    active_cache, cache_path = _get_cache_config(query)
    try:
        os.makedirs(CACHE_DIR, exist_ok=True)
        with open(cache_path, "w", encoding="utf-8") as f:
            json.dump(active_cache, f, ensure_ascii=False, indent=2)
    except Exception as e:
        print(f"検索キャッシュの保存に失敗しました: {e}")

def load_search_cache(query):
    active_cache, cache_path = _get_cache_config(query)
    try:
        if os.path.exists(cache_path):
            with open(cache_path, "r", encoding="utf-8") as f:
                active_cache.update(json.load(f))
            return True
    except Exception:
        pass
    return False

def clear_search_cache(query):
    active_cache, cache_path = _get_cache_config(query)
    active_cache.update({
        "query": None, "total_results": 0, "current_page": 1,
        "results_per_page": 10, "all_videos": [], "current_videos": [],
        "last_search_time": None, "cache_valid": False, "total_pages": 0,
    })
    try:
        if os.path.exists(cache_path):
            os.remove(cache_path)
    except Exception:
        pass

def is_stream_url_valid(cache_entry):
    if not cache_entry or not cache_entry.get("stream_url"):
        return False
    ts = cache_entry.get("stream_url_timestamp")
    return bool(ts) and time.time() < ts + 7200

def get_cached_stream_url(video_id):
    cached = cache_manager.get(video_id, CacheType.VIDEO)
    if cached and is_stream_url_valid(cached):
        return cached.get("stream_url")
    c = load_video_cache_per_video(video_id)
    if c and is_stream_url_valid(c):
        return c.get("stream_url")
    return None

def is_search_cache_valid(query):
    return get_active_cache(query)["cache_valid"]

def get_cached_search_results(query, page=1):
    active_cache = get_active_cache(query)
    if not is_search_cache_valid(query):
        return None, False
    rpp   = active_cache["results_per_page"]
    start = (page - 1) * rpp
    end   = start + rpp
    if start >= len(active_cache["all_videos"]):
        return [], False
    videos = active_cache["all_videos"][start:end]
    active_cache["current_page"]   = page
    active_cache["current_videos"] = videos
    return videos, end < len(active_cache["all_videos"])

def get_search_page_info():
    active_cache = get_active_cache(current_query)
    if not active_cache["cache_valid"]:
        return None
    return {
        "query": active_cache["query"],
        "current_page": active_cache["current_page"],
        "total_pages": active_cache["total_pages"],
        "total_results": active_cache["total_results"],
        "results_per_page": active_cache["results_per_page"],
        "has_more": active_cache["current_page"] < active_cache["total_pages"],
    }

def save_current_page_to_cache():
    global current_query, current_page
    active_cache = get_active_cache(current_query)
    if (current_query and current_query.strip()
            and not current_query.startswith('channel:')
            and active_cache["cache_valid"]
            and active_cache["query"] == current_query):
        active_cache["current_page"] = current_page
        save_search_cache(current_query)
        return True
    return False

def initialize_search_cache():
    try:
        load_search_cache("")
        load_search_cache("#")
    except Exception:
        pass


# =============================================================================
# サムネイル・動画情報取得
# =============================================================================

def download_thumbnail(video_id):
    os.makedirs(CACHE_SUBDIRS["thumbnails"], exist_ok=True)
    url        = f"http://img.youtube.com/vi/{video_id}/mqdefault.jpg"
    local_path = os.path.join(CACHE_SUBDIRS["thumbnails"], f"{video_id}.jpg")
    try:
        r = requests.get(url, stream=True)
        if r.status_code == 200:
            with open(local_path, 'wb') as f:
                for chunk in r.iter_content(1024):
                    f.write(chunk)
            return local_path
        return url
    except Exception as e:
        print(f"サムネイルダウンロードエラー: {e}")
        return url

def get_thumbnail_data(video_id):
    try:
        path = download_thumbnail(video_id)
        if path.startswith('http'):
            return ""
        if os.path.exists(path):
            with open(path, "rb") as f:
                return base64.b64encode(f.read()).decode('utf-8')
        return ""
    except Exception:
        return ""

def get_video_info(video_id):
    ydl_opts = {'quiet': True, 'no_warnings': True, 'extract_flat': True, 'skip_download': True}
    try:
        with yt_dlp.YoutubeDL(ydl_opts) as ydl:
            info = ydl.extract_info(f"https://www.youtube.com/watch?v={video_id}", download=False)
            if not info:
                show_ytdlp_error(f"動画情報が見つかりませんでした: {video_id}", "get_video_info")
                return None
            return {
                'title':        info.get('title', 'N/A'),
                'description':  info.get('description', 'N/A'),
                'channel_name': info.get('channel', 'N/A'),
                'view_count':   info.get('view_count', 0),
                'publish_date': info.get('upload_date', 'N/A'),
                'duration':     info.get('duration', 0),
                'tags':         info.get('tags', []),
                'thumbnail':    info.get('thumbnail', ''),
            }
    except Exception as e:
        show_ytdlp_critical_error_html(
            f"動画情報の取得に失敗しました: {e}",
            "get_video_info",
            f"https://www.youtube.com/watch?v={video_id}"
        )
        return None

def get_channel_videos(channel_id, max_results=5):
    try:
        ydl_opts = {'quiet': True, 'no_warnings': True, 'extract_flat': True, 'skip_download': True}
        with yt_dlp.YoutubeDL(ydl_opts) as ydl:
            info = ydl.extract_info(f"https://www.youtube.com/channel/{channel_id}", download=False)
            return [
                {'id': v['id'], 'title': v['title'], 'uploader': v.get('uploader', ''),
                 'view_count': v.get('view_count', 0), 'webpage_url': v['url']}
                for v in info.get('entries', [])[:max_results]
            ]
    except Exception as e:
        print(f"チャンネル動画取得エラー: {e}")
        return []

def extract_hashtags(text):
    return re.findall(r'#(\w+)', text)

# =============================================================================
# ユーティリティ
# =============================================================================

def extract_video_id(url):
    for pattern in [
        r'(?:v=|\/)([0-9A-Za-z_-]{11}).*',
        r'(?:embed\/|v\/|youtu.be\/)([0-9A-Za-z_-]{11})',
        r'(?:watch\?v=)([0-9A-Za-z_-]{11})',
    ]:
        m = re.search(pattern, url)
        if m:
            return m.group(1)
    return None

def shorten_url(long_url):
    try:
        r = requests.get(f"http://tinyurl.com/api-create.php?url={long_url}")
        return r.text if r.status_code == 200 else long_url
    except Exception:
        return long_url

def sanitize_filename(filename):
    return re.sub(r'[<>:"/\\|?*]', '', filename)

def format_view_count(view_count):
    if view_count is None or view_count == 0:
        return "🔴 LIVE"
    elif view_count >= 100_000_000:
        return f"{view_count // 100_000_000}億回"
    elif view_count >= 10_000:
        return f"{view_count // 10_000}万回"
    elif view_count >= 1_000:
        return f"{view_count // 1_000}千回"
    return f"{view_count}回"


# =============================================================================
# チャンネル・検索
# =============================================================================

def extract_channel_info_from_url(channel_url):
    ydl_opts = {'quiet': True, 'no_warnings': True, 'extract_flat': True,
                'skip_download': True, 'playlistend': 5, 'socket_timeout': 10}
    try:
        with yt_dlp.YoutubeDL(ydl_opts) as ydl:
            info = ydl.extract_info(channel_url, download=False)
            if info:
                name = info.get('uploader', '').strip()
                if name:
                    return name
    except Exception as e:
        log_manager.log("ERROR", f"チャンネルURL解析エラー: {e}", "extract_channel_info_from_url")
    return None

def search_channel_videos(channel_name_or_url, limit=50):
    ydl_opts = {'quiet': True, 'no_warnings': True, 'extract_flat': True, 'playlistend': limit}
    try:
        with yt_dlp.YoutubeDL(ydl_opts) as ydl:
            if not channel_name_or_url.startswith('http'):
                info = ydl.extract_info(f"ytsearch1:{channel_name_or_url} channel", download=False)
                if info and info.get('entries'):
                    uploader_id = info['entries'][0].get('uploader_id', '')
                    channel_url = f"https://www.youtube.com/channel/{uploader_id}" if uploader_id else None
                    if not channel_url:
                        return search_videos_by_channel_name(channel_name_or_url, limit)
                else:
                    return [], False
            else:
                channel_url = channel_name_or_url

            channel_info = ydl.extract_info(f"{channel_url}/videos", download=False)
            videos = []
            if channel_info and 'entries' in channel_info:
                for entry in channel_info['entries']:
                    if entry and entry.get('id'):
                        videos.append({
                            'id': entry['id'], 'title': entry.get('title', ''),
                            'uploader': entry.get('uploader', channel_name_or_url),
                            'view_count': entry.get('view_count'),
                            'url': f"https://www.youtube.com/watch?v={entry['id']}",
                        })
                        if len(videos) >= limit:
                            break
            return videos, False
    except Exception as e:
        log_manager.log("ERROR", f"チャンネル検索エラー: {e}", "search_channel_videos")
        return search_videos_by_channel_name(channel_name_or_url, limit)

def search_videos_by_channel_name(channel_name, limit=50):
    try:
        ydl_opts = {'quiet': True, 'no_warnings': True, 'extract_flat': True}
        videos = []
        with yt_dlp.YoutubeDL(ydl_opts) as ydl:
            info = ydl.extract_info(f"ytsearch{limit}:{channel_name}", download=False)
            if info and 'entries' in info:
                for entry in info['entries']:
                    if entry and entry.get('id'):
                        uploader = entry.get('uploader', '')
                        if channel_name.lower() in uploader.lower() or uploader.lower() in channel_name.lower():
                            videos.append({
                                'id': entry['id'], 'title': entry.get('title', ''),
                                'uploader': uploader, 'view_count': entry.get('view_count'),
                                'url': f"https://www.youtube.com/watch?v={entry['id']}",
                            })
                            if len(videos) >= limit:
                                break
        return videos, False
    except Exception as e:
        log_manager.log("ERROR", f"フォールバック検索エラー: {e}", "search_videos_by_channel_name")
        return [], False

def search_videos(query, start=0, limit=50, use_cache=True, is_related_search=False):
    active_cache = get_active_cache(query)
    if not is_related_search:
        invalidate_all_related_history_on_search()
    if use_cache and not is_related_search:
        clear_search_cache(query)
    if use_cache and is_search_cache_valid(query) and not is_related_search:
        cached, has_more = get_cached_search_results(query, start // limit + 1)
        if cached is not None:
            active_cache["current_page"]   = start // limit + 1
            active_cache["current_videos"] = cached
            return cached, has_more

    ydl_opts = {
        'quiet': True, 'extract_flat': True,
        'force_generic_extractor': True, 'no_warnings': True,
        'playliststart': start + 1, 'playlistend': start + limit,
    }
    try:
        with yt_dlp.YoutubeDL(ydl_opts) as ydl:
            results = ydl.extract_info(f"ytsearch{limit}:{query}", download=False)
            if not results or 'entries' not in results:
                return [], False
            videos = results['entries'] or []
            if use_cache and not is_related_search and not (query.startswith('#') or query.startswith('channel:')):
                page_size   = 10
                total_pages = (len(videos) + page_size - 1) // page_size
                active_cache.update({
                    "query": query, "total_results": len(videos),
                    "current_page": 1, "results_per_page": page_size,
                    "all_videos": videos, "current_videos": videos[:page_size],
                    "last_search_time": datetime.now().isoformat(),
                    "cache_valid": True, "total_pages": total_pages,
                })
                save_search_cache(query)
            return videos, len(videos) == limit
    except Exception as e:
        print(f"検索エラー: {e}")
        return [], False


# =============================================================================
# ストリームURL・字幕取得
# =============================================================================

def get_cookies(url):
    session = requests.Session()
    session.headers.update({'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36'})
    session.get(url)
    return session.cookies

def get_stream_url_and_subtitles(video_url):
    cookies  = get_cookies(video_url)
    ydl_opts = {
        'format': 'best[language=ja]/best[ext=mp4]/best',
        'noplaylist': True, 'skip_download': True,
        'writesubtitles': True, 'writeautomaticsub': True,
        'subtitleslangs': ['ja'], 'subtitlesformat': 'json3',
        'http_headers': {'User-Agent': 'Mozilla/5.0'},
        'cookiejar': cookies,
    }
    stream_url = None
    info       = None
    try:
        with yt_dlp.YoutubeDL(ydl_opts) as ydl:
            try:
                info = ydl.extract_info(video_url, download=False)
                if not info:
                    show_ytdlp_error("動画情報の取得に失敗しました", "動画情報抽出")
                    return None, []
                formats   = info.get('formats', [])
                ja_fmts   = [f for f in formats if f.get('language') == 'ja']
                if ja_fmts:
                    best = max(ja_fmts, key=lambda x: x.get('quality', 0))
                    opts2 = {**ydl_opts, 'format': best['format_id']}
                    with yt_dlp.YoutubeDL(opts2) as ydl2:
                        info = ydl2.extract_info(video_url, download=False)
                        stream_url = info.get('url') if info else None
                else:
                    stream_url = info.get('url')
                if not stream_url:
                    show_ytdlp_error("ストリームURLが見つかりません", "ストリームURL取得")
                    return None, []
            except Exception as e:
                show_ytdlp_error(f"ストリームURL取得エラー: {e}", "get_stream_url_and_subtitles")
                try:
                    opts3 = {**ydl_opts, 'format': 'best[ext=mp4]/best'}
                    with yt_dlp.YoutubeDL(opts3) as ydl3:
                        info = ydl3.extract_info(video_url, download=False)
                        stream_url = info.get('url') if info else None
                        if not stream_url:
                            return None, []
                except Exception as e2:
                    show_ytdlp_critical_error_html(str(e2), "代替フォーマット処理", video_url)
                    return None, []
    except Exception as e:
        show_ytdlp_critical_error_html(str(e), "get_stream_url_and_subtitles", video_url)
        return None, []

    subtitle_data = []
    if info:
        try:
            subs = info.get('subtitles', {}).get('ja', []) or info.get('automatic_captions', {}).get('ja', [])
            for sub in subs:
                if sub.get('ext') == 'json3' and 'url' in sub:
                    try:
                        r = requests.get(sub['url'], timeout=10)
                        if r.status_code == 200:
                            events = []
                            for ev in r.json().get('events', []):
                                if 'segs' in ev and ev.get('segs'):
                                    parts = []
                                    for seg in ev['segs']:
                                        t = seg.get('utf8', '')
                                        c = seg.get('sc', {}).get('fc', {}).get('rgb')
                                        bc = seg.get('sc', {}).get('bc', {}).get('rgb')
                                        if c or bc:
                                            styles = []
                                            if c:  styles.append(f'color:#{c:06x}')
                                            if bc: styles.append(f'background-color:#{bc:06x}')
                                            t = f'<span style="{";".join(styles)}">{t}</span>'
                                        parts.append(t)
                                    text = ''.join(parts).strip()
                                    if text:
                                        events.append({
                                            'text': text,
                                            'start': ev.get('tStartMs', 0) / 1000.0,
                                            'duration': ev.get('dDurationMs', 0) / 1000.0,
                                            'start_ms': ev.get('tStartMs', 0),
                                        })
                            events.sort(key=lambda x: x['start'])
                            subtitle_data = events
                            print(f"字幕データを取得しました: {len(subtitle_data)}件")
                            break
                    except Exception as e:
                        show_ytdlp_error(f"字幕取得エラー: {e}", "字幕データ取得")
        except Exception as e:
            show_ytdlp_error(f"字幕処理エラー: {e}", "字幕データ処理")

    return stream_url, subtitle_data


# =============================================================================
# 字幕・テキスト処理
# =============================================================================

def process_description_text(text):
    """説明文のハッシュタグとタイムスタンプをクリック可能にする"""
    text = text.replace('\n', '<br>').replace('\t', '&nbsp;&nbsp;&nbsp;&nbsp;')
    text = re.sub(r'#(\w+)', r'<span class="clickable-hashtag" data-hashtag="\1">#\1</span>', text)

    def replace_timestamp(match):
        h, m, s = match.group(1), match.group(2), match.group(3)
        ts = match.group(0)
        if s:
            return f'<span class="clickable-timestamp" data-hours="{h}" data-minutes="{m}" data-seconds="{s}">{ts}</span>'
        return f'<span class="clickable-timestamp" data-hours="0" data-minutes="{h}" data-seconds="{m}">{ts}</span>'

    text = re.sub(r'(\d{1,2}):(\d{2})(?::(\d{2}))?', replace_timestamp, text)
    return text

def parse_timestamp_to_seconds(hours, minutes, seconds=None):
    total = int(hours) * 3600 + int(minutes) * 60
    if seconds:
        total += int(seconds)
    return total

def format_time_for_vtt(seconds):
    if seconds < 0:
        seconds = 0
    h = int(seconds // 3600)
    m = int((seconds % 3600) // 60)
    s = seconds % 60
    return f"{h:02d}:{m:02d}:{s:06.3f}"

def convert_html_to_vtt_style(html_text):
    def replace_color_span(match):
        style, text = match.group(1), match.group(2)
        cm  = re.search(r'color:\s*#([0-9a-fA-F]{6})', style)
        bgm = re.search(r'background-color:\s*#([0-9a-fA-F]{6})', style)
        prefix = ""
        if cm:  prefix += f"<c.{cm.group(1)}>"
        if bgm: prefix += f"<bg_{bgm.group(1)}>"
        return f"{prefix}{text}</c>" if prefix else text
    text = re.sub(r'<span style="([^"]+)">([^<]+)</span>', replace_color_span, html_text)
    return re.sub(r'<[^>]+>', '', text)

def create_vtt_from_subtitles(subtitle_data):
    """字幕データを Base64 エンコードした WebVTT 文字列に変換"""
    if not subtitle_data:
        return ""

    vtt = "WEBVTT\n\n"
    adjusted = []
    for i, sub in enumerate(subtitle_data):
        start = max(0.0, float(sub.get('start', 0)))
        end   = start + max(0.0, float(sub.get('duration', 0)))
        if i + 1 < len(subtitle_data):
            end = min(end, max(0.0, float(subtitle_data[i + 1].get('start', 0))))
        if end > start:
            adjusted.append({'start': start, 'end': end, 'text': sub.get('text', '').strip()})

    idx = 0
    for sub in adjusted:
        text = re.sub(r'<[^>]+>', '', sub['text'])
        if not text:
            continue
        idx += 1
        vtt += f"{idx}\n{format_time_for_vtt(sub['start'])} --> {format_time_for_vtt(sub['end'])}\n{text}\n\n"

    return base64.b64encode(vtt.encode('utf-8')).decode('utf-8')

# =============================================================================
# サジェスト
# =============================================================================

def get_suggestions(query):
    try:
        from google.colab import output as _output
        url = f"http://suggestqueries.google.com/complete/search?client=firefox&ds=yt&q={query}"
        suggestions = requests.get(url).json()[1]
        _output.eval_js(f'displaySuggestions({suggestions})')
    except Exception:
        pass

def get_related_words(query):
    try:
        url = f"http://suggestqueries.google.com/complete/search?client=firefox&ds=yt&q={query}"
        return requests.get(url).json()[1][:5]
    except Exception:
        return []


# =============================================================================
# エラーハンドリング
# =============================================================================

def is_bot_confirmation_error(error_message):
    keywords = [
        "Sign in to confirm you're not a bot",
        "cookies-from-browser", "cookies for the authentication",
        "yt-dlp/wiki/FAQ#how-do-i-pass-cookies",
        "yt-dlp/wiki/Extractors#exporting-youtube-cookies",
    ]
    return any(k in error_message for k in keywords)

def show_ytdlp_error(error_message, error_context=""):
    import traceback
    log_manager.log("ERROR", error_message, error_context)
    print(f"🚨 yt-dlpエラー: {error_message}\n   文脈: {error_context}")
    print(traceback.format_exc())

def show_ytdlp_critical_error_html(error_message, error_context, video_url=""):
    import traceback
    log_manager.log("ERROR", f"CRITICAL: {error_message}", error_context)
    print(f"🚨 重大なエラー発生: {error_message}\n   文脈: {error_context}")

    error_code = hashlib.md5(f"{time.time()}_{error_message}".encode()).hexdigest()[:8].upper()
    recent_logs = log_manager.get_recent_logs(10)
    logs_html = "".join(
        f'<div class="{"error-log" if l["level"]=="ERROR" else "info-log"}">'
        f'[{l["timestamp"]}] {l["level"]}: {l["message"]}</div>'
        for l in recent_logs
    )
    video_url_line = (
        f'<p style="text-align:center;color:rgba(255,255,255,.6);">対象動画: {video_url}</p>'
        if video_url else ""
    )

    html = _render(
        "error",
        error_message=error_message,
        error_context=error_context,
        error_code=error_code,
        video_url_line=video_url_line,
        logs_html=logs_html,
    )
    clear_output(wait=True)
    display(HTML(html))

# =============================================================================
# 関連動画システム
# =============================================================================

def get_related_history_cache(video_id):
    try:
        return cache_manager.get(video_id, CacheType.RELATED_HISTORY)
    except Exception:
        return None

def _fetch_related_videos_with_ytdlp(video_id, video_info, max_results=20):
    title  = video_info.get('title', '')
    words  = re.findall(r'\w+', title)[:4]
    query  = ' '.join(words)
    ydl_opts = {'quiet': True, 'no_warnings': True, 'extract_flat': True, 'default_search': 'ytsearch20:'}
    try:
        with yt_dlp.YoutubeDL(ydl_opts) as ydl:
            results = ydl.extract_info(query, download=False)
            if results and 'entries' in results:
                videos = []
                for e in results['entries']:
                    if e and e.get('id') != video_id:
                        videos.append({
                            'id': e['id'], 'title': e.get('title', ''),
                            'uploader': e.get('uploader', ''),
                            'view_count': e.get('view_count', 0),
                            'url': f"https://www.youtube.com/watch?v={e['id']}",
                        })
                        if len(videos) >= max_results:
                            break
                return videos
    except Exception as e:
        print(f"❌ yt-dlp関連動画取得エラー: {e}")
    # フォールバック
    try:
        cache = get_active_cache("")
        all_videos = cache.get("all_videos", [])
        filtered = [v for v in all_videos if v.get('id') != video_id]
        random.shuffle(filtered)
        return filtered[:max_results]
    except Exception:
        return []

def get_related_videos_enhanced(video_id, video_info):
    """4段階フォールバックで関連動画を取得"""
    related = []
    channel_name = video_info.get('channel_name', '')
    channel_id   = video_info.get('channel_id', '')
    title        = video_info.get('title', '')

    # 1. チャンネルID検索
    if channel_id:
        try:
            results, _ = search_videos(f"channelid:{channel_id}", limit=15, is_related_search=True)
            for v in results:
                if v and v.get('id') != video_id and len(related) < 10:
                    related.append({'id': v['id'], 'title': v.get('title', ''),
                                    'uploader': v.get('uploader', channel_name),
                                    'view_count': v.get('view_count', 0),
                                    'webpage_url': v.get('url', f"https://www.youtube.com/watch?v={v['id']}")})
        except Exception:
            pass

    # 2. チャンネル名検索
    if len(related) < 5 and channel_name:
        try:
            results, _ = search_videos(f"channel:{channel_name}", limit=10, is_related_search=True)
            for v in results:
                if v and v.get('id') != video_id and len(related) < 10 and v['id'] not in [r['id'] for r in related]:
                    related.append({'id': v['id'], 'title': v.get('title', ''),
                                    'uploader': v.get('uploader', channel_name),
                                    'view_count': v.get('view_count', 0),
                                    'webpage_url': v.get('url', f"https://www.youtube.com/watch?v={v['id']}")})
        except Exception:
            pass

    # 3. yt-dlp 直接取得
    if len(related) < 5:
        try:
            ydl_opts = {'quiet': True, 'no_warnings': True, 'extract_flat': True, 'force_generic_extractor': True}
            with yt_dlp.YoutubeDL(ydl_opts) as ydl:
                info = ydl.extract_info(f"https://www.youtube.com/watch?v={video_id}", download=False)
                if info and 'entries' in info:
                    for e in info['entries'][:5]:
                        if e and e.get('id') and e['id'] != video_id and e['id'] not in [r['id'] for r in related]:
                            related.append({'id': e['id'], 'title': e.get('title', ''),
                                            'uploader': e.get('uploader', '不明'),
                                            'view_count': e.get('view_count', 0),
                                            'webpage_url': f"https://www.youtube.com/watch?v={e['id']}"})
        except Exception:
            pass

    # 4. タイトル検索
    if len(related) < 5 and title:
        try:
            kw = ' '.join(title.split()[:3])
            if kw and kw.lower() not in channel_name.lower():
                results, _ = search_videos(kw, limit=10, is_related_search=True)
                for v in results:
                    if v and v.get('id') != video_id and len(related) < 10 and v['id'] not in [r['id'] for r in related]:
                        related.append({'id': v['id'], 'title': v.get('title', ''),
                                        'uploader': v.get('uploader', '不明'),
                                        'view_count': v.get('view_count', 0),
                                        'webpage_url': v.get('url', f"https://www.youtube.com/watch?v={v['id']}")})
        except Exception:
            pass

    print(f"✅ 関連動画取得完了: {len(related)}件")
    return related

def is_related_cache_valid(history_data):
    if not history_data:
        return False
    if history_data.get("related_videos_invalidated", False):
        return False
    if history_data.get("display_count", 0) >= 4:
        return False
    return True

def get_available_related_videos_from_history(history_data):
    try:
        related   = history_data.get("related_videos", [])
        displayed = history_data.get("displayed_videos", [])
        available = [v for v in related if v.get('id') not in displayed]
        if len(available) < 5:
            available = related
            history_data["displayed_videos"] = []
        available.sort(key=lambda x: x.get('id', ''))
        selected = available[:5]
        history_data["displayed_videos"].extend([v['id'] for v in selected])
        history_data["display_count"]  = history_data.get("display_count", 0) + 1
        history_data["last_accessed"]  = time.time()
        cache_manager.set(history_data["video_id"], history_data, CacheType.RELATED_HISTORY, expiry_hours=24)
        return selected
    except Exception:
        return []

def invalidate_all_related_history_on_search():
    try:
        invalidated = 0
        with cache_manager._lock:
            for entry in cache_manager._cache.values():
                data = entry.get('data')
                if isinstance(data, dict) and 'related_videos' in data:
                    data['related_videos_invalidated'] = True
                    data['related_videos_invalidated_at'] = time.time()
                    invalidated += 1
        print(f"✅ {invalidated}個の関連動画履歴キャッシュを無効化しました")
    except Exception as e:
        print(f"関連動画履歴キャッシュ無効化エラー: {e}")

def check_and_invalidate_on_non_history_video(video_id):
    try:
        with cache_manager._lock:
            keys = [k for k, e in cache_manager._cache.items()
                    if isinstance(e.get('data'), dict) and e['data'].get('display_count', 0) >= 4]
            for k in keys:
                del cache_manager._cache[k]
        if keys:
            print(f"🗑️ {len(keys)}個の期限切れ関連動画キャッシュを削除しました")
    except Exception as e:
        print(f"履歴にない動画再生チェックエラー: {e}")

def check_video_in_cache_directory(video_id):
    return os.path.exists(os.path.join(CACHE_SUBDIRS["video_info"], f"{video_id}.json"))

def cleanup_related_video_system():
    print("🧹 関連動画システムのクリーンアップを開始します")
    expired = cache_manager.cleanup_expired()
    print(f"🗑️ {expired}個の期限切れキャッシュを削除しました")
    print("✅ クリーンアップ完了")

def show_related_video_system_status():
    print("🎬 関連動画システム状態\n" + "=" * 60)
    try:
        caches = []
        with cache_manager._lock:
            for entry in cache_manager._cache.values():
                data = entry.get('data')
                if isinstance(data, dict) and 'related_videos' in data:
                    caches.append(data)
        if caches:
            print(f"📋 アクティブな関連動画履歴: {len(caches)} 件")
            for i, d in enumerate(caches[:5], 1):
                status = "🚫 無効" if d.get('related_videos_invalidated') else "✅ 有効"
                print(f"{i}. {d.get('video_id','?')[:11]} | {status} | {d.get('display_count',0)}/4")
        else:
            print("📋 関連動画履歴キャッシュはありません")
    except Exception as e:
        print(f"状態表示エラー: {e}")
    print("=" * 60)


# =============================================================================
# UI レンダリング（hkb_ui.html を使用）
# =============================================================================

def create_video_player_html(video_url, title, description, channel_name, view_count,
                              publish_date, related_videos, channel_videos, shortened_url,
                              video_id, subtitle_data, show_recommend_button=False,
                              show_download_button=False, is_local=False):
    # 関連動画フィルタリング（サムネイルが取得できるもののみ）
    filtered = []
    for v in related_videos[:6]:
        if v and v.get('id') and get_thumbnail_data(v['id']):
            filtered.append(v)
            log_manager.log("INFO", f"関連動画スキップ: {v.get('title','?')}", "create_video_player_html")

    related_html = "".join(
        f'''<div class="related-video" data-video-url="{v.get('webpage_url','')}" data-video-id="{v.get('id','')}">
          <div class="thumbnail-wrapper">
            <img src="data:image/jpeg;base64,{get_thumbnail_data(v['id'])}" alt="{v['title']}" class="related-thumbnail">
            <div class="play-overlay"><svg class="play-icon" viewBox="0 0 24 24"><path d="M8 5v14l11-7z"/></svg></div>
          </div>
          <div class="related-info">
            <h3>{v['title'][:30]}...</h3>
            <p class="channel-name">{v['uploader']}</p>
            <p class="view-count">{format_view_count(v.get('view_count'))}</p>
          </div>
        </div>'''
        for v in filtered
    )

    recommend_btn = (
        '<button onclick="showRecommendedVideos()" class="apple-button" style="margin-right:10px;">'
        '<span class="button-text">おすすめ動画を表示</span></button>'
        if show_recommend_button else ""
    )

    subtitle_track = (
        f'<track kind="subtitles" src="data:text/vtt;base64,{create_vtt_from_subtitles(subtitle_data)}"'
        ' srclang="ja" label="日本語" default>'
        if subtitle_data else ""
    )

    return _render(
        "player",
        video_url=video_url,
        title=title,
        channel_name=channel_name,
        view_count_fmt=format_view_count(view_count),
        publish_date=publish_date,
        description_length=len(description),
        description_preview=process_description_text(description[:200]) + ("..." if len(description) > 200 else ""),
        description_full=process_description_text(description),
        more_button_display="block" if len(description) > 200 else "none",
        related_videos_html=related_html,
        recommend_button=recommend_btn,
        subtitle_track=subtitle_track,
        shortened_url=shortened_url,
        video_id=video_id,
        download_button_label="ダウンロード" if is_local else "再生できない場合",
        is_local_js="true" if is_local else "false",
    )


def display_results(results, query, show_recommend_button=False, is_recommended=False,
                    current_page=1, total_pages=1, is_hashtag=False):
    # サムネイルが取得できる動画のみ
    filtered = []
    for v in results:
        if v and v.get('id') and get_thumbnail_data(v['id']):
            filtered.append(v)

    result_html = "".join(
        f'''<div class="result-item">
          <div class="result-card" data-video-url="{v.get('url','')}" data-video-id="{v.get('id','')}">
            <div class="thumbnail-container">
              <img src="data:image/jpeg;base64,{get_thumbnail_data(v['id'])}" class="result-thumbnail">
              <div class="play-overlay"><svg class="play-icon" viewBox="0 0 24 24"><path d="M8 5v14l11-7z"/></svg></div>
            </div>
            <div class="result-info">
              <h3>{v.get('title','')[:50]}</h3>
              <p class="channel-name">{v.get('uploader','不明')}</p>
              <p class="view-count">{format_view_count(v.get('view_count'))}</p>
            </div>
          </div>
        </div>'''
        for v in filtered
    )

    recommend_btn = (
        '<button onclick="showRecommendedVideos()" class="apple-button" style="margin-right:10px;">'
        '<span class="button-text">おすすめ動画を表示</span></button>'
        if show_recommend_button else ""
    )

    if is_recommended or (query is not None and str(query).strip() == ""):
        title = "おすすめの動画:"
    elif is_hashtag:
        title = f"# {query[1:]}"
    elif query.startswith('channel:'):
        title = query.split(':', 1)[1]
    else:
        title = f"検索結果: {query}"

    eff_pages = min(total_pages, 5)
    prev_disabled = "disabled" if current_page == 1 else ""
    next_disabled = "disabled" if current_page >= eff_pages else ""
    pagination_html = f'''<div class="pagination">
      <button onclick="changePage({current_page - 1})" class="apple-button secondary" {prev_disabled}>
        <span class="button-text">前のページ</span></button>
      <span class="page-info">ページ {current_page} / {eff_pages}</span>
      <button onclick="changePage({current_page + 1})" class="apple-button secondary" {next_disabled}>
        <span class="button-text">次のページ</span></button>
    </div>'''

    html = _render(
        "results",
        title=title,
        recommend_button=recommend_btn,
        result_html=result_html,
        pagination_html=pagination_html,
    )
    clear_output(wait=True)
    display(HTML(html))

    # ページ情報をキャッシュに保存
    if query and current_page > 0:
        ac = get_active_cache(query)
        if ac.get("cache_valid") and ac.get("query") == query:
            ac["current_page"]   = current_page
            ac["current_videos"] = results
            save_search_cache(query)
        else:
            save_current_page_to_cache()


# =============================================================================
# 動画再生・ダウンロード
# =============================================================================

def _fmt_publish_date(raw):
    """publish_date を '2024年1月1日' 形式に変換する"""
    if not raw or raw in ("N/A", "不明"):
        return raw
    try:
        if "年" in raw:
            return raw
        if "-" in raw:
            y, m, d = raw.split("-")
        else:
            y, m, d = raw[:4], raw[4:6], raw[6:8]
        return f"{int(y)}年{int(m)}月{int(d)}日"
    except Exception:
        return raw

def _playback_error_html(title, body):
    """再生失敗時のシンプルなエラーHTML（errorテンプレートより軽量）"""
    return f'''
    <div style="background:rgba(255,255,255,.05);border-radius:20px;padding:40px;margin:20px;
                text-align:center;backdrop-filter:blur(20px);border:1px solid rgba(255,255,255,.1);">
      <h2 style="color:#ff6b6b;margin-bottom:20px;">{title}</h2>
      <div style="color:#fff;margin-bottom:20px;font-size:16px;">{body}</div>
      <div style="margin-top:30px;display:flex;gap:15px;flex-wrap:wrap;justify-content:center;">
        <button onclick="google.colab.kernel.invokeFunction('notebook.show_previous_results',[],{{}})"
                class="apple-button"><span>前回の検索結果</span></button>
        <button onclick="google.colab.kernel.invokeFunction('notebook.show_recommended_videos',[],{{}})"
                class="apple-button secondary"><span>おすすめ動画</span></button>
      </div>
    </div>
    <style>
      .apple-button{{background:linear-gradient(135deg,#007AFF,#5856D6);color:#fff;border:none;
        padding:12px 24px;border-radius:12px;font-size:16px;cursor:pointer;}}
      .apple-button.secondary{{background:rgba(255,255,255,.1);border:1px solid rgba(255,255,255,.2);}}
    </style>'''


def play_video(url):
    global last_video_cache, last_video_id
    print(f"再生開始: {url}")

    # ローカルファイル
    if url.startswith('file://'):
        local_path = url[7:]
        with open(local_path, 'rb') as f:
            data_url = "data:video/mp4;base64," + b64encode(f.read()).decode()
        file_name = os.path.basename(local_path)
        cache = load_video_cache_per_video(last_video_id)
        if cache and cache.get("video_id"):
            vi = cache.get("video_info") or {}
            player_html = create_video_player_html(
                video_url=data_url,
                title=vi.get("title", file_name),
                description=vi.get("description", "ローカルファイル"),
                channel_name=vi.get("channel_name", "ローカル"),
                view_count=vi.get("view_count", 0),
                publish_date=_fmt_publish_date(vi.get("publish_date", "不明")),
                related_videos=cache.get("related_videos") or [],
                channel_videos=cache.get("channel_videos") or [],
                shortened_url=cache.get("shortened_url") or url,
                video_id=cache.get("video_id") or "local",
                subtitle_data=cache.get("subtitle_data") or [],
                is_local=True,
            )
        else:
            player_html = create_video_player_html(
                video_url=data_url, title=file_name,
                description="ローカルファイル", channel_name="ローカル",
                view_count=0, publish_date="不明",
                related_videos=[], channel_videos=[],
                shortened_url=url, video_id="local",
                subtitle_data=[], is_local=True,
            )
        clear_output(wait=True)
        display(HTML(player_html))
        return

    video_id = extract_video_id(url)
    if not video_id:
        print("Invalid URL")
        return

    check_and_invalidate_on_non_history_video(video_id)

    # 現在のページ情報をキャッシュに保存
    if current_query and current_query.strip() and not current_query.startswith('channel:'):
        ac = get_active_cache(current_query)
        if ac.get("cache_valid") and ac.get("query") == current_query:
            ac["current_page"] = current_page
            save_search_cache(current_query)

    # ストリームURL取得（キャッシュ優先）
    stream_url = get_cached_stream_url(video_id)
    if stream_url:
        print(f"🎭 キャッシュからストリームURLを取得: {video_id}")
        cache = load_video_cache_per_video(video_id)
        subtitle_data = cache.get("subtitle_data", []) if cache else []
    else:
        print(f"🔍 新しくストリームURLを取得: {video_id}")
        stream_url, subtitle_data = get_stream_url_and_subtitles(url)
        if stream_url:
            existing = load_video_cache_per_video(video_id) or {}
            existing.update({"stream_url": stream_url, "stream_url_timestamp": time.time()})
            try:
                cache_manager.set(video_id, existing, CacheType.VIDEO, expiry_hours=2)
            except Exception:
                pass
            save_video_cache_per_video(video_id, existing)

    if not stream_url:
        clear_output(wait=True)
        display(HTML(_playback_error_html(
            "⚠️ 動画の再生に失敗しました",
            "<ul style='text-align:left;max-width:500px;margin:0 auto;color:#ccc;line-height:1.6;'>"
            "<li>動画が非公開になっている</li><li>地域制限によりアクセスできない</li>"
            "<li>YouTubeの仕様変更により一時的にアクセスできない</li><li>ネットワーク接続の問題</li></ul>"
        )))
        return

    try:
        video_info = get_video_info(video_id)
        if not video_info:
            clear_output(wait=True)
            display(HTML(_playback_error_html(
                "⚠️ 動画情報の取得に失敗しました",
                "動画の詳細情報を取得できませんでした。"
            )))
            return

        publish_date = _fmt_publish_date(video_info['publish_date'])

        all_related = get_related_videos_enhanced(video_id, video_info) or []
        ydl_related = [
            {'id': v['id'], 'title': v.get('title',''), 'uploader': v.get('uploader','不明'),
             'view_count': v.get('view_count',0),
             'webpage_url': f"https://www.youtube.com/watch?v={v['id']}"}
            for v in all_related[:5] if v and v.get('id')
        ]
        ch_related = [
            {'id': v['id'], 'title': v.get('title',''),
             'uploader': v.get('uploader', video_info['channel_name']),
             'view_count': v.get('view_count',0),
             'webpage_url': f"https://www.youtube.com/watch?v={v['id']}"}
            for v in all_related[5:10] if v and v.get('id')
        ]

        if ydl_related:
            cache_manager.set(video_id, {
                "video_id": video_id,
                "related_videos": ydl_related + ch_related,
                "displayed_videos": [], "display_count": 0,
                "created_at": time.time(), "last_accessed": time.time(),
                "related_videos_invalidated": False, "related_videos_invalidated_at": None,
            }, CacheType.RELATED_HISTORY, expiry_hours=24)

        shortened_url = shorten_url(stream_url)

        last_video_cache = {
            "video_id": video_id, "video_url": url, "video_info": video_info,
            "related_videos": ydl_related, "channel_videos": ch_related,
            "shortened_url": shortened_url, "subtitle_data": subtitle_data,
            "stream_url": stream_url, "stream_url_timestamp": time.time(),
        }
        last_video_id = video_id
        save_video_cache_per_video(video_id, last_video_cache)

        player_html = create_video_player_html(
            video_url=stream_url, title=video_info['title'],
            description=video_info['description'], channel_name=video_info['channel_name'],
            view_count=video_info['view_count'], publish_date=publish_date,
            related_videos=ydl_related, channel_videos=ch_related,
            shortened_url=shortened_url, video_id=video_id,
            subtitle_data=subtitle_data, show_download_button=True,
        )
        clear_output(wait=True)
        display(HTML(player_html))

    except Exception as e:
        print(f"エラーが発生しました: {e}")


def download_video(video_url):
    ydl_opts = {'format': 'best[ext=mp4]/best', 'outtmpl': '%(title)s.%(ext)s'}
    try:
        with yt_dlp.YoutubeDL(ydl_opts) as ydl:
            info     = ydl.extract_info(video_url, download=True)
            filename = ydl.prepare_filename(info)
            play_video(f"file://{filename}")
            return filename
    except Exception as e:
        print(f"ダウンロード失敗: {e}")
        return None


# =============================================================================
# 検索コントローラ・ページネーション
# =============================================================================

current_query              = ""
current_page               = 1
results_per_page           = 10
all_results                = []
related_words              = []
current_related_word_index = 0


def on_search_button_click(query, page=1):
    global current_query, current_page, all_results, related_words, current_related_word_index

    if query.strip() == "":
        display_recommended_videos()
        return

    # YouTube URL
    if query.startswith('https://www.youtube.com/') or query.startswith('https://youtu.be/'):
        log_manager.log("INFO", f"YouTube URL検出: {query}", "on_search_button_click")
        if any(p in query for p in ('/channel/', '/@', '/c/', '/user/')):
            channel_name = extract_channel_info_from_url(query)
            if channel_name:
                results, _ = search_channel_videos(channel_name, limit=50)
                if results:
                    current_query, current_page = f"channel:{channel_name}", 1
                    display_results(results, f"channel:{channel_name}", show_recommend_button=True, current_page=1, total_pages=1)
                else:
                    show_ytdlp_critical_error_html(f"チャンネル '{channel_name}' の動画が見つかりません", "チャンネル動画検索", "")
            else:
                show_ytdlp_critical_error_html("チャンネル情報の取得に失敗しました", "チャンネルURL解析", query)
        else:
            play_video(query)
        return

    # channel: プレフィックス
    if query.startswith('channel:'):
        channel_name = query[8:]
        results, _ = search_channel_videos(channel_name, limit=50)
        if results:
            current_query, current_page = query, 1
            display_results(results, f"channel:{channel_name}", show_recommend_button=True, current_page=1, total_pages=1)
        else:
            show_ytdlp_critical_error_html(f"チャンネル '{channel_name}' の動画が見つかりません", "チャンネル動画検索", "")
        return

    # 通常検索
    current_query = query
    current_page  = page
    all_results, _ = search_videos(query, start=(page-1)*results_per_page,
                                   limit=results_per_page * 5, use_cache=True)
    if all_results:
        total_pages = min((len(all_results) + results_per_page - 1) // results_per_page, 5)
        related_words              = get_related_words(query)
        current_related_word_index = 0
        is_hashtag = query.startswith('#')
        display_results(all_results[(page-1)*results_per_page:page*results_per_page],
                        query, show_recommend_button=True,
                        current_page=page, total_pages=total_pages, is_hashtag=is_hashtag)
    else:
        show_ytdlp_critical_error_html(
            f"検索クエリ '{query}' の動画が見つかりませんでした。別のキーワードを試してください。",
            "動画検索", ""
        )


def change_page(page):
    global current_page, all_results, current_query, related_words, current_related_word_index
    current_page = page
    start, end   = (page - 1) * results_per_page, page * results_per_page
    ac           = get_active_cache(current_query)

    if ac["cache_valid"] and ac["query"] == current_query:
        cached, _ = get_cached_search_results(current_query, page)
        if cached:
            display_results(cached, current_query, show_recommend_button=True,
                            current_page=page, total_pages=ac.get("total_pages", 1),
                            is_hashtag=current_query.startswith('#'))
            return

    # キャッシュなし → 追加取得
    if end > len(all_results):
        if current_related_word_index < len(related_words):
            rw = related_words[current_related_word_index]
            current_related_word_index += 1
            new, _ = search_videos(f"{current_query} {rw}", start=0,
                                   limit=results_per_page, use_cache=False, is_related_search=True)
        else:
            new, _ = search_videos(current_query, start=len(all_results),
                                   limit=results_per_page, use_cache=False)
        all_results.extend(new)

    total_pages = min((len(all_results) + results_per_page - 1) // results_per_page, 5)
    display_results(all_results[start:end], current_query, show_recommend_button=True,
                    current_page=page, total_pages=total_pages,
                    is_hashtag=current_query.startswith('#'))


def display_previous_results():
    global current_query, current_page, all_results
    load_search_cache("")
    load_search_cache("#")

    nc = search_cache.get("cache_valid") and search_cache.get("last_search_time")
    hc = hashtag_search_cache.get("cache_valid") and hashtag_search_cache.get("last_search_time")
    ac = None
    if nc and hc:
        ac = search_cache if search_cache["last_search_time"] > hashtag_search_cache["last_search_time"] else hashtag_search_cache
    elif nc:
        ac = search_cache
    elif hc:
        ac = hashtag_search_cache

    if ac and ac.get("query"):
        current_query = ac["query"]
        cached, _     = get_cached_search_results(current_query, ac["current_page"])
        if cached:
            current_page = ac["current_page"]
            all_results  = ac["all_videos"]
            display_results(cached, current_query, show_recommend_button=True,
                            current_page=current_page, total_pages=ac.get("total_pages", 1),
                            is_hashtag=current_query.startswith('#'))
            return
    print("前回の検索結果がありません。")
    display_recommended_videos()


def display_recommended_videos():
    queries = [
        "ホロライブ", "アニメ", "にじさんじ", "ゲーム実況", "テクノロジー 最新",
        "スポーツ ハイライト", "ボイスロイド", "ゆっくり解説", "ファッション トレンド",
        "反応集", "ゆっくり実況", "イラスト", "映画 レビュー", "切り抜き", "ボイスロイド 解説",
    ]
    on_search_button_click(random.choice(queries))


# =============================================================================
# 初期化・コールバック登録・エントリポイント
# =============================================================================

def start(ui_path: str = None) -> None:
    """
    アプリを起動する。

    Parameters
    ----------
    ui_path : str, optional
        hkb_ui.html のパス。
        省略すると冒頭の UI_HTML_PATH 設定を使用する。

    Examples
    --------
    # パターン1: ファイル冒頭で UI_HTML_PATH = None（同じフォルダ）
    hkb_app.start()

    # パターン2: ファイル冒頭で UI_HTML_PATH を設定済み
    hkb_app.start()

    # パターン3: 起動時に直接パスを渡す（冒頭の設定を上書き）
    hkb_app.start("/content/drive/MyDrive/hkb_ui.html")
    """
    if ui_path is not None:
        set_ui_path(ui_path)
    else:
        _initialize_ui_path()

    # ディレクトリ・キャッシュ初期化
    initialize_cache_directories()
    initialize_search_cache()

    # UIテンプレートを先読みして存在確認
    _load_ui_templates()

    # Colab コールバック登録
    try:
        from google.colab import output as _colab_output
        _colab_output.register_callback('notebook.play_video',           play_video)
        _colab_output.register_callback('notebook.on_search_button_click', on_search_button_click)
        _colab_output.register_callback('notebook.show_previous_results',  display_previous_results)
        _colab_output.register_callback('notebook.show_recommended_videos', display_recommended_videos)
        _colab_output.register_callback('notebook.change_page',            change_page)
        _colab_output.register_callback('notebook.get_suggestions',        get_suggestions)
        _colab_output.register_callback('notebook.download_video',         download_video)
        print("✅ コールバック登録完了")
    except ImportError:
        print("⚠️  google.colab が見つかりません。Colab 以外の環境では動作しません。")

    # おすすめ動画を表示して起動完了
    display_recommended_videos()


# --- モジュールとして import された場合は自動起動しない ---
# --- Colab セルで直接実行された場合は start() を呼ぶ  ---
if __name__ == "__main__":
    start()
