"""A tiny stand-in for the Tabby Web config sync API (`/api/1/user`, `/api/1/configs[/<id>]`).

Like the real service, it sends no CORS headers and refuses OPTIONS, so only requests made
outside the web view's CORS rules (Backend.http under Tauri) get through.
"""
import json
import threading
from datetime import datetime, timezone
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer


class SyncServer:
    def __init__(self, token='sync-token'):
        self.token = token
        self.configs = {}
        self.next_id = 1
        self.log = []
        server = self

        class Handler(BaseHTTPRequestHandler):
            def log_message(self, *args):
                pass

            def reply(self, status, payload=None):
                body = b'' if payload is None else json.dumps(payload).encode()
                self.send_response(status)
                if body:
                    self.send_header('Content-Type', 'application/json')
                self.send_header('Content-Length', str(len(body)))
                self.end_headers()
                self.wfile.write(body)

            def handle_any(self):
                length = int(self.headers.get('Content-Length') or 0)
                raw = self.rfile.read(length) if length else b''
                server.log.append({'method': self.command, 'path': self.path,
                                   'auth': self.headers.get('Authorization'), 'body': raw.decode()})
                if self.command == 'OPTIONS':
                    return self.reply(403)
                if self.headers.get('Authorization') != f'Bearer {server.token}':
                    return self.reply(401, {'detail': 'bad token'})
                data = json.loads(raw) if raw else {}
                parts = self.path.rstrip('/').split('/')
                if self.path == '/api/1/user':
                    return self.reply(200, {'id': 1, 'username': 'probe'})
                if self.path == '/api/1/configs':
                    if self.command == 'GET':
                        return self.reply(200, list(server.configs.values()))
                    if self.command == 'POST':
                        return self.reply(201, server.create(data.get('name', 'unnamed')))
                if len(parts) == 5 and parts[3] == 'configs' and parts[4].isdigit():
                    cfg = server.configs.get(int(parts[4]))
                    if not cfg:
                        return self.reply(404, {'detail': 'not found'})
                    if self.command == 'GET':
                        return self.reply(200, cfg)
                    if self.command == 'PATCH':
                        cfg.update({k: v for k, v in data.items() if k in ('content', 'last_used_with_version', 'name')})
                        cfg['modified_at'] = now()
                        return self.reply(200, cfg)
                    if self.command == 'DELETE':
                        del server.configs[cfg['id']]
                        return self.reply(204)
                return self.reply(404, {'detail': 'no route'})

            do_GET = do_POST = do_PATCH = do_DELETE = do_OPTIONS = handle_any

        self.httpd = ThreadingHTTPServer(('127.0.0.1', 0), Handler)
        self.port = self.httpd.server_address[1]
        self.url = f'http://127.0.0.1:{self.port}'
        threading.Thread(target=self.httpd.serve_forever, daemon=True).start()

    def create(self, name, content='{}\n'):
        cfg = {'id': self.next_id, 'name': name, 'content': content, 'last_used_with_version': None,
               'created_at': now(), 'modified_at': now()}
        self.configs[cfg['id']] = cfg
        self.next_id += 1
        return cfg

    def close(self):
        self.httpd.shutdown()


def now():
    return datetime.now(timezone.utc).isoformat()
