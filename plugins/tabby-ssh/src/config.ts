import { ConfigProvider } from 'tabby-core'

/** @hidden */
export class SSHConfigProvider extends ConfigProvider {
    defaults = {
        ssh: {
            warnOnClose: false,
            winSCPPath: null,
            agentType: 'auto',
            agentPath: null,
            x11Display: null,
            knownHosts: [],
            verifyHostKeys: true,
        },
        hotkeys: {
            'restart-ssh-session': [],
            'launch-winscp': [],
            'open-sftp': [],
            'scp-upload': [],
            'scp-download': [],
        },
    }

    platformDefaults = { }
}

/** Shell snippets that report the working directory (docs/cwd-detection.md) */
export const CWD_DETECTION_HELP_URL = 'https://github.com/SilentSpud/tabby/blob/master/docs/cwd-detection.md'
