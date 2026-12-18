# Plugin Bible Text

## Tabla de contenidos
* [Resumen](#bibletext-overview)
* [Qué agrega](#bibletext-what-it-adds)
* [Cómo funciona](#bibletext-how-it-works)
* [Diapositiva de versículo bíblico en vivo](#bibletext-live-verse)
* [Descarga de más Biblias](#bibletext-downloads)
* [Carga de Biblias XML locales](#bibletext-local-xml)
* [Configuración de clave API ESV](#bibletext-esv-api-key)
* [Configuración](#bibletext-configuration)

---

<a id="bibletext-overview"></a>
## Resumen

El plugin Bible Text busca e inserta pasajes bíblicos como diapositivas markdown con formato.
Por sí solo no requiere ni habilita ninguna función de colaboración con espectadores.

---

<a id="bibletext-what-it-adds"></a>
## Qué agrega

- Diálogo de búsqueda de pasajes en el builder
- Selección de traducción (local y en línea)
- Formato de pasajes con texto de versículos y referencias
- Líneas de atribución para escritura insertada
- Una barra lateral **lector de la Biblia** para explorar/buscar traducciones locales por capítulo
- Un botón **Derechos de autor** en el lector que muestra la información de derechos de autor y de origen de la traducción abierta

---

<a id="bibletext-how-it-works"></a>
## Cómo funciona

El plugin puede leer datos bíblicos locales (traducciones `*.local`) y también consultar APIs en línea. Después de obtener los versículos, da formato al markdown y lo agrega al archivo de presentación seleccionado.

**Referencias.** El cuadro de referencia acepta un versículo (`John 3:16`), un rango o una lista (`John 3:16-18,20`) o un capítulo completo sin rango de versículos (`Psalm 3`). En un libro de un solo capítulo, un número suelto es un versículo (`Jude 3`).

**Encabezados.** Algunos capítulos tienen un encabezado que pertenece al texto pero no es un versículo numerado, como el título de un salmo. Las Biblias locales lo guardan como versículo 0 y lo muestran sin número. La casilla **Incluir el encabezado sobre el versículo 1 (p. ej. el título de un salmo)** (activada de forma predeterminada y recordada) lo coloca en su propia línea encima del versículo 1 *en la misma diapositiva*, siempre que el pasaje incluya el versículo 1, ya sea que hayas pedido `Psalm 3:1`, `Psalm 3:1-4` o el capítulo completo. Nunca se convierte en una diapositiva propia a menos que lo pidas (`Psalm 3:0`, que se muestra con la referencia `Psalm 3`). Las fuentes en línea no envían encabezados, así que la casilla se desactiva para ellas.

**Números de versículo.** Una Biblia local conserva el número real de cada versículo: un rango de versículos en la fuente (`3-4`) es un solo versículo con la etiqueta `3-4`, un versículo que la fuente no tiene simplemente no aparece, y no se rellena nada con versículos vacíos.

---

<a id="bibletext-live-verse"></a>
## Diapositiva de versículo bíblico en vivo

Mostrar un versículo en vivo en la pantalla durante un servicio (la diapositiva dinámica `:bibleverse:`,
los botones "presentar" de la barra lateral del lector y la entrega por Socket.IO) es un **plugin
independiente y opcional: [Live Bible Text](../../../bibletext-live/i18n/es/README.md)**. Se separó de este plugin
porque es una función de colaboración con espectadores: cualquiera que tenga el enlace de la presentación puede cambiar
lo que muestra cada diapositiva de versículo en vivo. Habilítalo en Settings si quieres esa función; las
funciones de búsqueda/inserción de esta página funcionan sin él.

La barra lateral del lector de la Biblia aquí sigue mostrando botones "presentar" por versículo, pero están deshabilitados
(con una nota) hasta que se habilite el plugin Live Bible Text.

---

<a id="bibletext-downloads"></a>
## Descarga de más Biblias

Una versión de lanzamiento incluye solo la Versión Rey Jacobo (King James), con el texto de 1769 de eBible.org y números Strong. Las demás traducciones se descargan cuando las pides:

- **Configuración inicial:** el paso *Traducciones Bíblicas* muestra grupos de idiomas como casillas con un botón **Descargar las Biblias Seleccionadas**, además de un botón **Descargar la Biblia NET**.
- **En cualquier momento:** el botón **Descargas de Biblias**, arriba a la derecha del lector de Texto Bíblico, abre la página de descargas.
- **Desarrolladores:** `npm install` (o `npm run fetch-blobs`) descarga solo la KJV en la carpeta `bibles/` de este plugin. `node plugins/bibletext/fetch-bibles.js --all` también descarga todos los módulos del manifiesto y las Biblias recomendadas.

**Biblioteca de Biblias** (la primera tarjeta de la página de descargas) son todas las Biblias que [eBible.org](https://ebible.org) nos permite ofrecer: unas 1.300 traducciones en más de mil idiomas. Cada Biblia va directamente de eBible.org a tu disco, una por clic, y se conserva el USFM original, de modo que la app pueda volver a leerlo cuando aprenda a aprovechar más de él (números Strong, párrafos, poesía). Una Biblia que eBible haya actualizado muestra **Actualizar**. Solo se listan las Biblias que eBible marca como redistribuibles, y los derechos de autor de cada una se conservan en su información de "Derechos de autor" del lector.

- **Las Biblias recomendadas** aparecen primero, agrupadas por idioma: *Inglés*, *Idiomas originales y Septuaginta*, y luego español, francés, alemán, italiano, portugués, neerlandés, ruso, chino, árabe, coreano, japonés, y finlandés, islandés y noruego (una interfaz en español lista primero el español). Cada idioma tiene su propio botón **Descargar recomendadas (Idioma)** y una lista plegada de sus Biblias individuales (solo una lista abierta a la vez), con un botón **Descargar** en cada una. **Descargar todas las recomendadas**, arriba, descarga todas las Biblias recomendadas que aún no tienes; si una descarga falla, las demás continúan, y lo que sí llegó se conserva.
- **Todas las traducciones** es una búsqueda en el resto del catálogo de eBible (por idioma, nombre o descripción).

El conjunto recomendado está elegido a mano en `ebibleCatalog.js` (`RECOMMENDED`): la BSB, la WEB, la ASV, la King James en la edición Cambridge Paragraph Bible, la Douay-Rheims, la Septuaginta en inglés y en griego, el texto hebreo WLC, el Nuevo Testamento griego y una Biblia principal para cada idioma importante. Dos clases de Biblias recomendadas no vienen de eBible: los textos *Literal* y *Simplificado* de unfoldingWord vienen de [Door43](https://git.door43.org/unfoldingWord) (CC BY-SA 4.0; se descarga la versión más reciente, y cada palabra en inglés está alineada con la o las palabras hebreas o griegas que traduce), y las Biblias Open Translation en finlandés, islandés y noruego, para los que eBible no tiene Biblia, vienen del espejo propio de REVELation y se comprueban con el hash de su `manifest.json`.

El catálogo (`translations.csv`, unos 700 KB) se descarga al abrir la página y se guarda una semana; si no se puede llegar a eBible.org se usa la lista guardada, y **Actualizar lista** la vuelve a descargar.

Al instalar una Biblia recomendada se elimina la copia anterior que reemplaza (los antiguos archivos de la BSB, WEB, Louis Segond, Lutero, Reina-Valera, Nuevo Testamento griego, hebreo OSHB, LXX y ULT/UST), y sus identificadores antiguos (`WEB`, `FREN`, `GNT`, `OSHB`, `BIBLE.SPARV`) siguen funcionando, de modo que referencias guardadas como `WEB.local` se siguen resolviendo.

La configuración inicial conserva sus casillas de grupos de idiomas (*Inglés*, *Español*, *Idiomas Antiguos*, *Otros Idiomas*); cada grupo descarga las Biblias recomendadas de ese grupo de idiomas.

**Biblia NET** se descarga directamente de eBible.org (USFM) y se guarda en tu computadora como `NET.usfm.zip` (la app construye su caché de lectura a partir de ese archivo; solo versículos, sin las notas de los traductores). Como se conserva el USFM original, una versión posterior de la app puede volver a leerlo para obtener más detalle sin descargarlo de nuevo. La NET es © Biblical Studies Press, L.L.C. Es gratuita para el estudio personal y el ministerio sin fines de lucro, las citas deben terminar con "(NET)" y no debe incluirse junto con nada que se venda; consulta [netbible.com/copyright](https://netbible.com/copyright/). REVELation nunca redistribuye el texto de la NET: va del sitio del editor a tu disco.

Las descargas se guardan en la carpeta `bibles` de la carpeta de datos de usuario de la app (junto a tu configuración), no en la carpeta del plugin, por lo que sobreviven a las actualizaciones y no requieren permiso de escritura en la instalación. El plugin lee ambas carpetas y detecta una descarga nueva de inmediato; no hace falta reiniciar.

**Instalar Módulo de Biblia XML** (en la misma página) agrega un archivo de Biblia que ya tienes. Abre un explorador de archivos para un módulo XML Zefania (`.xml` o `.xml.gz`) o un zip de archivos de libros USFM (como los `*_usfm.zip` de eBible.org; se guarda como `<nombre>.usfm.zip`), comprueba que realmente es una Biblia con texto, lo copia a la misma carpeta `bibles` de los datos de usuario y reconstruye la lista. Se rechaza un archivo cuyo identificador de traducción ya está instalado (el cargador ignoraría uno de los dos), e instalar de nuevo un archivo con el mismo nombre lo reemplaza.

**Biblias instaladas** (la segunda tarjeta de la página de descargas) muestra todas las Biblias de este equipo: su nombre e identificador (`BSB.local`), idioma y tamaño. Las Biblias incluidas con la app están marcadas y no se pueden eliminar. Cada Biblia descargada tiene un botón **Eliminar**, que borra su archivo, sus metadatos y sus cachés después de que lo confirmes (una Biblia de la biblioteca se puede volver a descargar; una que instalaste desde un archivo no, y la advertencia lo indica). Una Biblia de la biblioteca que eBible haya actualizado muestra también **Actualizar** aquí. Un archivo que la app omitió porque otra Biblia ya usa su identificador aparece como *no cargada*, para poder eliminarlo. No se elimina nada mientras hay una descarga en curso.

**Cachés.** Cada Biblia tiene junto a su fuente (`.xml`, `.xml.gz` o `.usfm.zip`) una caché de lectura (`<nombre>.json.gz`, más una carpeta `<nombre>.runs/` con los datos Strong cuando los tiene), o en la carpeta `bibles` de los datos de usuario cuando la carpeta de la propia Biblia es de solo lectura. Las cachés se reconstruyen solas cuando faltan, son más antiguas que su fuente o las creó una versión anterior de la app, así que siempre se pueden borrar sin riesgo. Al cargar la lista de Biblias, la app también elimina las cachés de Biblias que ya no están (por ejemplo, una que borraste a mano); solo toca cachés auténticas, nunca el catálogo, los archivos de metadatos ni nada más de la carpeta. **Reconstruir cachés** (en la tarjeta Biblias instaladas) las borra todas y las vuelve a crear a partir de los archivos de las Biblias; úsalo si una Biblia no se abre o muestra texto antiguo. No se descarga ni se elimina nada.

La lista se reconstruye después de cada descarga, incluida la configuración inicial y una descarga que solo tuvo éxito en parte, por lo que una Biblia nueva aparece sin reiniciar la app.

La **ESV** no se descarga: se consulta en línea con tu propia clave API (ver más abajo).

---

<a id="bibletext-local-xml"></a>
## Carga de Biblias XML locales

Para agregar archivos XML de biblias locales:

1. En la app, abre el menú **Plugins**.
2. Haz clic en **Open Plugins Folder...**
3. Abre la carpeta del plugin `bibletext`.
4. Copia tus archivos `.xml` de biblia local (también se leen `.xml.gz` y `.usfm.zip`; los archivos `.json.gz` y las carpetas `.runs` que aparecen junto a ellos son cachés que la app reconstruye sola y se pueden borrar) en la carpeta de almacenamiento de biblias de ese plugin.
5. Reinicia la app para que se detecten las nuevas traducciones locales.

También se leen los archivos de la carpeta `bibles` de la carpeta de datos de usuario (donde van las descargas, ver arriba).

Una vez cargadas, las traducciones locales aparecen en la lista de traducciones con un id `.local`.

---

<a id="bibletext-esv-api-key"></a>
## Configuración de clave API ESV

Para habilitar acceso directo en línea a ESV:

1. Ve a [esv.org](https://www.esv.org/) y crea una cuenta o inicia sesión.
2. Visita el área de API de ESV y genera una clave API.
3. Abre **Settings** de la app REVELation.
4. Ve a la configuración del plugin Bible Text.
5. Pega la clave en `esvApiKey`.
6. Guarda la configuración.

Después de esto, ESV estará disponible como opción de traducción en línea en el diálogo Bible Text.

---

<a id="bibletext-configuration"></a>
## Configuración

Ajustes clave:

- `defaultTranslation` (predeterminado `KJV.local`): id de traducción predeterminada
- `bibleAPI` (predeterminado `https://bible-api.com`): URL base de la API en línea (`none` desactiva las llamadas en línea)
- `esvApiKey` (predeterminado vacío): clave opcional para acceso a la API de ESV. Se almacena como secreto y no se expone al navegador.

El plugin también agrega un botón **Bible Text** (`read.html`, el lector de la Biblia) a los botones de plugins.

### API HTTP

Cuando el servidor de API local está habilitado (Settings > Networking), el plugin registra rutas de solo lectura bajo
`/api/bibletext/`: `passage`, `translations`, `books`, `chapter` y `search`. Consulta
[API_REFERENCE.md](../../../../doc/i18n/es/API_REFERENCE.md) para ver los parámetros.
