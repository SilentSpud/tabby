# Tabby Local Plugin

* local shells

Using the API:

```ts
import { ShellProvider } from 'tabby-local'
```

Registering your subclasses:

```ts
import { definePlugin } from 'tabby-core'

export default definePlugin({
    id: 'tabby-my-plugin',
    providers: [
        { provide: ShellProvider, useClass: MyShellPlugin, multi: true },
    ],
})
```
