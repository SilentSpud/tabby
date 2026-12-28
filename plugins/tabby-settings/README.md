# Tabby Settings Plugin

* tabbed settings interface

Using the API:

```ts
import { SettingsTabProvider } from 'tabby-settings'
```

Registering your subclasses:

```ts
import { definePlugin } from 'tabby-core'

export default definePlugin({
    id: 'tabby-my-plugin',
    providers: [
        { provide: SettingsTabProvider, useClass: MySettingsTab, multi: true },
    ],
})
```
