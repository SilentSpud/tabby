import * as yaml from 'js-yaml'
import { ConfigProvider } from './api/configProvider'
import { Platform } from './api/hostApp'
import defaultsYaml from './configDefaults.yaml?raw'
import macosYaml from './configDefaults.macos.yaml?raw'
import windowsYaml from './configDefaults.windows.yaml?raw'
import linuxYaml from './configDefaults.linux.yaml?raw'
import webYaml from './configDefaults.web.yaml?raw'

const parse = (text: string): any => yaml.load(text) ?? {}

/** @hidden */
export class CoreConfigProvider extends ConfigProvider {
    platformDefaults = {
        [Platform.macOS]: parse(macosYaml),
        [Platform.Windows]: parse(windowsYaml),
        [Platform.Linux]: parse(linuxYaml),
        [Platform.Web]: parse(webYaml),
    }

    defaults = parse(defaultsYaml)
}
