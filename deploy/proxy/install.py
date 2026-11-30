#!/usr/bin/env python3
"""Add Orrery's server blocks to the shared FIREBRIDGE Nginx proxy, safely.

Run as root on the VPS (deploy/server/setup.sh --proxy https does this for you):

    python3 install.py http    # ACME challenge + HTTP→HTTPS redirect (before the certificate exists)
    python3 install.py https   # obtains the certificate if needed, then serves the studio over HTTPS

Same procedure as the portfolio's installer: the candidate config is tested in a throwaway container first,
the live file is backed up, the running proxy re-tests before a graceful reload (no downtime), FIREBRIDGE and
the portfolio are checked afterwards, and any failure restores the backup.
"""
import json
import shutil
import subprocess
import sys
import time
from pathlib import Path

WEBAPP = Path('/opt/firebridge/webapp')
LIVE = WEBAPP / 'nginx.proxy.conf'
HERE = Path(__file__).resolve().parent
DOMAIN = 'orrery.mohamedelkorchi.com'
CERT = Path(f'/etc/letsencrypt/live/{DOMAIN}/fullchain.pem')
COMPOSE = ['docker', 'compose', '-f', str(WEBAPP / 'compose.yaml')]
# Sites that must keep answering 200 after every change to the shared proxy.
NEIGHBOURS = ('ogote.com', 'mohamedelkorchi.com')


def run(cmd, check=True, **kw):
    print('$', ' '.join(cmd), flush=True)
    return subprocess.run(cmd, check=check, text=True, **kw)


def insert_block(conf: str, block: str, marker: str) -> str:
    """Add the block, or replace the installed one (between its >>> and <<< markers) if the file changed."""
    if marker in conf:
        start = conf.index(marker)
        start = conf.rfind('\n', 0, start) + 1  # beginning of the marker's line
        close = conf.index('<<<', conf.index('# <<< orrery', start)) + 3
        close = conf.index('\n', close) + 1  # through the end of the closing marker's line
        if conf[start:close] == block:
            print(f'already installed: {marker}')
            return conf
        print(f'updating: {marker}')
        return conf[:start] + block + conf[close:]
    end = conf.rstrip().rfind('}')  # closing brace of the http { } context
    if end == -1:
        sys.exit('unexpected proxy config: no closing brace')
    return conf[:end] + block.rstrip() + '\n' + conf[end:]


def test_candidate(text: str):
    image = json.loads((WEBAPP / 'deployment.json').read_text())['images']['frontend']
    candidate = Path('/tmp/orrery-proxy-candidate.conf')
    candidate.write_text(text)
    candidate.chmod(0o644)
    try:
        run(['docker', 'run', '--rm', '--network', 'firebridge-webapp_web', '--user', '0:0', '--entrypoint', 'nginx',
             '-v', f'{candidate}:/etc/nginx/nginx.conf:ro', '-v', '/etc/letsencrypt:/etc/letsencrypt:ro',
             '-v', '/var/www/letsencrypt:/var/www/letsencrypt:ro', image, '-t'])
    finally:
        candidate.unlink(missing_ok=True)


def neighbours_ok() -> bool:
    ok = True
    for host in NEIGHBOURS:
        r = run(['curl', '-s', '-o', '/dev/null', '-w', '%{http_code}', '--max-time', '10', '--resolve', f'{host}:443:127.0.0.1',
                 f'https://{host}/'], check=False, capture_output=True)
        print(f'{host} ->', r.stdout)
        ok = ok and r.stdout == '200'
    return ok


def apply(new_text: str):
    old_text = LIVE.read_text()
    if new_text == old_text:
        print('proxy config unchanged')
        return
    test_candidate(new_text)
    backup = LIVE.with_name(f'nginx.proxy.conf.bak-orrery-{time.strftime("%Y%m%dT%H%M%S")}')
    shutil.copy2(LIVE, backup)
    print('backup:', backup)
    # Write in place: the proxy bind-mounts this single file, so the inode must not change.
    with open(LIVE, 'w') as f:
        f.write(new_text)
    try:
        run(COMPOSE + ['exec', '-T', 'proxy', 'nginx', '-t'])
        run(COMPOSE + ['exec', '-T', 'proxy', 'nginx', '-s', 'reload'])
        time.sleep(2)
        if not neighbours_ok():
            raise RuntimeError('FIREBRIDGE or portfolio check failed after reload')
    except Exception as exc:  # restore and reload the previous config
        print('!! rolling back:', exc)
        with open(LIVE, 'w') as f:
            f.write(old_text)
        run(COMPOSE + ['exec', '-T', 'proxy', 'nginx', '-s', 'reload'], check=False)
        sys.exit(1)
    print('proxy reloaded')


def main():
    phase = sys.argv[1] if len(sys.argv) > 1 else ''
    if phase not in ('http', 'https'):
        sys.exit(__doc__)
    if not neighbours_ok():
        sys.exit('FIREBRIDGE or the portfolio is not healthy before the change; not touching the proxy')
    conf = LIVE.read_text()
    conf = insert_block(conf, (HERE / 'http.conf').read_text(), '# >>> orrery: orrery.mohamedelkorchi.com (http)')
    apply(conf)
    if phase == 'https':
        if not CERT.exists():
            run(['certbot', 'certonly', '--non-interactive', '--agree-tos', '--register-unsafely-without-email',
                 '--webroot', '-w', '/var/www/letsencrypt', '--cert-name', DOMAIN, '-d', DOMAIN])
        conf = insert_block(LIVE.read_text(), (HERE / 'https.conf').read_text(), '# >>> orrery: orrery.mohamedelkorchi.com (https)')
        apply(conf)


if __name__ == '__main__':
    main()
