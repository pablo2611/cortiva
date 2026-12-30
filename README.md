# Cortiva

Convierte un video largo en varios reels listos para publicar. Funciona en tu equipo: el video no se sube a ningún servicio.

![Editor de Cortiva](docs/editor.png)

## Empezar

**Windows:** instala [Node.js 20+](https://nodejs.org) y [Python 3.10+](https://www.python.org), descarga el proyecto y abre `iniciar.bat`. La primera vez prepara todo y tarda unos minutos.

**Cualquier sistema:**

```bash
npm install
python -m pip install -r requirements.txt
npm start
```

Abre http://localhost:3000. FFmpeg se instala solo con los paquetes de Python. La primera transcripción descarga además los modelos de voz (unos 600 MB); después no hace falta Internet.

## Cómo funciona

1. **Sube un video** MP4, MOV, M4V o WebM de hasta 2 horas y 1 GB.
2. **Explora los clips.** Cortiva recorre todo el video, escucha los mejores tramos y propone reels que empiezan y acaban en frase completa, con título y puntuación. Tú eliges cuántos y de qué duración.
3. **Ajusta y crea.** Recorta en la línea de tiempo, elige formato, corrige los subtítulos y crea uno o varios clips a la vez.

| | |
|---|---|
| Formatos | Vertical 9:16, cuadrado, horizontal y original |
| Encuadre | Sigue a quien habla y cambia en cada corte de plano, o fijo arrastrando la imagen |
| Subtítulos | Automáticos, palabra por palabra, editables y con tres estilos |
| Enfoque con IA | Versión vertical de un clip ya creado, con comparación antes y después |
| Acabado | Desvanecido, nitidez y volumen igualado para redes |
| Exportación | Usa la tarjeta gráfica si puede; si no, el procesador |

Atajos: `Espacio` reproduce, `I` y `O` marcan inicio y final, `←` y `→` avanzan un segundo.

## Conviene saber

- La puntuación es orientativa: mide la frase de apertura, el sonido y los rostros. No predice visitas.
- Quién habla se estima por el movimiento de la boca y el audio. Puede fallar con caras de perfil, lejanas o tapadas.
- Sin `faster-whisper` la búsqueda es más rápida, pero usa solo imagen y sonido, y no hay subtítulos automáticos.
- Transcribir es lo que más tarda y depende de tu procesador.
- Los videos se guardan en `data/` hasta que pulsas «Terminé edición · borrar todo».

## Desarrollo

`server.js` sirve la interfaz (`public/`) y lanza los programas de `motor/`: `highlights.py` busca reels, `focus_dynamic.py` sigue a quien habla, `speech.py` transcribe y `media.py` exporta. Sin compilación: se edita y se recarga.

```bash
npm test
```

El detector de rostros es [YuNet](https://github.com/opencv/opencv_zoo/tree/main/models/face_detection_yunet) (MIT). Las tipografías usan la licencia SIL OFL 1.1.
