<p align="center">
  <img src="https://cdn.gh555.com/u/01KK1SAAR5B53SJXGNVQWP5EB6/FPXKHX4NKOZJ6.gif" width="100%" alt="qd (qqqide)">
  © 2005 <a href="https://www.gh555.com">gh555.com</a> All Rights Reserved.
</p>

# qd (qqqide)

[English](README.md) ｜ [简体中文](README.zh-CN.md) ｜ [繁體中文](README.zh-TW.md) ｜ [日本語](README.ja.md) ｜ [한국어](README.ko.md) ｜ [Deutsch](README.de.md) ｜ [Français](README.fr.md) ｜ **Español** ｜ [Português](README.pt-BR.md) ｜ [Русский](README.ru.md) ｜ [العربية](README.ar.md) ｜ [हिन्दी](README.hi.md) ｜ [Tiếng Việt](README.vi.md)

**Una herramienta veterana de vibe coding.** [En vivo](https://live.bilibili.com/23005203)

Una herramienta sustituye a [ Codex (Workbuddy) **+** VS Code ] y ese tipo de escenario. Con un qd basta <sup><a href="#user-content-fn1">[1]</a></sup>.

**Descarga:** <https://www.gh555.com/dl/qqqide> ｜ **Sitio web:** <https://www.gh555.com/qd>

> **Qué es este repositorio.** El código fuente del runtime de cliente de qqqide: la capa Electron, la carga útil del IDE, las fuentes del ejecutor de procesos en Rust, el manifiesto de componentes y los scripts de compilación — publicados para que el código pueda leerse y auditarse (véase `LICENSE`; código visible, no es una licencia de código abierto).
>
> **Las contribuciones son bienvenidas** — informes de errores, correcciones, documentación, pruebas, traducciones. Empieza por `CONTRIBUTING.md`; los mantenedores y sus áreas están en `TEAM.md`.
>
> El **proyecto hermano de VS Code / Code-OSS / VSCodium** — pegar cualquier cosa y medios enriquecidos dentro de la familia VS Code, con debates de hoja de ruta — está en **[gh555com/qqq](https://github.com/gh555com/qqq)**. La misma base de ideas, dos productos distintos: una extensión para los editores que ya usas y un IDE independiente.

<h2 align="center">Capacidades principales</h2>

Imagina esto: hoy usas Doubao, mañana GPT, pasado mañana Qwen. Si solo quieres encontrar una o dos palabras clave en todo tu historial, ¿cómo lo harías? No puedes — no hay materia prima. **qqqide sí puede.**

[qqqide fue diseñado desde el principio para resolver ese problema.](https://www.gh555.com/gaea/d/qqqide#docs/context-ownership) Se conecta a cualquier modelo grande y su estructura direccionable de cinco niveles **project → quest → floor → house → room**, con patente en trámite ([artículo](https://www.gh555.com/gaea/d/qqqide#docs/project--quest--floor--house--room)), conserva todo tu historial como materia prima: el razonamiento de la IA, vuestro diálogo, cada comando que la IA ejecutó. Incluso puedes recuperar aquella tarea de un mar de historial con uno o dos parámetros de comando.

**Verdaderamente la recuperación definitiva de todo el historial.**

El panel de chat de IA de qqqide tiene un ancho fijo, pero puede expandirse en el editor. Observa con atención cada parte del diseño y descubrirás esto: en qqqide, todo es recuperación.

**¡Recuperar una tarea de verdad, rápido!**

**«La historia de colaborar con la IA» es el activo de esta época.**

<h2 align="center">Una IDE que protege de verdad tu privacidad y tu seguridad</h2>

1. **El código fuente es público en este repositorio y se puede auditar.**
2. **[Términos de privacidad](https://www.gh555.com/legal): sujetos a supervisión; el sello 的梦 (Dream) es una empresa, no una persona; por regla general, 的梦 no guarda tus mensajes de chat** <sup><a href="#user-content-fn2">[2]</a></sup>.
3. **Más amigable con las empresas chinas.** El responsable del 110 de qqqide es Xie Liaoran (谢了然), de la brigada cibernética de la Oficina de Seguridad Pública del distrito de Pidu (Chengdu). Si tienes cualquier problema, marca el 110 y pide que te transfieran con el responsable directo. [川公网安备51012402001556号](https://beian.mps.gov.cn/#/query/webSearch?code=51012402001556) <sup><a href="#user-content-fn3">[3]</a></sup>
4. **El sistema dsecret, exclusivo de qqqide,** es donde de verdad empezamos a pensar en tu privacidad y en tu seguridad, y a protegerlas: [Enlace 1](server-app/goods/dsecret) · [Enlace 2](https://www.gh555.com/gaea/d/qqqide#docs/secret-redaction)

<h2 align="center">Verdaderas capacidades de modelo de primer nivel</h2>

Se combina con modelos de primer nivel, multimodal de serie, listo para usar, resuelve a la perfección los problemas de red (franquear el cortafuegos) y de cuenta, y te conecta con todo el mundo: estés donde estés, disfrutas de capacidades de modelo de primer nivel, sobre todo la ventana de contexto. Una sola herramienta, y hasta un proyecto gigantesco de nivel bancario se desarrolla con holgura (cuanto más grande el proyecto, más clara la ventaja de qd).

Todo se debe a que las más de 20 patentes de qd se centran solo en esto: 1. (sin mordiscos) solo maximizar la capacidad nativa del modelo. 2. Hacerte más rápido. 3. Hacerlo todo más barato.

Si dices en cualquier sitio, a cualquiera: qd es la mejor herramienta de vibe coding que he usado. No me sorprenderá <sup><a href="#user-content-fn4">[4]</a></sup>.

<h2 align="center">Puntos destacados</h2>

- **Portátil por diseño — la única edición.** Sin ocupar espacio en la unidad C: descomprimir es instalar, borrar es desinstalar.

- **Ligereza extrema.** Compruébalo ahora mismo: 1/10 de memoria.

- **Multiplataforma.** Cobertura de versiones: Windows 7 SP1 → 11, macOS (Intel y Apple Silicon), Linux x64.

- **Multimodal integrado.** Ventana de contexto, razonamiento y capacidades multimodales de primer nivel. Listo para usar.

- **Pega todo, WYSIWYG.** Capturas de pantalla, archivos de imagen / vídeo / audio, carpetas, páginas HTML y fragmentos del portapapeles se pegan directamente en cualquier documento — `.md`, `.txt`, extensiones personalizadas, incluso archivos sin extensión — y se renderizan en su sitio como marcos vivos que puedes previsualizar, reproducir y exportar.

  Única en el mundo: una forma de componer ideas que no existe en ningún otro lugar.

- **Gestor de archivos Roam.** Navegación por toda la máquina (no solo el proyecto actual).

- **Viewport de IA propio.** [Una sola ventana coordina el desarrollo de varios proyectos (especialmente ventajoso para el desarrollo conjunto de front-end y back-end).](https://www.gh555.com/gaea/d/qqqide?lang=es#docs/add-project)

- **Cualquier modelo.** BYOK opcional — conecta cualquier API Key personalizada + modelos locales.

- **Núcleo timeline propio (patente en trámite) — nuestra barrera de entrada.** [Artículo 1](https://www.gh555.com/gaea/d/qqqide#docs/timeline-diff-ai-capability) · [Artículo 2](https://www.gh555.com/gaea/d/qqqide#docs/timeline-diff)

- **Tres en uno.** Tres paneles nativos y unificados, con agente y memoria de IA compartidos, multitarea realmente en paralelo y una supervisión y guía elegantes (mejor con un monitor 4K).

- **Relación calidad-precio insuperable.** En recursos consumidos, tiempo de desarrollador consumido, dinero consumido. Te damos un periodo gratuito suficiente — para que evalúes y respondas: [¿hasta dónde puedo llegar?](https://www.gh555.com/qd)

<h2 align="center">Comparación</h2>

| Dimensión | Solución convencional | qd (qqqide) |
| --- | --- | --- |
| Origen | Parásito de plugin / fork VSCodium (no toca el núcleo) | Núcleo desarrollado en casa, cada estándar diseñado desde 0 |
| Contexto | Caja negra, el usuario no tiene gobernanza | Transparente, con gobernanza participativa |
| Activo histórico | Sin «materia prima» | Activo de nivel materia prima ＋ búsqueda global sin conexión, recupera al instante cualquier tarea pasada |
| Multitarea | Una conversación, una línea | Tres paneles (tres en uno) nativamente unificados · paralelismo real |
| Forma | Atado al anfitrión, cada vez más pesado | App independiente · ~1/10 de recursos ocupados · portátil |
| Propiedad | Los datos siguen a la cuenta | Los activos siguen a la persona, usables sin conexión |

<h2 align="center">Arquitectura</h2>

qqqide es un sistema de escritorio de cuatro capas:

| Capa | Directorio | Rol |
| --- | --- | --- |
| Lanzador | *(distribución aparte)* | Lanzador nativo diminuto: despacho, actualización automática atómica y verificada |
| Capa | `shell/` | Proceso principal de Electron (TypeScript → esbuild): ventanas, puente IPC, gestión de procesos y componentes |
| Ejecutor | `ghrun/` | Ejecutor de procesos en Rust: un proceso por comando, límites de recursos a nivel de núcleo, vigilante de bloqueos |
| Carga útil | `server-app/` | El IDE en sí: UI, editor, panel de IA, componentes integrados (recargables en caliente) |

Electron está fijado a **22.3.27** a propósito — es la última línea que funciona en Windows 7 SP1. Los compromisos que esto implica y las defensas compensatorias están documentados en `SECURITY.md`.

<h2 align="center">Diseño del repositorio</h2>

```
shell/            Fuentes del proceso principal de Electron (TypeScript)
server-app/       Carga útil del IDE: core, panel de IA, editor, goods, locales (13 idiomas)
ghrun/            Fuentes del ejecutor de procesos en Rust + vigilante
shell-build/      Scripts de compilación: empaquetado esbuild, servidor de desarrollo, packaging
engines/          Manifiesto de componentes + binarios precompilados (ejecutor de procesos, ripgrep) + puentes Python
assets/           DLL de runtime VC++ locales de la app (compatibilidad con Windows 7)
ci/               Comprobaciones estáticas (node --check) y pruebas unitarias (node:test)
docs/             Glosario, notas públicas, papers/ (diseño y artículos, patentes, derecho de autor de software), guides/ (guías de uso)
.github/          Flujos de CI
```

<h2 align="center">Compilar y probar</h2>

Requisitos: **Node.js ≥ 16** (CI usa Node 20), npm. El producto tiene como objetivo Windows; los scripts de compilación funcionan en Windows, Linux y macOS.

```bash
npm ci              # instalar la cadena de herramientas de desarrollo (esbuild, TypeScript, …)
npm run build       # empaquetar shell/*.ts → shell-out/ (esbuild)
npm test            # pruebas unitarias (node:test) — máquina de codificación, comparación de versiones, tokenizador cmd, …
npm run check       # puerta local completa: sintaxis + tipos + pruebas
npm run lint        # ESLint (tres reglas, solo avisos) sobre la carga útil
npm run smoke       # humo de extremo a extremo: arranque → sondeo → salida (directorio temporal de datos aislado, código de salida distinto de cero si falla)
npm run dev         # bucle de desarrollo: esbuild watch + servidor de desarrollo + Electron
```

`npm test` cubre las partes donde un error corrompe datos en lugar de solo comportarse mal: la máquina de codificación de texto (BOM / UTF-8 estricto / GBK), el tokenizador de comandos de Windows (división de comillas / enrutamiento de spawn en array), la comparación semántica de versiones, el analizador de la sonda `.gitignore` y las reglas de fusión multi-instancia de las escuadras de ventanas. La CI (`.github/workflows/static-checks.yml`) ejecuta en cada push la puerta de sintaxis, `tsc --noEmit`, la suite de pruebas y el lint en modo solo avisos. `npm run smoke` arranca la capa real contra la webapp incluida en un directorio temporal aislado, espera la señal de disponibilidad del renderer, sondea el puente preload por IPC y sale con un código de estado — la CI (`.github/workflows/smoke.yml`) también lo ejecuta en cada push.

<h2 align="center">Lo que deliberadamente no está en este repositorio</h2>

Para que el árbol publicado siga siendo revisable, estas partes viven fuera:

| Parte | Motivo |
| --- | --- |
| `launcher/` | El lanzador nativo se distribuye como binario; sus fuentes se mantienen por separado |
| `op/`, `tools/`, `proxy/` | Canalización de traducción interna, herramientas de publicación, ayudantes de red |
| `do/` | Documentación de ingeniería interna |
| Salidas de compilación | `shell-out/`, paquetes empaquetados y artefactos de publicación nunca se versionan |

Por eso este repositorio no es una receta de un solo comando para reproducir el producto distribuido — es el núcleo legible y auditable: capa + carga útil + ejecutor + scripts de compilación, con las rutas de integridad de actualización completamente a la vista.

<h2 align="center">Seguridad y privacidad</h2>

- `SECURITY.md` — modelo de amenazas, defensas en su sitio (actualizaciones firmadas, endurecimiento de la navegación, escrituras atómicas) y los compromisos conocidos (por qué `webSecurity`/`sandbox` se relajan para contenido local; por qué Electron 22).
- `PRIVACY.md` — las clases exactas de campos de telemetría (solo contadores agregados y entorno; nunca contenido de archivos, prompts ni pulsaciones de teclado), más la naturaleza puramente local de los datos de proyecto y del portapapeles.
- `secret-guard` — un analizador local opcional que detecta formatos de credenciales conocidos antes de que se confirmen.

Los informes de seguridad son realmente bienvenidos: consulta `SECURITY.md` para el canal privado.

<h2 align="center">Contribuir</h2>

**Las pull requests externas están abiertas.** Informes de errores, correcciones, documentación, pruebas y correcciones de traducción son todos bienvenidos; las PR contra `qq` se revisan en 3 días laborables. Empieza por `CONTRIBUTING.md`, y consulta `TEAM.md` para ver quién mantiene qué área.

Los informes de seguridad van por el canal privado de `SECURITY.md` — por favor no abras una issue pública para esos temas.

¿Nuevo en la terminología (`floor`, `house`, `goods`, `qgs`, …)? Consulta `docs/GLOSSARY.md`. Para el mapa a nivel de módulo de la carga útil y sus puntos de integración globales, consulta `docs/MODULE-MAP.md`.

<h2 align="center">Licencia</h2>

**Código fuente público y auditable — pero no una licencia de código abierto.** Puedes ver y clonar el código para estudio personal, investigación y revisión de seguridad/auditoría. El uso comercial, la redistribución, los forks/espejos, las obras derivadas y la imitación de la UI/trade dress del producto no están permitidos. Términos completos: [`LICENSE`](LICENSE).

<h2 align="center">Contacto</h2>

- Sitio oficial: <https://www.gh555.com/qd> · Descargas: <https://www.gh555.com/dl/qqqide>
- Progreso del desarrollo desde el 2026.05.16: <https://github.com/gh555com/qqq/discussions/7>
- Registro de cambios: <https://www.gh555.com/gaea/d/qqqide#changelog>
- Correo: **info@gh555.com** (general) · **29492511@qq.com** (seguridad)

<p align="center">
Sichuan Dream Technology Co., Ltd. · Chengdu, China
</p>

<sub id="fn1">[1] Menos es más. Lo que de verdad necesitamos es solo la base más limpia, la que mejor libera la capacidad nativa del modelo. Con esa base podemos hacer cualquier cosa. qqqide incluye editor, el gestor de versiones con patente en trámite y todas las demás dependencias — listo para usar.</sub>

<sub id="fn2">[2] Para que las cuentas se puedan auditar, el servidor solo guarda el encabezado de tu pregunta. Por otra parte, si pides expresamente que se guarde — como al usar «Compartir» — el servidor la conserva solo según tu instrucción.</sub>

<sub id="fn3">[3] En esencia, qqqide puede ser la única IDE que puedes usar que está bajo la jurisdicción de la seguridad pública china.</sub>

<sub id="fn4">[4] Salvo que te pierdas algo a propósito, pronto te harás eso a ti mismo en tu propia casa.</sub>

<sub>Palabras clave: IDE de IA, IDE portátil, pegado WYSIWYG, pegar imagen, gestor de archivos, medios enriquecidos, vista previa de Markdown, vista previa de medios, línea de tiempo, diff, actualización cifrada, Ed25519, editor, Windows 7, búsqueda en todo el historial, direccionable en cinco niveles, 粘贴图片, ファイルマネージャー, Bild einfügen, 이미지 붙여넣기, Вставить изображение, لصق الصورة, Coller une image, Colar imagem, छवि चिपकाएं, Dán hình ảnh</sub>
