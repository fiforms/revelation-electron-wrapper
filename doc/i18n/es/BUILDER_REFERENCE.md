# Referencia del constructor de presentaciones

> **Para el contenido de las diapositivas y la sintaxis markdown**, consulta la **[Referencia de autoría de REVELation](revelation/doc/AUTHORING_REFERENCE.md)**: ábrela desde el botón Help o desde el panel Docs dentro de la app.

---

### Tabla de contenidos

* [Insertar medios](#builder-media)
* [Atajos de teclado](#builder-shortcuts)
  * [Acciones de presentación](#builder-shortcuts-presentation)
  * [Navegación de diapositivas](#builder-shortcuts-nav)
  * [Edición de diapositivas](#builder-shortcuts-editing)
  * [Creadores de contenido](#builder-shortcuts-plugins)
  * [Clasificador de diapositivas](#builder-shortcuts-sorter)

---

<a id="builder-media"></a>

## Insertar medios

El botón 🖼️ (sobre el markdown de la diapositiva y en el panel Metadatos) abre **Insertar medios** dentro del constructor. También lo abren **Agregar contenido → Imágenes y medios…** y **Insertar → Imagen…** del editor enriquecido.

1. En **Insertar como**, elige cómo se coloca el medio: imagen, ajustar a la diapositiva, fondo, video de fondo sin repetir, fondo fijo (se mantiene en las diapositivas siguientes), o audio una vez o en bucle.
2. Elige un origen:
   - **Desde este equipo**: copia una imagen, un video o un audio a la carpeta de la presentación.
   - **Biblioteca de medios**: medios compartidos entre tus presentaciones. Haz clic en un elemento y dale un nombre corto; se agrega al front matter bajo `media:` y la diapositiva lo usa como `media:<nombre>`. También puedes agregar solo el nombre, sin insertarlo.
   - Los orígenes de plugins, como **Virtual Bible Snapshots**, abren su propia ventana.
3. O agrega diapositivas nuevas después de la seleccionada:
   - **Varias imágenes**: una diapositiva por imagen. Más de tres imágenes van a una carpeta nueva `image_import_NN`.
   - **PDF o PowerPoint**: una diapositiva por página, como imagen, con las notas del orador de un archivo de PowerPoint. Necesita Poppler, y LibreOffice para archivos de PowerPoint y Keynote (consulta [doc/dev/README-PDF.md](dev/README-PDF.md)). Las páginas van a una carpeta `pdf_import_NN`. **Agregar contenido → Importar PDF o PowerPoint…** abre la misma ventana.
   - **Archivos sin usar en esta presentación**: una diapositiva por cada imagen o video de la carpeta de la presentación que ninguna diapositiva usa todavía.

También puedes arrastrar imágenes, videos y audios al constructor. Las imágenes se agregan como diapositivas `![fit]` y los videos como `![fill]` después de la diapositiva seleccionada; el audio va a la diapositiva seleccionada como `:audio:play:`.

Archivos aceptados: imágenes `jpg`, `jpeg`, `png`, `webp`, `gif`, `bmp`, `avif`; video `mp4`, `webm`, `mov`, `m4v`, `ogv`, `mkv`; audio `mp3`, `ogg`, `wav`, `m4a`, `aac`, `opus`, `flac` (y `webm` solo de audio desde el selector de archivos). Los nombres de archivos de audio no pueden contener `:`.

---

<a id="builder-shortcuts"></a>

## Atajos de teclado

<a id="builder-shortcuts-presentation"></a>

### Acciones de presentación

| Tecla | Acción |
|-----|--------|
| `Ctrl+S` | Guardar la presentación actual |
| `F5` | Mostrar la presentación completa (la presentación debe guardarse primero) |
| `Shift+F5` | Mostrar la presentación a partir de la diapositiva seleccionada |
| `Ctrl+E` | Alternar el editor entre las vistas **Visual** y **Markdown** (el interruptor Visual / Markdown / Split en el encabezado) |

---

<a id="builder-shortcuts-nav"></a>

### Navegación de diapositivas

Estos atajos mueven la selección activa en la lista de diapositivas. Las variantes con **Ctrl** funcionan en todas partes, incluso mientras editas texto; las teclas de flecha simples solo funcionan cuando ningún campo de texto tiene el foco.

| Tecla | Acción |
|-----|--------|
| `ArrowLeft` / `ArrowRight` | Columna anterior / siguiente |
| `ArrowUp` / `ArrowDown` | Diapositiva anterior / siguiente en la columna actual |
| `Ctrl+ArrowLeft` / `Ctrl+ArrowRight` | Columna anterior / siguiente |
| `Ctrl+ArrowUp` / `Ctrl+ArrowDown` | Diapositiva anterior / siguiente en la columna actual |
| `Ctrl+PageUp` | Ir a la primera diapositiva de la columna actual |
| `Ctrl+PageDown` | Ir a la última diapositiva de la columna actual |
| `Ctrl+Home` | Ir a la primera diapositiva de todas (columna 1, diapositiva 1) |
| `Ctrl+End` | Ir a la última diapositiva de todas (última columna, última diapositiva) |

---

<a id="builder-shortcuts-editing"></a>

### Edición de diapositivas

| Tecla | Acción |
|-----|--------|
| `Ctrl+M` | Agregar una nueva diapositiva después de la actual |
| `Ctrl+D` | Duplicar la diapositiva actual |
| `Ctrl+H` | Ocultar o mostrar la diapositiva actual |
| `Ctrl+L` | Crear una nueva columna |
| `Ctrl+Enter` | Dividir la diapositiva actual en la posición del cursor (se separa en dos diapositivas) |
| `Shift+Enter` | Insertar un salto de línea markdown (`\`) |

---

<a id="builder-shortcuts-plugins"></a>

### Creadores de contenido (atajos de plugins)

Estos atajos abren paneles de inserción de contenido. Solo están disponibles cuando el plugin correspondiente está habilitado.

| Tecla | Acción |
|-----|--------|
| `Ctrl+T` | Abrir el creador de Bible Text |
| `Ctrl+R` | Abrir la búsqueda de canciones de Hymnary |
| `Ctrl+W` | Abrir la búsqueda de Adventist Hymns |

---

<a id="builder-shortcuts-sorter"></a>

### Clasificador de diapositivas

El clasificador de diapositivas (Slide Sorter) es una vista a pantalla completa de arrastrar y soltar para reordenar diapositivas entre columnas.

| Tecla | Contexto | Acción |
|-----|---------|--------|
| `Escape` | Builder (Slide Sorter cerrado) | Abrir el Slide Sorter |
| `Escape` | Slide Sorter | Cerrar el Slide Sorter y volver al builder |
| `ArrowLeft` / `ArrowRight` | Slide Sorter | Columna anterior / siguiente |
| `ArrowUp` / `ArrowDown` | Slide Sorter | Diapositiva anterior / siguiente en la columna actual |
| `Home` | Slide Sorter | Ir a la primera diapositiva (columna 1, diapositiva 1) |
| `End` | Slide Sorter | Ir a la última diapositiva (última columna, última diapositiva) |
| `PageUp` | Slide Sorter | Ir a la primera diapositiva de la columna actual |
| `PageDown` | Slide Sorter | Ir a la última diapositiva de la columna actual |

