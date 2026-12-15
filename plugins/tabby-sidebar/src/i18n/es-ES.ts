/**
 * Spanish table — keys are the English source strings used in the code.
 * See fr-FR.ts for how these tables are kept in step with the code.
 *
 * Formal register throughout (no "tú"), matching the project's chosen tone.
 */
const es_ES: Record<string, string> = {
    // Labels shared across the sidebar
    'Rename...': 'Renombrar...',
    // "Borrar" rather than "Eliminar": the Spanish catalog Tabby already
    // ships translates the "Delete" msgid as "Borrar" (`lint:i18n` flagged
    // the mismatch as ÉCRASE TABBY) — aligned here and kept consistent
    // across every delete-related string below, for terminology
    // consistency.
    'Delete': 'Borrar',
    'Folder': 'Carpeta',
    'Connecting...': 'Conectando...',
    'Name': 'Nombre',

    // confirmModal.component.ts/.pug
    'Confirm': 'Confirmar',
    'Cancel': 'Cancelar',

    // noteModal.component.pug
    'Note: {name}': 'Nota — {name}',
    'Restart commands, maintenance reminders, ticket numbers…': 'Comandos de reinicio, recordatorios de mantenimiento, números de ticket…',
    'Clearing the field removes the note.': 'Vaciar el campo elimina la nota.',
    'Save': 'Guardar',

    // pasteGroupModal.component.ts/.pug
    'Paste the folder: {name}': 'Pegar la carpeta — {name}',
    'A folder named <strong>{name}</strong> already exists at the root.': 'Ya existe una carpeta llamada <strong>{name}</strong> en la raíz.',
    'To paste: {folders, plural, one {# folder} other {# folders}}, {profiles, plural, one {# profile} other {# profiles}}.':
        'A pegar: {folders, plural, one {# carpeta} other {# carpetas}}, {profiles, plural, one {# perfil} other {# perfiles}}.',
    'Removed from the export: {info}. Re-enter after pasting.': 'Retirado de la exportación: {info}. Debe volver a introducirse tras pegar.',
    'Paste alongside': 'Pegar al lado',
    'A new folder "{name}". Nothing existing is touched.': 'Una nueva carpeta "{name}". Nada de lo existente se modifica.',
    'Merge into the existing folder': 'Fusionar en la carpeta existente',
    'Profiles and subfolders added to "{name}". Duplicates are not detected.': 'Perfiles y subcarpetas añadidos a "{name}". No se detectan los duplicados.',

    // snippetsModal.component.pug
    'Snippets: {name}': 'Snippets — {name}',
    'No snippets.': 'Sin snippets.',
    'Variables and behaviour of this snippet here': 'Variables y comportamiento de este snippet aquí',
    'Remove from here: stays in the library': 'Quitar de aquí — permanece en la biblioteca',
    'Detach': 'Desvincular',
    'Variables': 'Variables',
    'Required, not filled in.': 'Obligatoria, sin rellenar.',
    '"{value}" contains a space and is not quoted. Write "{token}" in the command, or quote the value here.':
        '"{value}" contiene un espacio y no está entre comillas. Escriba "{token}" en el comando, o ponga el valor entre comillas aquí.',
    'Behaviour': 'Comportamiento',
    'On click': 'Al hacer clic',
    'Follow (run)': 'Seguir (ejecutar)',
    'Follow (write)': 'Seguir (escribir)',
    'Write without confirming': 'Escribir sin confirmar',
    'Write and run': 'Escribir y ejecutar',
    'Without a session': 'Sin sesión',
    'Follow (launch)': 'Seguir (lanzar)',
    'Follow (do nothing)': 'Seguir (no hacer nada)',
    'Do nothing': 'No hacer nada',
    'Launch the session': 'Lanzar la sesión',
    'Wait': 'Espera',
    'to fill in': 'a rellenar',
    'follow': 'seguir',
    'Inherited': 'Heredados',
    'Reactivate here': 'Reactivar aquí',
    'No longer offer here: stays attached to the folder': 'Dejar de ofrecer aquí — permanece vinculado a la carpeta',
    'Reactivate': 'Reactivar',
    'Disable here': 'Desactivar aquí',
    'Available snippets': 'Snippets disponibles',
    'Attach here': 'Vincular aquí',
    'Attach': 'Vincular',
    'Inherit (run)': 'Heredar (ejecutar)',
    'Inherit (write)': 'Heredar (escribir)',
    'Inherit (launch)': 'Heredar (lanzar)',
    'Inherit (do nothing)': 'Heredar (no hacer nada)',
    'Inherited from the content of the folder.': 'Heredado del contenido de la carpeta.',
    'Manage the library': 'Gestionar la biblioteca',
    'Close': 'Cerrar',

    // transfers.component.pug — header, per-row states and tooltips (lot 3)
    'Transfers': 'Transferencias',
    'Clear the list — running transfers will be cancelled': 'Vaciar la lista — las transferencias en curso se cancelarán',
    'Transfer finished — the system is still placing the file at its destination. The shown duration is an estimate: nothing signals when this copy ends.': 'Transferencia terminada — el sistema termina de colocar el archivo en su destino. La duración mostrada es una estimación: nada señala el final de esta copia.',
    'handing over to the system…': 'entrega al sistema…',
    'cancelled': 'cancelada',
    'interrupted at {percent} %': 'interrumpida al {percent} %',
    'incomplete at destination': 'incompleta en destino',
    'Estimated time remaining': 'Tiempo restante estimado',
    'Elapsed time': 'Tiempo transcurrido',
    'Cancel this transfer and remove it': 'Cancelar esta transferencia y quitarla',
    'Remove from the list': 'Quitar de la lista',
    'Resume this download': 'Reanudar esta descarga',

    // transfers.component.ts — confirmations
    'Cancel "{name}" while it is running?': '¿Cancelar « {name} » en curso?',
    'Cancel the transfer': 'Cancelar la transferencia',
    'One transfer is still running. Clearing the list will cancel it. Continue?': 'Una transferencia sigue en curso. Vaciar la lista la cancelará. ¿Continuar?',
    '{count} transfers are still running. Clearing the list will cancel them. Continue?': '{count} transferencias siguen en curso. Vaciar la lista las cancelará. ¿Continuar?',
    'Clear and cancel': 'Vaciar y cancelar',

    // transfersRegistry.service.ts — badge, breakdown tooltip, row tooltip
    'Session: {label}': 'Sesión: {label}',
    'Belongs to another session ({label})': 'Pertenece a otra sesión ({label})',
    '{count} running': '{count} en curso',
    '{count, plural, one {# finished} other {# finished}}': '{count, plural, one {# terminada} other {# terminadas}}',
    '{count, plural, one {# cancelled} other {# cancelled}}': '{count, plural, one {# cancelada} other {# canceladas}}',
    '{count, plural, one {# interrupted} other {# interrupted}}': '{count, plural, one {# interrumpida} other {# interrumpidas}}',
    '{count, plural, one {# incomplete at destination} other {# incomplete at destination}}': '{count, plural, one {# incompleta en destino} other {# incompletas en destino}}',

    // sidebarTree.component.pug — view tabs, live sessions, recents, tunnels (lot 3)
    'Active sessions': 'Sesiones activas',
    'Recently launched': 'Recientes',
    'Active tunnels': 'Túneles activos',
    'resuming…': 'reanudando…',
    'not restored': 'no restablecido',
    'Open {url} in the browser': 'Abrir {url} en el navegador',
    'Go to the session': 'Ir a la sesión',

    // sidebarTree.component.pug — workspace bar, filter, selection, hidden items
    'All': 'Todos',
    'New workspace': 'Nuevo espacio de trabajo',
    'Filter (Ctrl+F)': 'Filtrar (Ctrl+F)',
    'Hidden items in this workspace': 'Elementos ocultos en este espacio de trabajo',
    'Collapse all': 'Contraer todo',
    'Expand all': 'Expandir todo',
    '{count, plural, one {# profile selected} other {# profiles selected}}': '{count, plural, one {# perfil seleccionado} other {# perfiles seleccionados}}',
    'Clear the selection': 'Cancelar la selección',
    'Drag the selection, or right-click the destination folder': 'Arrastre la selección o haga clic derecho en la carpeta de destino',
    'No hidden items in this workspace.': 'Ningún elemento oculto en este espacio de trabajo.',
    'Show again': 'Volver a mostrar',

    // sidebarTree.component.pug — profile row badges
    'Connected': 'Conectado',
    'Disconnected': 'Desconectado',
    'No session': 'Ninguna sesión',
    '{count} tunnel(s) mounted on this session': '{count} túnel(es) montado(s) en esta sesión',
    '{count} tunnel(s) configured: mounted when the session launches': '{count} túnel(es) configurado(s): se montan al iniciar la sesión',
    'Upload in progress': 'Envío en curso',
    'Download in progress': 'Recepción en curso',

    // sidebarTree.component.pug — context menus
    'Move the selection here ({count})': 'Mover la selección aquí ({count})',
    'Launch all sessions': 'Iniciar todas las sesiones',
    'Edit the note...': 'Editar la nota...',
    'Add a note...': 'Añadir una nota...',
    'Remove from favorites': 'Quitar de favoritos',
    'Add to favorites': 'Añadir a favoritos',
    'New folder...': 'Nueva carpeta...',
    'New profile...': 'Nuevo perfil...',
    'Change the icon...': 'Cambiar el icono...',
    'Copy the structure (JSON)': 'Copiar la estructura (JSON)',
    'Copy without credentials': 'Copiar sin las credenciales',
    'Hide in this workspace': 'Ocultar en el espacio de trabajo',
    'Paste the folder': 'Pegar el grupo',
    'Profile tunnels...': 'Túneles del perfil...',
    'Edit...': 'Editar...',
    'Duplicate': 'Duplicar',

    // sidebarTree.component.pug — icon picker
    'Choose an icon': 'Elegir un icono',
    'Remove the icon': 'Quitar el icono',
    'Favorites': 'Favoritos',
    'Right-click an icon: "Add to favorites"': 'Clic derecho en un icono → «Añadir a favoritos»',
    'Recently used': 'Recientes',
    'Search (e.g. server, folder, star...)': 'Buscar (ej.: server, folder, star...)',
    'Import from an SVG...': 'Importar desde un SVG...',
    'Apply the SVG': 'Aplicar el SVG',

    // sidebarTree.component.pug — icon picker, dashboard-icons variant dots
    'Default variant': 'Variante predeterminada',
    'Light variant': 'Variante clara',
    'Dark variant': 'Variante oscura',

    // sidebarTree.component.pug — rename/create popups
    'Rename': 'Renombrar',
    'New folder': 'Nueva carpeta',
    'Folder name': 'Nombre de la carpeta',
    'Create': 'Crear',

    // sidebarTree.component.pug — profile tunnels popup
    'Tunnels: {name}': 'Túneles — {name}',
    'No tunnels configured on this profile.': 'Ningún túnel configurado en este perfil.',
    'Double-click to edit this tunnel': 'Doble clic para editar este túnel',
    'Delete this tunnel': 'Eliminar este túnel',
    'This tunnel is currently mounted on the open session. Deleting it here would remove its configuration without cutting the tunnel, which would keep running until the session closes. Close the session to be able to delete it.':
        'Este túnel está montado en la sesión abierta. Eliminarlo aquí quitaría su configuración sin cortar el túnel, que seguiría funcionando hasta el cierre de la sesión. Cierre la sesión para poder eliminarlo.',
    'Listening port': 'Puerto de escucha',
    'Target host': 'Host de destino',
    'Target port': 'Puerto de destino',
    'Description (optional)': 'Descripción (opcional)',
    'Add the tunnel': 'Añadir el túnel',
    'Takes effect at the next session launch.': 'Surte efecto en el próximo inicio de la sesión.',

    // sidebarTree.component.pug — profile/workspace popups, footer
    'New Profile': 'Nuevo perfil',
    'Delete the profile': 'Eliminar el perfil',
    'Delete "{name}"? This action is irreversible.': '¿Eliminar «{name}»? Esta acción es irreversible.',
    'Icon...': 'Icono...',
    'Color...': 'Color...',
    'Copy (JSON)': 'Copiar (JSON)',
    'Manage this workspace': 'Gestionar este espacio de trabajo',
    'New workspace...': 'Nuevo espacio de trabajo...',
    'Workspace name': 'Nombre del espacio de trabajo',
    'Import from the clipboard': 'Importar del portapapeles',
    'Rename the workspace': 'Renombrar el espacio de trabajo',
    'Workspace color': 'Color del espacio de trabajo',
    'Remove the color': 'Quitar el color',
    'Delete the workspace': 'Eliminar el espacio de trabajo',
    'Delete "{name}"? Hidden profiles and folders become visible everywhere else. This action is irreversible.':
        '¿Eliminar «{name}»? Los perfiles y carpetas ocultos vuelven a ser visibles en el resto. Esta acción es irreversible.',

    // sidebarTree.component.ts — snippets notices, workspaces, pinned group
    'Variables to fill in on "{name}"': 'Variables por rellenar en «{name}»',
    '{detail}: right-click the profile, "Snippets", then the snippet settings button.': '{detail}: clic derecho en el perfil, «Snippets…» y luego el botón de ajustes del snippet.',
    'This folder contains no profile to launch': 'Esta carpeta no contiene ningún perfil que iniciar',
    'The clipboard does not hold an exported workspace.': 'El portapapeles no contiene un espacio de trabajo exportado.',
    'Imported workspace': 'Espacio de trabajo importado',
    'Workspace "{name}" imported.': 'Espacio de trabajo «{name}» importado.',
    'Workspace "{name}" copied.': 'Espacio de trabajo «{name}» copiado.',
    'Pinned': 'Anclados',
    '"{name}" expects a value': '«{name}» espera un valor',
    '{list}: to fill in under "Snippets".': '{list}: por rellenar en «Snippets…».',
    '"{name}" has no open session': '«{name}» no tiene una sesión abierta',
    'The session of "{name}" did not open': 'La sesión de «{name}» no se abrió',

    // sidebarTree.component.ts — session tooltips, uptime units (only the day unit varies)
    'Transfers: {count} running, total speed {speed}': 'Transferencias: {count} en curso, velocidad total {speed}',
    'Transfers: {count} running': 'Transferencias: {count} en curso',
    '{d}d {h}h': '{d}d {h}h',
    '{d} d {h} h': '{d} d {h} h',

    // sidebarTree.component.ts — tunnels (rows, hints, editor)
    '{detail}: session cut, tunnel waiting to resume': '{detail}: sesión cortada, túnel a la espera de reanudación',
    '{detail}: not restored after the reconnection. Only the tunnels saved in the profile are remounted; a tunnel added on the fly disappears with its session.':
        '{detail}: no restablecido tras la reconexión. Solo se vuelven a montar los túneles guardados en el perfil; un túnel añadido sobre la marcha desaparece con la sesión.',
    'Tunnel {detail} already mounted by {owner}: duplicate dismounted ({session})': 'Túnel {detail} ya montado por {owner}: duplicado desmontado ({session})',
    'Listens on the remote server. The destination is resolved from your PC.': 'Escucha en el servidor remoto. El destino se resuelve desde su PC.',
    'Opens a SOCKS proxy on your PC, with no fixed destination.': 'Abre un proxy SOCKS en su PC, sin destino fijo.',
    'Listens on your PC. The destination is resolved from the server, so "localhost" there means the server.':
        'Escucha en su PC. El destino se resuelve desde el servidor: «localhost» designa allí al servidor.',
    'Enter a listening port.': 'Indique un puerto de escucha.',
    'Enter the destination host and port.': 'Indique el host y el puerto de destino.',
    'Tunnel updated': 'Túnel modificado',
    'Tunnel saved': 'Túnel guardado',
    'The current session keeps the old one until it is relaunched.': 'La sesión en curso conserva el anterior hasta que se reinicie.',
    'It will be mounted at the next launch of this session.': 'Se montará en el próximo inicio de esta sesión.',
    'This tunnel is mounted on the current session. Close the session to be able to delete it.': 'Este túnel está montado en la sesión en curso. Cierre la sesión para poder eliminarlo.',

    // sidebarTree.component.ts — selection moves, folder ops, sharing
    'No group': 'Sin grupo',
    '{count} profiles moved to "{where}"': '{count} perfiles movidos a «{where}»',
    'Profile moved to "{where}"': 'Perfil movido a «{where}»',
    'Moving the folder failed': 'No se pudo mover la carpeta',
    'SVG rejected.': 'SVG rechazado.',
    'No provider handles "{name}": opening the settings': 'Ningún proveedor gestiona «{name}»: se abren los ajustes',
    '{name} - Copy': '{name} - Copia',
    'Folder "{name}" copied: {folders, plural, one {# folder} other {# folders}}, {profiles, plural, one {# profile} other {# profiles}}.':
        'Carpeta «{name}» copiada: {folders, plural, one {# carpeta} other {# carpetas}}, {profiles, plural, one {# perfil} other {# perfiles}}.',
    'Removed: {purged}.': 'Retirado: {purged}.',
    'The clipboard does not hold a shared folder.': 'El portapapeles no contiene una carpeta compartida.',
    'Pasted folder': 'Carpeta pegada',
    'Folder "{name}" pasted: {folders, plural, one {# folder} other {# folders}}, {profiles, plural, one {# profile} other {# profiles}}.':
        'Carpeta «{name}» pegada: {folders, plural, one {# carpeta} other {# carpetas}}, {profiles, plural, one {# perfil} other {# perfiles}}.',
    'Removed at export: {purged}. To be re-entered.': 'Retirado al exportar: {purged}. Por reintroducir.',
    '{count, plural, one {Profile type not installed} other {Profile types not installed}}: {list}.':
        '{count, plural, one {Tipo de perfil no instalado} other {Tipos de perfil no instalados}}: {list}.',
    'This JSON still carried secrets its own header declared removed.': 'Este JSON aún contenía secretos que su propia cabecera declaraba retirados.',
    'Removed at paste: {purged}.': 'Retirado al pegar: {purged}.',
    '{count, plural, one {# subfolder} other {# subfolders}}': '{count, plural, one {# subcarpeta} other {# subcarpetas}}',
    '{count, plural, one {# profile} other {# profiles}}': '{count, plural, one {# perfil} other {# perfiles}}',
    '{a} and {b}': '{a} y {b}',
    'current': 'actual',
    'This content is hidden in the workspace "{name}".': 'Este contenido está oculto en el espacio de trabajo «{name}».',
    'Cannot delete "{name}"': 'No se puede eliminar «{name}»',
    'This folder still contains {reasons}.{hint} Empty it first.': 'Esta carpeta aún contiene {reasons}.{hint} Vacíela primero.',

    // settingsTab.component.ts — nav + general page
    'General': 'General',
    // settingsTab.component.tsx: page tabs, groups and the Built-in folder
    'Search': 'Búsqueda',
    'Appearance': 'Apariencia',
    'Folders': 'Carpetas',
    'Panels': 'Paneles',
    'Profile tools': 'Herramientas de perfiles',
    'Local session': 'Sesión local',
    'Hide the Built-in folder': 'Ocultar la carpeta Integrados',
    'Its profiles stay in the New profile menu, the recent profiles and the active sessions.': 'Sus perfiles siguen en el menú Nuevo perfil, los perfiles recientes y las sesiones activas.',
    'The shells and profiles Tabby provides itself, in the tree and the search.': 'Los shells y perfiles que Tabby proporciona, en el árbol y la búsqueda.',
    'Show the sidebar': 'Mostrar la barra lateral',
    'Removes the sidebar without uninstalling anything.': 'Quita la barra lateral sin desinstalar nada.',
    'Untick to hide it; this page stays reachable.': 'Desmarque para ocultarla; esta página sigue accesible.',
    'Hide the Tabby transfers menu': 'Ocultar el menú de transferencias de Tabby',
    'Otherwise the native Tabby menu opens on every transfer.': 'Si no, el menú nativo de Tabby se abre en cada transferencia.',
    'The sidebar panel already shows the same transfers.': 'El panel de la barra lateral ya muestra las mismas transferencias.',
    'Hide the .ssh/config folder': 'Ocultar la carpeta .ssh/config',
    'Those servers stay in the recent profiles, the active sessions and Pinned.': 'Esos servidores siguen en los perfiles recientes, las sesiones activas y Anclados.',
    'The folder Tabby imports from ~/.ssh/config, in the tree and the search.': 'La carpeta que Tabby importa de ~/.ssh/config, en el árbol y la búsqueda.',
    'Wrap long names': 'Nombres largos en varias líneas',
    'With two lines at most, the full name stays in the tooltip.': 'Con dos líneas como máximo, el nombre completo queda en la información emergente.',
    'No, one line': 'No, una línea',
    'Up to two lines': 'Dos líneas como máximo',
    'No line limit': 'Sin límite de líneas',
    'Profiles, folders, recents, sessions and tunnels.': 'Perfiles, carpetas, recientes, sesiones y túneles.',
    'Compact rows': 'Filas compactas',
    'Icons and the wrapping of long names are kept.': 'Se mantienen los iconos y el ajuste de los nombres largos.',
    'Shorter profile and folder rows, with a narrower indent.': 'Filas de perfiles y carpetas más bajas, con menos sangría.',

    // settingsTab.component.ts — features page
    'Mirrors the state of Tabby port forwarding.': 'Refleja el estado del reenvío de puertos de Tabby.',
    'Port forwarding panel and badges on the profiles.': 'Panel de redirecciones de puertos e insignias en los perfiles.',
    'Unavailable on this version of Tabby. Your setting is kept.': 'No disponible en esta versión de Tabby. Su ajuste se conserva.',
    'Workspaces': 'Espacios de trabajo',
    '"All" excludes nothing; the filter bar searches everywhere.': '«Todos» no excluye nada; la barra de filtrado busca en todas partes.',
    'Workspace bar, above the list.': 'Barra de espacios de trabajo, encima de la lista.',
    'Active': 'Activos',
    'Only the profiles with an open tab': 'Solo los perfiles con una pestaña abierta',
    'No open session in this view.': 'Ninguna sesión abierta en esta vista.',
    '"Active" tab': 'Pestaña «Activos»',
    'A disconnected tab still counts as open.': 'Una pestaña desconectada cuenta como abierta.',
    'Narrows the selected workspace to the profiles with an open tab, workspaces on or off.': 'Reduce el espacio de trabajo seleccionado a los perfiles con una pestaña abierta, con o sin espacios de trabajo.',
    'Presentation': 'Presentación',
    'Tabs or a compact list, as you prefer.': 'Pestañas o lista compacta, a elegir.',
    'Changes how the workspace bar is displayed.': 'Cambia la presentación de la barra de espacios de trabajo.',
    'Tabs (wrap onto new lines)': 'Pestañas (pasan de línea)',
    'Dropdown list': 'Lista desplegable',
    'Filter bar': 'Barra de filtrado',
    'Searches the name, description, host and username.': 'Busca el nombre, la descripción, el host y el usuario.',
    'Search field and shortcut': 'Campo de búsqueda y atajo',
    'Shift+Enter opens a split': 'Mayús+Intro abre una división',
    'Enter opens the highlighted result in a new tab; the arrows move the highlight.': 'Intro abre el resultado resaltado en una pestaña nueva; las flechas mueven el resaltado.',
    'Side of the active tab where the new pane opens.': 'Lado de la pestaña activa donde se abre el nuevo panel.',
    'To the right': 'A la derecha',
    'Below': 'Debajo',
    'To the left': 'A la izquierda',
    'Above': 'Encima',
    'Clear the search after a launch': 'Borrar la búsqueda tras un lanzamiento',
    'Approximate search': 'Búsqueda aproximada',
    'Off, the search looks for the exact text, whatever the case.': 'Desactivada, la búsqueda busca el texto exacto, sin distinguir mayúsculas.',
    'Also finds the letters in order, even far apart.': 'También encuentra las letras en orden, aunque estén separadas.',
    'Profile list': 'Lista de perfiles',
    'Otherwise the results stay, to open several connections in a row.': 'Si no, los resultados se quedan, para abrir varias conexiones seguidas.',
    'A library of commands attached to profiles and folders.': 'Biblioteca de comandos asociados a perfiles y carpetas.',
    'The "Snippets" entry of the right click and its dedicated tab.': 'Entrada «Snippets…» del clic derecho y pestaña dedicada.',
    'Notes': 'Notas',
    'A free-form memo per profile or folder.': 'Una nota libre por perfil o carpeta.',
    'The "note" entry of the right click and its badge.': 'Entrada «nota» del clic derecho e insignia asociada.',

    // Tags (tagsModal.component.pug, sidebarTree.component.pug, settingsTab.component.ts)
    'Tags of {name}': 'Etiquetas de {name}',
    'prod, web, backup': 'prod, web, copia',
    'Separate the tags with commas or line breaks. Clearing the field removes them all.': 'Separa las etiquetas con comas o saltos de línea. Vaciar el campo las elimina todas.',
    'Edit the tags...': 'Editar las etiquetas...',
    'Add tags...': 'Añadir etiquetas...',
    'Tags': 'Etiquetas',
    'Short labels per profile, colored from their text. Off, they are kept for later.': 'Etiquetas cortas por perfil, coloreadas según su texto. Desactivadas, se conservan.',
    'The "tags" entry of the right click, the pills after the name and the search in tags.': 'Entrada «etiquetas» del clic derecho, las insignias tras el nombre y la búsqueda en etiquetas.',

    'Recent profiles': 'Perfiles recientes',
    'The 5 most recently launched profiles, all types together.': 'Los 5 últimos perfiles iniciados, de todos los tipos.',
    'A list shown under the active sessions.': 'Lista mostrada bajo las sesiones activas.',
    'One row per pane, not per tab.': 'Una línea por panel, no por pestaña.',
    'Open SSH connections, at the top or bottom of the sidebar.': 'Conexiones SSH abiertas, en la parte superior o inferior de la barra lateral.',
    'Latency probe, in seconds': 'Medición de latencia, en segundos',
    'A round trip over the SSH connection, not an ICMP ping.': 'Ida y vuelta por la conexión SSH, no un ping ICMP.',
    'Colors the dot of each session. 0 disables.': 'Colorea el punto de cada sesión. 0 desactiva.',

    // settingsTab.component.ts — transfers block
    'Transfer manager': 'Gestor de transferencias',
    'Mirrors the transfers of the SFTP panel of SSH tabs.': 'Refleja las transferencias del panel SFTP de las pestañas SSH.',
    'Panel shown at the bottom of the sidebar.': 'Panel mostrado en la parte inferior de la barra lateral.',

    // settingsTab.component.ts — snippet library
    'A command written once, usable everywhere it is attached.': 'Un comando escrito una vez, utilizable allí donde esté asociado.',
    'No snippets yet.': 'Ningún snippet por ahora.',
    '{count} snippet(s) attached to nothing.': '{count} snippet(s) sin asociar a nada.',
    'Detached from the sidebar, they stay here until deleted.': 'Desvinculados desde la barra lateral, permanecen aquí hasta su eliminación.',
    'attached to {count} item(s)': 'asociado a {count} elemento(s)',
    'attached nowhere': 'sin asociar',
    'Modify': 'Editar',
    'New snippet': 'Nuevo snippet',
    'What the context menu shows.': 'Lo que muestra el menú contextual.',
    'Restart nginx': 'Reiniciar nginx',
    'Command': 'Comando',
    'Use': 'Utilice',
    'for a required value, or': 'para un valor requerido, o',
    'for a default value.': 'para un valor por defecto.',
    'Changes the command on the {count} existing attachment(s).': 'Modifica el comando en los {count} vínculo(s) existentes.',
    'Delete the snippet "{name}"? It is attached to {count} item(s), which will lose it.': '¿Eliminar «{name}»? Está asociado a {count} elemento(s), que lo perderán.',
    'Delete the snippet "{name}"?': '¿Eliminar «{name}»?',

    // profileModal.ts — PROFILE_MODAL_UNAVAILABLE
    'The Tabby profile window has changed — profile creation and editing are unavailable in this version':
        'La ventana de perfil de Tabby ha cambiado — creación y edición de perfiles no disponibles en esta versión',

    // groupShare.ts — parsePayload() errors, describePurge() clauses
    'The clipboard is empty.': 'El portapapeles está vacío.',
    'The clipboard content is too large to be a shared folder.': 'El contenido del portapapeles es demasiado grande para ser una carpeta compartida.',
    'The clipboard does not contain JSON — copy a folder from the sidebar first.': 'El portapapeles no contiene JSON — copie antes una carpeta desde la barra lateral.',
    'The clipboard does not contain a shared folder.': 'El portapapeles no contiene una carpeta compartida.',
    'This JSON was not produced by "Copy the structure" from this sidebar.': 'Este JSON no fue generado por «Copiar la estructura» desde esta barra lateral.',
    'This folder was exported by a newer version of the plugin (format {version}).': 'Esta carpeta fue exportada por una versión más reciente del plugin (formato {version}).',
    'This shared folder is incomplete: it contains no group.': 'Esta carpeta compartida está incompleta: no contiene ningún grupo.',
    '{count, plural, one {# password} other {# passwords}}': '{count, plural, one {# contraseña} other {# contraseñas}}',
    '{count, plural, one {# login script} other {# login scripts}}': '{count, plural, one {# script de inicio de sesión} other {# scripts de inicio de sesión}}',
    '{count, plural, one {# vault key} other {# vault keys}}': '{count, plural, one {# clave de la caja fuerte} other {# claves de la caja fuerte}}',
    '{count, plural, one {# key path} other {# key paths}}': '{count, plural, one {# ruta de clave} other {# rutas de clave}}',
    '{count, plural, one {# credential} other {# credentials and routes}}': '{count, plural, one {# credencial} other {# credenciales y rutas}}',
    '{count, plural, one {# sensitive field} other {# sensitive fields}}': '{count, plural, one {# campo sensible} other {# campos sensibles}}',
    '{count, plural, one {# proxy command} other {# proxy commands}}': '{count, plural, one {# comando proxy} other {# comandos proxy}}',
    '{count, plural, one {# unrecognised option} other {# unrecognised options}}': '{count, plural, one {# opción no reconocida} other {# opciones no reconocidas}}',
    '{count, plural, one {# profile of an unsupported type} other {# profiles of an unsupported type}}': '{count, plural, one {# perfil de tipo no compatible} other {# perfiles de tipo no compatible}}',

    // workspaceShare.ts — parseWorkspacePayload() errors
    'The clipboard content is too large to be an exported workspace.': 'El contenido del portapapeles es demasiado grande para ser un workspace exportado.',
    'The clipboard does not contain JSON — copy an exported workspace first.': 'El portapapeles no contiene JSON — copie antes un workspace exportado.',
    'The clipboard does not contain an exported workspace.': 'El portapapeles no contiene un workspace exportado.',
    'This workspace was exported by a newer version of the plugin (format {version}).': 'Este workspace fue exportado por una versión más reciente del plugin (formato {version}).',
    'This exported workspace is incomplete.': 'Este workspace exportado está incompleto.',

    // svgSanitizer.ts — sanitizeSvgIcon()
    'The SVG is empty.': 'El SVG está vacío.',
    'SVG too large (limit: {limit} characters).': 'SVG demasiado grande (límite: {limit} caracteres).',
    'Invalid SVG, or entirely rejected by sanitisation.': 'SVG no válido, o completamente rechazado por la sanitización.',
    'The root must be a single <svg> tag.': 'La raíz debe ser una única etiqueta <svg>.',
    '{count} disallowed element(s) or attribute(s) removed.': '{count} elemento(s) o atributo(s) no permitido(s) eliminados.',

    // sidebarTree.component.pug — submenús laterales "Manage"/"More" (menús de carpeta y de perfil)
    'Manage': 'Gestionar',
    'More': 'Más',

    // settingsTab.component.ts — encabezado de la página, calcado de Better Vault
    'Sidebar': 'Barra lateral',
    'Every block below can be switched off; the sidebar itself can too.': 'Cada bloque siguiente se puede desactivar; la barra lateral también.',

    // Toasts, dialogs and captions that used to be hard-coded in French
    'tabby-sidebar cannot start on this version of Tabby — see the console for details': 'tabby-sidebar no puede iniciarse en esta versión de Tabby — vea la consola para más detalles',
    'tabby-sidebar: {lost} — unavailable on this version of Tabby': 'tabby-sidebar: {lost} — no disponible en esta versión de Tabby',
    'the sidebar itself': 'la propia barra lateral',
    'active sessions and tunnels': 'las sesiones activas y los túneles',
    'profile creation and editing': 'la creación y edición de perfiles',
    'Insert a line break': 'Insertar un salto de línea',
    'Filter the sidebar profiles': 'Filtrar los perfiles de la barra lateral',
    'Show or hide the sidebar': 'Mostrar u ocultar la barra lateral',
    'Collapse the sidebar': 'Contraer la barra lateral',
    'Expand the sidebar': 'Expandir la barra lateral',
    'Hide the sidebar': 'Ocultar la barra lateral',
    'Collapse or expand the sidebar': 'Contraer o expandir la barra lateral',
    'here': 'aquí',
    'folder': 'carpeta',
    'profile': 'perfil',
    'snippet default': 'valor por defecto del snippet',

    // sidebarTree / folderTransferModal: folder move and copy without dragging
    'Move folder...': 'Mover carpeta...',
    'Copy folder...': 'Copiar carpeta...',
    'Move folder': 'Mover carpeta',
    'Copy folder': 'Copiar carpeta',
    'Choose a destination and confirm. All subfolders and profiles are included.': 'Elige un destino y confirma. Se incluyen todas las subcarpetas y los perfiles.',
    'Destination folder': 'Carpeta de destino',
    'Choose a destination': 'Elegir un destino',
    'Top level (no folder)': 'Nivel superior (sin carpeta)',
    'Copies retain saved connection settings and credentials.': 'Las copias conservan los ajustes de conexión y las credenciales guardadas.',
    'Confirm move': 'Confirmar traslado',
    'Confirm copy': 'Confirmar copia',
    'The folder is no longer available.': 'La carpeta ya no está disponible.',
    'No other destination is available.': 'No hay otro destino disponible.',
    'The selected folder or destination is no longer available.': 'La carpeta seleccionada o su destino ya no están disponibles.',
    'Folder "{name}" moved to "{destination}".': 'Carpeta «{name}» movida a «{destination}».',
    'Folder "{name}" copied to "{destination}".': 'Carpeta «{name}» copiada a «{destination}».',
    'Could not move folder "{name}".': 'No se pudo mover la carpeta «{name}».',
    'Could not copy folder "{name}".': 'No se pudo copiar la carpeta «{name}».',

    'Some changes may already be saved; check the destination.': 'Es posible que algunos cambios ya se hayan guardado; comprueba la carpeta de destino.',
}

export default es_ES
