"""本地开发服务器：静态文件 + 禁用缓存（修改代码后刷新即可生效）。

用法：python serve.py [端口]，默认 8342，然后打开 http://localhost:8342
"""
import http.server
import socketserver
import sys
import os


class NoCacheHandler(http.server.SimpleHTTPRequestHandler):
    extensions_map = {**http.server.SimpleHTTPRequestHandler.extensions_map, '.js': 'text/javascript'}

    def end_headers(self):
        self.send_header('Cache-Control', 'no-store, must-revalidate')
        super().end_headers()


def main():
    port = int(sys.argv[1]) if len(sys.argv) > 1 else 8342
    os.chdir(os.path.dirname(os.path.abspath(__file__)))
    # Windows（Hyper-V / WSL）有时会保留一段端口，默认端口不可用时自动换一个
    httpd = None
    for p in (port, port + 10000, 0):
        try:
            httpd = socketserver.ThreadingTCPServer(('', p), NoCacheHandler)
            break
        except OSError as e:
            print(f'端口 {p} 不可用（{e}），换一个端口……')
    if httpd is None:
        sys.exit(1)
    port = httpd.server_address[1]
    with httpd:
        print(f'鸽子生态模拟：http://localhost:{port}  （模型检视：http://localhost:{port}/viewer.html）')
        httpd.serve_forever()


if __name__ == '__main__':
    main()
