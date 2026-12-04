# Configuración de importación de PDF (Poppler)

### Tabla de contenidos
* [Resumen](#pdf-overview)
* [Configurar rutas en la app](#pdf-configure-paths)
* [Configuración en Windows](#pdf-windows)
* [Configuración en macOS](#pdf-macos)
* [Configuración en Linux](#pdf-linux)
* [Solución de problemas](#pdf-troubleshooting)

---

<a id="pdf-overview"></a>

## Resumen

Esta guía explica cómo instalar Poppler para que las páginas PDF (y las diapositivas de PowerPoint, convertidas por LibreOffice) puedan importarse como diapositivas.

---

<a id="pdf-configure-paths"></a>

## Configurar rutas en la app

En la mayoría de los casos la app encuentra Poppler sola: la copia incluida en el plugin `popplerpdf` (Windows y macOS), luego tu `PATH` y, en macOS, las carpetas de Homebrew.

Para definir las rutas tú mismo:

1. Abre la ventana de configuración de la app.
2. Ve a la pestaña **Folders & Paths** (Carpetas y Rutas).
3. Completa **Path to pdftoppm** y **Path to pdfinfo** con las rutas completas de los binarios. La nota bajo los campos muestra lo que se encontró.
4. Guarda. La siguiente importación usa las rutas nuevas; no hace falta reiniciar.

Las rutas escritas aquí tienen prioridad sobre la copia incluida.

---

<a id="pdf-windows"></a>

## Configuración automática en Windows

1. Descarga e instala el plugin `popplerpdf-windows-XXXX.zip` desde la página de versiones https://github.com/fiforms/revelation-electron-wrapper/releases
2. Instala el plugin: abre el software, en el menú haz clic en "Plugins" -> "Install Plugin from ZIP..." y selecciona el archivo descargado
3. Habilita el plugin: ve a "Settings", desplázate hasta "Plugin Manager" y marca la casilla junto a popplerpdf.

---

## Configuración manual en Windows

(Usa esto solo si ya tienes poppler o si no quieres usar la opción del plugin anterior en Windows)

1. Descarga Poppler para Windows:
https://github.com/oschwartz10612/poppler-windows/releases
2. Descomprime en una carpeta local (por ejemplo `C:\Tools\poppler`).
3. Ubica los binarios (ejemplo):

```text
<unzipped>\poppler-<version>\Library\bin\pdftoppm.exe
<unzipped>\poppler-<version>\Library\bin\pdfinfo.exe
```

4. Pega esas rutas completas en **Settings → Folders & Paths**.

Ejemplo:

```text
Path to pdftoppm = C:\Tools\poppler\poppler-24.08.0\Library\bin\pdftoppm.exe
Path to pdfinfo  = C:\Tools\poppler\poppler-24.08.0\Library\bin\pdfinfo.exe
```

---

<a id="pdf-macos"></a>

## Configuración en macOS

La pantalla de configuración de primer inicio puede descargar e instalar el plugin PopplerPDF para
tu Mac (Apple Silicon o Intel). Para instalar Poppler con Homebrew en su lugar:

```bash
brew install poppler
which pdftoppm
which pdfinfo
```

La app también busca en `/opt/homebrew/bin` y `/usr/local/bin`, por lo que esto
normalmente funciona enseguida. Si no funciona, escribe las rutas resultantes en
**Settings → Folders & Paths**. En Apple Silicon suele ser:

```text
/opt/homebrew/bin/pdftoppm
/opt/homebrew/bin/pdfinfo
```

---

<a id="pdf-linux"></a>

## Configuración en Linux

Instala Poppler con tu gestor de paquetes:

```bash
sudo apt install poppler-utils
sudo dnf install poppler-utils
sudo pacman -S poppler
```

Luego encuentra las rutas:

```bash
which pdftoppm
which pdfinfo
```

Rutas típicas:

```text
/usr/bin/pdftoppm
/usr/bin/pdfinfo
```

---

<a id="pdf-troubleshooting"></a>

## Solución de problemas

- Si la importación de PDF no puede ejecutar Poppler, revisa ambas rutas en **Settings → Folders & Paths**.
- Asegúrate de que ambos binarios existan y sean ejecutables.
