#!/usr/bin/env python3
"""SidNotes local server + zero-dependency live PC & Tablet Sync Server."""
import argparse
import http.server
import json
import os
import re
import socket
import socketserver
import threading
import time
import urllib.parse

ROOT = os.path.dirname(os.path.abspath(__file__))
SYNC_DIR = os.path.join(ROOT, 'sync_data')
ASSETS_DIR = os.path.join(SYNC_DIR, 'assets')
STATE_PATH = os.path.join(SYNC_DIR, 'state.json')
LOCK = threading.Lock()
SYNC_PIN = ''


def ensure_sync_dirs():
    os.makedirs(ASSETS_DIR, exist_ok=True)
    if not os.path.exists(STATE_PATH):
        save_state({
            'folders': {},
            'notes': {},
            'pages': {},
            'assets': {},
            'tombstones': {},
            'updatedAt': 0
        })


def load_state():
    with open(STATE_PATH, 'r', encoding='utf-8') as f:
        return json.load(f)


def save_state(state):
    tmp = STATE_PATH + '.tmp'
    with open(tmp, 'w', encoding='utf-8') as f:
        json.dump(state, f)
    os.replace(tmp, STATE_PATH)


def safe_asset_id(asset_id):
    return re.sub(r'[^A-Za-z0-9_.-]', '', asset_id or '')[:120]


def get_lan_ips():
    ips = set()
    try:
        s = socket.socket(socket.AF_INET, socket.SOCK_DGRAM)
        s.connect(('8.8.8.8', 80))
        ips.add(s.getsockname()[0])
        s.close()
    except Exception:
        pass
    try:
        for info in socket.getaddrinfo(socket.gethostname(), None, socket.AF_INET):
            ip = info[4][0]
            if not ip.startswith('127.'):
                ips.add(ip)
    except Exception:
        pass
    return sorted(ips)


def merge_dict_lww(store, items, ts_field='updatedAt'):
    changed = False
    for item in items or []:
        iid = item.get('id')
        if not iid:
            continue
        incoming_ts = item.get(ts_field) or item.get('createdAt') or 0
        existing = store.get(iid)
        existing_ts = (existing.get(ts_field) or existing.get('createdAt') or 0) if existing else -1
        if existing is None or incoming_ts >= existing_ts:
            store[iid] = item
            changed = True
    return changed


