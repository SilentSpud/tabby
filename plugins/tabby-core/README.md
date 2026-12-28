# Tabby Core Plugin

See also:

* [Settings plugin API](./settings/)
* [Terminal plugin API](./terminal/)
* [Local terminal API](./local/)
* [SSH plugin API](./ssh/)
* [Linkifier plugin API](./linkifier/)
* [Rust crates](./rust/) (rustdoc)

This module provides:

* tabbed interface services
* toolbar UI
* config file management
* hotkeys
* tab recovery
* logging
* theming

Using the API:

```ts
import { AppService, TabContextMenuItemProvider } from 'tabby-core'
```

Registering your subclasses:

```ts
import { definePlugin } from 'tabby-core'

export default definePlugin({
    id: 'tabby-my-plugin',
    providers: [
        { provide: TabContextMenuItemProvider, useClass: MyContextMenu, multi: true },
    ],
})
```
