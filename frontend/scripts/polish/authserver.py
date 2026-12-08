"""
Minimal SSH server for password and keyboard-interactive auth tests (needs python3-asyncssh).

    authserver.py <port> <host-key> <password> <answer1> <answer2>

User `pw` authenticates with the password, user `ki` with keyboard-interactive (two prompts,
"Favourite colour:" and "Answer:"). The shell prints "auth-ok <user> via <method>", then echoes
each line as "echo: <line>".
"""
import asyncio
import sys

import asyncssh

PORT, HOST_KEY, PASSWORD, ANSWER1, ANSWER2 = int(sys.argv[1]), sys.argv[2], sys.argv[3], sys.argv[4], sys.argv[5]


class Server(asyncssh.SSHServer):
    def connection_made(self, conn):
        self.conn = conn

    def begin_auth(self, username):
        return True

    def password_auth_supported(self):
        return True

    def validate_password(self, username, password):
        ok = username == 'pw' and password == PASSWORD
        if ok:
            self.conn.set_extra_info(method='password')
        return ok

    def kbdint_auth_supported(self):
        return True

    def get_kbdint_challenge(self, username, lang, submethods):
        if username != 'ki':
            return False
        return ('Probe login', 'Answer the questions', '', [('Favourite colour: ', True), ('Answer: ', False)])

    def validate_kbdint_response(self, username, responses):
        ok = list(responses) == [ANSWER1, ANSWER2]
        if ok:
            self.conn.set_extra_info(method='keyboard-interactive')
        return ok


async def shell(process):
    user = process.get_extra_info('username')
    method = process.channel.get_connection().get_extra_info('method')
    process.stdout.write(f'auth-ok {user} via {method}\r\n')
    while True:
        try:
            line = await process.stdin.readline()
        except asyncssh.TerminalSizeChanged:
            continue
        except asyncssh.BreakReceived:
            break
        if not line:
            break
        line = line.rstrip('\r\n')
        if line == 'exit':
            break
        process.stdout.write(f'echo: {line}\r\n')
    process.exit(0)


async def main():
    await asyncssh.create_server(Server, '127.0.0.1', PORT, server_host_keys=[HOST_KEY],
                                 process_factory=shell, line_editor=True)
    await asyncio.Future()

asyncio.run(main())
