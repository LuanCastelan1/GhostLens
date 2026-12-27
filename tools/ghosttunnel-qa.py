"""Mac QA control-channel test only. No IP forwarding or production keys."""
import hashlib
import hmac
import secrets
import selectors
import subprocess
import sys
import time
from pathlib import Path

LAB = '4c04e0ee-d773-48b3-b684-7f0eefcaf8ba'
HERE = Path(__file__).resolve().parent
TTL = 900


def signature(key, persona, nonce):
    return hmac.digest(key, f'qa-monitor:{persona}:{nonce}'.encode(), hashlib.sha256).hex()


def verify():
    path = HERE / 'monitor.key'
    secret = path.read_bytes()
    def active():
        return time.time() < path.stat().st_mtime + TTL and path.read_bytes() == secret
    if len(secret) != 32 or not active():
        return 1
    nonce = secrets.token_hex(32)
    print(nonce, flush=True)
    persona, _, proof = sys.stdin.readline(160).strip().partition(' ')
    if persona != LAB or not hmac.compare_digest(signature(secret, LAB, nonce), proof):
        return 1
    target = 'ghostphone-cloud-' + LAB.replace('-', '')
    label = subprocess.check_output(['docker','inspect','-f','{{index .Config.Labels "ghostlens.cloud.persona"}} {{.State.Running}}',target],text=True).strip()
    if label != LAB + ' true':
        return 1
    while active():
        with selectors.DefaultSelector() as sel:
            sel.register(sys.stdin, selectors.EVENT_READ)
            if not sel.select(15):
                return 1
        if not active() or sys.stdin.readline(16).strip() != 'ping':
            break
        print('ok', flush=True)
    return 0


def receive(proc):
    with selectors.DefaultSelector() as sel:
        sel.register(proc.stdout, selectors.EVENT_READ)
        if not sel.select(10):
            raise TimeoutError()
    answer = proc.stdout.readline().strip()
    if not answer:
        raise ConnectionError()
    return answer


def hotspot():
    return subprocess.run(['ipconfig','getoption','en0','router'],capture_output=True,text=True,timeout=4).stdout.strip() == '172.20.10.1'


def client(host):
    # SSH is the operator's existing lab transport. The random QA credential
    # authorizes only a ping for this one lab, and never reaches argv or disk on Mac.
    ssh = ['ssh','-T','-o','BatchMode=yes','-o','StrictHostKeyChecking=yes','-o','ConnectTimeout=7',
           '-o','ServerAliveInterval=4','-o','ServerAliveCountMax=2',host]
    directory='/tmp/rtcqa.ZWZXDW'
    if not hotspot():
        sys.exit('Hotspot não detectado')
    key=secrets.token_bytes(32)
    subprocess.run(ssh+[f'cd {directory} && umask 077 && cat > monitor.key.new && mv monitor.key.new monitor.key'],input=key,check=True)
    end=time.monotonic()+TTL-10
    state=''
    def log(status):
        nonlocal state
        if status!=state:
            print(time.strftime('%H:%M:%S'),status,flush=True)
            state=status
    negative=True
    while time.monotonic()<end:
        if not hotspot():
            log('Hotspot ausente')
            time.sleep(2)
            continue
        p=subprocess.Popen(ssh+[f'cd {directory} && python3 -u ghosttunnel-qa.py verify'],stdin=subprocess.PIPE,stdout=subprocess.PIPE,text=True)
        try:
            nonce=receive(p)
            if len(nonce)!=64:
                raise ValueError('nonce')
            persona='00000000-0000-0000-0000-000000000000' if negative else LAB
            print(persona,signature(key,persona,nonce),file=p.stdin,flush=True)
            if negative:
                if p.wait(6)!=1:
                    raise RuntimeError('negative test failed')
                log('Persona inválida recusada')
                negative=False
                continue
            while time.monotonic()<end and hotspot():
                print('ping',file=p.stdin,flush=True)
                if receive(p)!='ok':
                    raise ConnectionError()
                log('Laboratório autenticado · canal de controle ativo')
                time.sleep(2)
        except OSError:
            log('Canal interrompido · aguardando reconexão')
            time.sleep(2)
        finally:
            p.terminate()
            try:
                p.wait(2)
            except subprocess.TimeoutExpired:
                p.kill()
                p.wait()
    log('Teste encerrado')


if __name__=='__main__':
    if sys.argv[1:] == ['verify']:
        sys.exit(verify())
    client(sys.argv[1])
