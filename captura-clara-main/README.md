# VIDEOLENS

Crea una aplicación web moderna, minimalista y profesional para grabar la pantalla de la computadora (Screen Recorder), diseñada en español y lista para uso público.

Funcionalidades principales:
1. Panel de configuración antes de grabar con interruptores (switches) claros para activar/desactivar:
   - Grabar audio del sistema (pestaña o pantalla).
   - Grabar micrófono externo (con selector de dispositivo si hay varios).
   - Cámara web flotante en esquina (Picture-in-Picture / burbuja circular redimensionable o movible en pantalla).
   - Selector de calidad de video (720p, 1080p).
2. Controles de grabación en tiempo real:
   - Botón principal grande y llamativo: "Iniciar Grabación" (usa la API nativa navigator.mediaDevices.getDisplayMedia y MediaRecorder).
   - Cuenta regresiva visual de 3 segundos antes de empezar a grabar.
   - Indicador en vivo con punto rojo parpadeante y temporizador (00:00:00).
   - Botones de "Pausar / Reanudar" y "Detener Grabación".
   - Detección automática si el usuario detiene la compartición desde la barra nativa del navegador.
3. Pantalla de vista previa y descarga (al finalizar):
   - Reproductor de video integrado para revisar la grabación al instante.
   - Botón destacado para "Descargar Video" (en formato .webm / .mp4 compatible).
   - Opción para ponerle un nombre personalizado al archivo antes de descargar.
   - Botón "Grabar nuevo video" para reiniciar el flujo fácilmente.

Diseño y experiencia de usuario (UI/UX):
- Estilo moderno tipo SaaS (similar a Loom o Linear), con modo oscuro por defecto y opción de cambiar a modo claro.
- Interfaz limpia, sin marcas de agua, 100% responsiva y enfocada en la simplicidad.
- Mensaje de privacidad visible indicando que "Tus grabaciones se procesan localmente en tu navegador y nunca se suben a ningún servidor".
- Configura los metadatos básicos de Progressive Web App (PWA) para que los usuarios puedan instalarla como acceso directo en su PC desde el navegador.
- Pie de página discreto con enlaces modales para "Términos de Uso" y "Política de Privacidad" (indicando propiedad intelectual reservada).

### Auto-traducción en vivo

La traducción de escritorio usa el OCR nativo de Windows y, cuando la traducción online está activa, envía el texto detectado (hasta 450 caracteres) a Google Translate para convertirlo al español. El vídeo y la captura no se envían.

This project was built with [Lovable](https://lovable.dev).

## Build with Lovable

Continue developing this project in the [Lovable editor](https://lovable.dev/projects/6a8dc7a4-e773-4cb1-86e3-381c7405433a).

- **Ship faster**: describe what you want to build and Lovable handles the code.
- **Stay in sync**: every change made in Lovable is committed straight to this repository.
- **Full ownership**: this code is yours. Push to `main` on GitHub and your changes sync back into Lovable, ready for your next prompt.

## Development

Prefer working locally? You need Node.js and npm — [install with nvm](https://github.com/nvm-sh/nvm#installing-and-updating).

```sh
git clone <this-repository-url>
cd <repository-name>
npm i
npm run dev
```

## Aplicación de escritorio para Windows

Instala las dependencias y ejecuta `npm run desktop:build` para crear el instalador NSIS x64 en `release/`. Al abrirse, la aplicación inicia automáticamente un visor central que actualiza el canvas de forma continua mediante `requestAnimationFrame`; `desktopCapturer` obtiene nuevos fotogramas hasta 30 FPS y el recorte consulta las coordenadas actuales de la ventana sin pausar al moverla o redimensionarla. El mismo canvas alimenta la grabación y el OCR nativo de Windows, que analiza una imagen PNG cada 1,5 segundos mediante `Windows.Media.Ocr` y excluye la barra y el panel de traducción. El panel de traducción incluye un diagnóstico de los últimos diez ciclos con dimensiones del canvas, texto crudo de OCR y respuesta/error del servicio de traducción. Durante el visor Windows excluye la ventana de la captura para evitar realimentación. Esta exclusión requiere Windows 10 versión 2004 (compilación 19041) o posterior.

El OCR usa el motor integrado `Windows.Media.Ocr` con los idiomas del perfil de Windows y, como alternativa, inglés si está instalado. La traducción online está activada inicialmente en la aplicación de escritorio y el proceso principal solicita Google Translate mediante IPC. El texto OCR puede enviarse al servicio de traducción y la opción se puede desactivar desde el panel; el vídeo, audio y captura no se envían. Las grabaciones se guardan mediante el diálogo nativo de Windows. Algunas aplicaciones protegidas y juegos en pantalla completa exclusiva pueden impedir la captura o que una ventana always-on-top se muestre encima.
