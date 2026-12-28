# Tabby SSH Plugin

* SSH connection profiles and tabs
* SFTP panel
* port forwarding
* profile importers and private key locators

Using the API:

```ts
import { SSHProfileImporter } from 'tabby-ssh'
```

Registering your subclasses:

```ts
import { definePlugin } from 'tabby-core'

export default definePlugin({
    id: 'tabby-my-plugin',
    providers: [
        { provide: SSHProfileImporter, useClass: MyImporter, multi: true },
    ],
})
```