class SidNotesHandler(http.server.SimpleHTTPRequestHandler):
    extensions_map = {
        **http.server.SimpleHTTPRequestHandler.extensions_map,
        '.js': 'application/javascript; charset=utf-8',
        '.mjs': 'application/javascript; charset=utf-8',
        '.css': 'text/css; charset=utf-8',
        '.webmanifest': 'application/manifest+json; charset=utf-8',
        '.svg': 'image/svg+xml',
        '.png': 'image/png',
        '.jpg': 'image/jpeg',
        '.jpeg': 'image/jpeg',
        '.json': 'application/json; charset=utf-8',
        '.wasm': 'application/wasm',
    }

    def __init__(self, *args, **kwargs):
        super().__init__(*args, directory=ROOT, **kwargs)

    def log_message(self, format, *args):
        # Quiet asset/poll noise, show API errors
        if args and isinstance(args[0], str) and '/api/sync/status' in args[0]:
            return
        super().log_message(format, *args)

    def send_cors_headers(self):
        self.send_header('Access-Control-Allow-Origin', '*')
        self.send_header('Access-Control-Allow-Methods', 'GET, POST, PUT, OPTIONS')
        self.send_header('Access-Control-Allow-Headers', 'Content-Type, X-Sync-Pin, X-Asset-Mime')

    def end_headers(self):
        self.send_cors_headers()
        self.send_header('Cache-Control', 'no-cache')
        super().end_headers()

    def send_json(self, payload, status=200):
        body = json.dumps(payload).encode('utf-8')
        self.send_response(status)
        self.send_header('Content-Type', 'application/json; charset=utf-8')
        self.send_header('Content-Length', str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def check_pin(self):
        if not SYNC_PIN:
            return True
        provided = self.headers.get('X-Sync-Pin', '')
        return provided == SYNC_PIN

    def do_OPTIONS(self):
        self.send_response(204)
        self.end_headers()

    def do_GET(self):
        parsed = urllib.parse.urlparse(self.path)
        path = parsed.path

        if path == '/api/sync/status':
            with LOCK:
                st = load_state()
            return self.send_json({
                'ok': True,
                'app': 'SidNotes',
                'serverTime': int(time.time() * 1000),
                'updatedAt': st.get('updatedAt', 0),
                'noteCount': len(st.get('notes', {})),
                'requiresPin': bool(SYNC_PIN),
                'pinValid': self.check_pin(),
                'lanIps': get_lan_ips()
            })

        if path == '/api/sync/pull':
            if not self.check_pin():
                return self.send_json({'error': 'Invalid sync PIN'}, 401)
            qs = urllib.parse.parse_qs(parsed.query)
            since = int((qs.get('since') or ['0'])[0] or 0)
            with LOCK:
                st = load_state()
            pick = lambda d, ts_key='updatedAt': [
                v for v in d.values() if (v.get(ts_key) or v.get('createdAt') or 0) > since
            ]
            # Check which binary assets physically exist
            asset_metas = []
            for a in st.get('assets', {}).values():
                if (a.get('createdAt') or 0) > since or since == 0:
                    fp = os.path.join(ASSETS_DIR, safe_asset_id(a.get('id')))
                    asset_metas.append({**a, 'available': os.path.exists(fp)})
            return self.send_json({
                'ok': True,
                'serverTime': int(time.time() * 1000),
                'updatedAt': st.get('updatedAt', 0),
                'folders': pick(st.get('folders', {}), 'createdAt') if since else list(st.get('folders', {}).values()),
                'notes': pick(st.get('notes', {}), 'updatedAt') if since else list(st.get('notes', {}).values()),
                'pages': pick(st.get('pages', {}), 'updatedAt') if since else list(st.get('pages', {}).values()),
                'assets': asset_metas,
                'tombstones': list(st.get('tombstones', {}).values())
            })

        if path.startswith('/api/sync/asset/'):
            if not self.check_pin():
                return self.send_json({'error': 'Invalid sync PIN'}, 401)
            aid = safe_asset_id(path[len('/api/sync/asset/'):])
            fp = os.path.join(ASSETS_DIR, aid)
            if not aid or not os.path.exists(fp):
                return self.send_json({'error': 'Asset not found'}, 404)
            with LOCK:
                st = load_state()
                meta = st.get('assets', {}).get(aid, {})
            mime = meta.get('mime') or 'application/octet-stream'
            with open(fp, 'rb') as f:
                data = f.read()
            self.send_response(200)
            self.send_header('Content-Type', mime)
            self.send_header('Content-Length', str(len(data)))
            self.end_headers()
            self.wfile.write(data)
            return

        # Serve normal static files (block sync_data and key.txt from HTTP exposure!)
        norm = path.lstrip('/')
        if norm.startswith('sync_data') or norm == 'key.txt' or norm.startswith('.git'):
            self.send_response(403)
            self.end_headers()
            return
        super().do_GET()

    def do_POST(self):
        parsed = urllib.parse.urlparse(self.path)
        if parsed.path != '/api/sync/push':
            return self.send_json({'error': 'Not found'}, 404)
        if not self.check_pin():
            return self.send_json({'error': 'Invalid sync PIN'}, 401)

        length = int(self.headers.get('Content-Length', '0') or 0)
        raw = self.rfile.read(length) if length > 0 else b'{}'
        try:
            body = json.loads(raw.decode('utf-8'))
        except Exception as e:
            return self.send_json({'error': f'Invalid JSON: {e}'}, 400)

        now = int(time.time() * 1000)
        missing_assets = []

        with LOCK:
            st = load_state()
            st.setdefault('folders', {})
            st.setdefault('notes', {})
            st.setdefault('pages', {})
            st.setdefault('assets', {})
            st.setdefault('tombstones', {})

            changed = False
            # Apply tombstones first
            for t in body.get('tombstones') or []:
                kind, iid = t.get('kind'), t.get('id')
                if not kind or not iid:
                    continue
                tk = f'{kind}:{iid}'
                prev = st['tombstones'].get(tk)
                dts = t.get('deletedAt') or now
                if not prev or dts >= (prev.get('deletedAt') or 0):
                    st['tombstones'][tk] = {'kind': kind, 'id': iid, 'deletedAt': dts}
                    if kind == 'folder':
                        st['folders'].pop(iid, None)
                    elif kind == 'note':
                        st['notes'].pop(iid, None)
                        st['pages'] = {pid: p for pid, p in st['pages'].items() if p.get('noteId') != iid}
                        st['assets'] = {aid: a for aid, a in st['assets'].items() if a.get('noteId') != iid}
                    changed = True

            # Merge non-tombstoned records (last-write-wins)
            live_folders = [
                f for f in (body.get('folders') or [])
                if f.get('id') and f'folder:{f["id"]}' not in st['tombstones']
            ]
            live_notes = [
                n for n in (body.get('notes') or [])
                if n.get('id') and f'note:{n["id"]}' not in st['tombstones']
            ]
            live_pages = [
                p for p in (body.get('pages') or [])
                if p.get('id') and f'note:{p.get("noteId")}' not in st['tombstones']
            ]
            live_assets = [
                a for a in (body.get('assets') or [])
                if a.get('id') and f'note:{a.get("noteId")}' not in st['tombstones']
            ]

            changed |= merge_dict_lww(st['folders'], live_folders, 'createdAt')
            changed |= merge_dict_lww(st['notes'], live_notes, 'updatedAt')
            changed |= merge_dict_lww(st['pages'], live_pages, 'updatedAt')
            changed |= merge_dict_lww(st['assets'], live_assets, 'createdAt')

            for a in live_assets:
                aid = safe_asset_id(a.get('id'))
                if aid and not os.path.exists(os.path.join(ASSETS_DIR, aid)):
                    missing_assets.append(aid)

            if changed:
                st['updatedAt'] = now
                save_state(st)

        return self.send_json({
            'ok': True,
            'serverTime': now,
            'updatedAt': st.get('updatedAt', now),
            'missingAssets': missing_assets
        })

    def do_PUT(self):
        parsed = urllib.parse.urlparse(self.path)
        if not parsed.path.startswith('/api/sync/asset/'):
            return self.send_json({'error': 'Not found'}, 404)
        if not self.check_pin():
            return self.send_json({'error': 'Invalid sync PIN'}, 401)
        aid = safe_asset_id(parsed.path[len('/api/sync/asset/'):])
        if not aid:
            return self.send_json({'error': 'Bad asset id'}, 400)
        length = int(self.headers.get('Content-Length', '0') or 0)
        data = self.rfile.read(length) if length > 0 else b''
        fp = os.path.join(ASSETS_DIR, aid)
        with open(fp, 'wb') as f:
            f.write(data)
        return self.send_json({'ok': True, 'id': aid, 'size': len(data)})


class ThreadedTCPServer(socketserver.ThreadingMixIn, socketserver.TCPServer):
    allow_reuse_address = True
    daemon_threads = True


def main():
    global SYNC_PIN
    parser = argparse.ArgumentParser(description='SidNotes local server + PC/Tablet Sync Server')
    parser.add_argument('port', nargs='?', type=int, default=8080, help='Port to listen on (default: 8080)')
    parser.add_argument('--pin', default='', help='Optional pairing PIN to protect Wi-Fi sync')
    args = parser.parse_args()
    SYNC_PIN = args.pin or ''

    ensure_sync_dirs()
    ips = get_lan_ips()
    with ThreadedTCPServer(('0.0.0.0', args.port), SidNotesHandler) as httpd:
        print(f'SidNotes + Live Sync running at http://localhost:{args.port}')
        for ip in ips:
            print(f'  Tablet/Phone Sync URL (same Wi-Fi): http://{ip}:{args.port}')
        if SYNC_PIN:
            print(f'  Sync PIN enabled: {SYNC_PIN}')
        else:
            print('  Tip: pass --pin 1234 to require a pairing PIN on shared Wi-Fi.')
        try:
            httpd.serve_forever()
        except KeyboardInterrupt:
            print('\nStopped.')


if __name__ == '__main__':
    main()
