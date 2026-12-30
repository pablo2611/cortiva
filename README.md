<div align="center">

<img src="public/cortiva-mark.svg" width="84" alt="">

# Cortiva

**Convierte un video largo en varios reels listos para publicar.**<br>
Con subtítulos automáticos, gratis, en tu propio equipo y sin claves de API.

[Instalar](#instalar) · [Usar](#usar-cortiva-en-3-pasos) · [Conectar tu asistente](#conecta-tu-asistente-mcp) · [Conectar tus claves](#conecta-tus-propias-claves-opcional) · [Problemas](#si-algo-no-funciona)

<img src="docs/demo.webp" width="860" alt="A la izquierda, el video original con la zona que elige la cámara; a la derecha, el reel vertical con subtítulos">

<sub>Resultado real de Cortiva: la cámara cambia a quien habla y los subtítulos se escriben solos. Escena de <a href="https://mango.blender.org">Tears of Steel</a>, (CC) Blender Foundation.</sub>

</div>

## Qué hace

- **Encuentra los mejores momentos.** Escucha el video y propone clips que empiezan y acaban en frase completa.
- **Lo pasa a vertical.** La cámara sigue a quien habla y cambia en cada corte de plano.
- **Escribe los subtítulos.** En tu equipo, gratis y sin API. Palabra por palabra, editables y con tres estilos.
- **Te deja decidir.** Recortas en la línea de tiempo, corriges el texto y ves el resultado antes de crearlo.
- **Se conecta a lo tuyo.** Funciona con tu asistente por MCP y, si quieres, con tus propias claves.

![Editor de Cortiva](docs/editor.png)

## Instalar

Necesitas [Node.js 20 o superior](https://nodejs.org) y [Python 3.10 o superior](https://www.python.org/downloads/).

### Windows

1. En esta página, pulsa **Code → Download ZIP** y descomprime la carpeta donde quieras dejarla.
2. Abre **`iniciar.bat`** con doble clic.
3. Espera unos minutos: la primera vez instala lo que falta. Después se abre solo en el navegador.

Las siguientes veces, abre otra vez `iniciar.bat`. Para cerrar Cortiva, cierra su ventana.

### macOS y Linux

Descarga la carpeta, ábrela en una terminal y ejecuta:

```bash
npm install
python3 -m venv .venv
.venv/bin/python -m pip install -r requirements.txt
npm start
```

Abre http://localhost:3000 en el navegador.

### Subtítulos gratis, sin API

Los subtítulos se escriben en tu propio equipo: no necesitas cuenta, clave ni pagar nada.

- Con `iniciar.bat` o los pasos de arriba ya quedan instalados.
- Si no lo están, pulsa **Activar subtítulos gratis** en Cortiva y espera unos minutos. Solo se hace una vez.

La primera vez se descargan los modelos de voz, unos 600 MB. Después funcionan sin Internet.

## Usar Cortiva en 3 pasos

1. **Sube un video** MP4, MOV, M4V o WebM, de hasta 2 horas y 1 GB.
2. **Elige entre los clips propuestos.** Puedes pedir más, menos o de otra duración.
3. **Ajusta y crea.** Cambia formato, encuadre y subtítulos, pulsa **Crear este clip** y guárdalo en tu equipo.

| Tecla | Acción |
|---|---|
| `Espacio` | Reproducir o pausar |
| `I` / `O` | Marcar inicio o final |
| `←` / `→` | Moverse un segundo (cinco con `Mayús`) |

Cuando acabes, **Terminé edición · borrar todo** elimina el video y sus clips de Cortiva.

## Conecta tu asistente (MCP)

Cortiva incluye un servidor [MCP](https://modelcontextprotocol.io). Con él, Claude, Cursor u otra aplicación compatible maneja Cortiva usando **tu propia cuenta**, sin claves de API.

1. Instala Cortiva y ábrelo una vez.
2. Pulsa **Conexiones**. Verás el texto listo para copiar, con la ruta de tu carpeta ya puesta.
3. Pégalo en tu asistente:

**Claude Code**, en la terminal:

```bash
claude mcp add cortiva -- node "C:/ruta/a/cortiva/mcp.js"
```

**Claude Desktop, Cursor y otros**, en su archivo de configuración de MCP:

```json
{
  "mcpServers": {
    "cortiva": {
      "command": "node",
      "args": ["C:/ruta/a/cortiva/mcp.js"]
    }
  }
}
```

4. Reinicia el asistente y pídele, por ejemplo:

> Abre `C:/Videos/entrevista.mp4`, lee el diálogo y crea los tres mejores reels verticales con subtítulos. Guárdalos en `C:/Videos/reels`.

No hace falta tener Cortiva abierto: el asistente lo abre y lo cierra. Si lo está, verás los cambios en la misma aplicación.

<details>
<summary>Herramientas disponibles</summary>

| Herramienta | Para qué sirve |
|---|---|
| `abrir_video` | Abrir un archivo de tu equipo y buscar clips |
| `ver_videos`, `ver_video` | Ver los videos, las propuestas y los clips creados |
| `buscar_clips` | Buscar de nuevo con otra cantidad o duración |
| `leer_dialogo` | Leer lo que se dice en un tramo, con sus tiempos |
| `crear_clip`, `ver_creacion` | Crear un clip, seguir su progreso o cancelarlo |
| `guardar_clips` | Copiar los clips a una carpeta, sin sobrescribir nada |

</details>

## Conecta tus propias claves (opcional)

Cortiva no trae ninguna clave ni la necesita. Si quieres más velocidad o mejores títulos, pulsa **Conexiones** y pon la tuya:

<img src="docs/conexiones.png" width="720" alt="Panel Conexiones">

| Sección | Para qué | Servicios |
|---|---|---|
| **Escuchar y subtitular** | Transcribir más rápido que tu equipo | OpenAI, Groq u otro compatible |
| **Títulos con IA** | Escribir títulos y puntuar los clips | Claude, OpenAI, Gemini, Groq, OpenRouter, NVIDIA, Ollama u otro compatible |
| **Tu estilo** | Contar de qué va tu canal y qué tono prefieres | Se usa con «Títulos con IA» |

1. Elige el servicio y pulsa **Conseguir una** si aún no tienes clave.
2. Pega la clave y elige un modelo con **Ver modelos**.
3. Pulsa **Probar y guardar**. Solo se guarda si el servicio contesta.

El uso de esos servicios lo cobra cada proveedor en tu cuenta. **Ollama** es gratis y funciona en tu equipo.

## Tu privacidad

- Los videos, los clips y las claves se quedan en la carpeta `data/`, que nunca se sube al repositorio.
- Sin conexiones, nada sale de tu equipo.
- Con un servicio de voz se envía el audio de los tramos que se escuchan. Con «Títulos con IA», solo la transcripción de los clips.
- Con un asistente por MCP, este recibe los títulos y el texto de los diálogos que lea.
- Las claves se guardan sin cifrar, como en la mayoría de programas locales: no compartas `data/`. **Quitar** las borra.
- Cortiva solo acepta conexiones de tu propio equipo.

## Si algo no funciona

| Qué pasa | Qué hacer |
|---|---|
| «Falta Node.js» o «Falta Python» | Instálalos con los enlaces de arriba. En Windows, marca **Add Python to PATH** |
| El puerto 3000 está ocupado | Arranca con otro. En PowerShell: `$env:PORT=3001; npm start`. En macOS o Linux: `PORT=3001 npm start` |
| No hay subtítulos | Pulsa **Activar subtítulos gratis** en Cortiva. No necesitas ninguna clave |
| La búsqueda va lenta | Escuchar es lo que más tarda. Conecta el portátil a la corriente o usa un servicio de voz |
| El asistente no ve Cortiva | Revisa que la ruta a `mcp.js` sea la completa y reinicia el asistente |

## Conviene saber

- La puntuación es orientativa: no predice visitas.
- Quién habla se estima por el movimiento de la boca y el audio. Puede fallar con caras de perfil, lejanas o tapadas.

## Para desarrollar

| Archivo | Qué hace |
|---|---|
| `server.js` | Sirve la aplicación y organiza los trabajos |
| `conexiones.js` | Servicios que conecta cada persona |
| `mcp.js` | Servidor MCP |
| `motor/` | Búsqueda, seguimiento, voz y exportación, en Python |
| `public/` | Interfaz, sin compilación |

```bash
npm test
```

## Licencia

[MIT](LICENSE): puedes usar, cambiar y compartir Cortiva gratis, también en proyectos comerciales. Solo conserva el aviso de licencia.

Las imágenes de esta guía muestran escenas de [Tears of Steel](https://mango.blender.org), (CC) Blender Foundation | mango.blender.org, con licencia [CC BY 3.0](https://creativecommons.org/licenses/by/3.0/deed.es). Están recortadas y subtituladas con Cortiva.

El detector de rostros es [YuNet](https://github.com/opencv/opencv_zoo/tree/main/models/face_detection_yunet) (MIT). Las tipografías usan la licencia SIL OFL 1.1.
