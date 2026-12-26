"""Servidor local do frontend para testes: igual ao http.server, mas manda o navegador
conferir se há versão nova de cada arquivo (sem isso, o Chrome usa cópias antigas)."""
import functools, http.server, sys

class NoCache(http.server.SimpleHTTPRequestHandler):
    def end_headers(self):
        self.send_header('Cache-Control', 'no-cache')
        super().end_headers()

port = int(sys.argv[1]) if len(sys.argv) > 1 else 5178
root = sys.argv[2] if len(sys.argv) > 2 else 'frontend'
http.server.ThreadingHTTPServer(('', port), functools.partial(NoCache, directory=root)).serve_forever()
