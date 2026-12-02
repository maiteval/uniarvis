# Configurar Amigos con Supabase

Amigos es **opcional**. Si no haces estos pasos, la app sigue funcionando 100 % en tu navegador y la pestaña Amigos ofrece **Probar con datos de ejemplo**: un backend en memoria con amigos, invitaciones y fechas ficticias, sin ninguna petición de red. Solo si quieres usar amigos reales necesitas Supabase.

## 1. Crear el proyecto (≈ 5 min)

1. Entra a [supabase.com/dashboard](https://supabase.com/dashboard), crea una cuenta gratuita y un proyecto nuevo.
2. Nombre: por ejemplo `uarvis`. Región: **South America (São Paulo)**, la más cercana a Chile.
3. Guarda la contraseña de la base de datos en un lugar seguro (la app no la necesita).
4. Espera a que el proyecto termine de crearse (1–2 minutos).

## 2. Ejecutar el esquema (≈ 2 min)

1. En el proyecto, abre **SQL Editor → New query**.
2. Copia y pega **todo** el contenido de `supabase/schema.sql`.
3. Presiona **Run**. Debe terminar con «Success». Si Supabase muestra una advertencia sobre operaciones destructivas (por los `drop policy if exists`), confirma: el script se puede ejecutar más de una vez sin perder datos.

Eso crea las tablas de Amigos (`profiles`, `friendships`, `shared_events`, `study_sessions`, `session_invites` y `friendship_tombstones`), las opcionales `usage_events` y `feedback`, activa RLS en todas, crea las funciones internas en el esquema `private` (que la API no expone), los RPCs y un trigger que crea el perfil y el código de amigo automáticamente al registrarse. En **Table Editor** deberías ver las tablas con la etiqueta de RLS activada.

## 3. Configurar el inicio de sesión (≈ 2 min)

La app usa **correo y contraseña**. Así no depende del correo de Supabase, que en el plan gratuito solo envía 2 mensajes por hora y solo a miembros de tu equipo.

1. Ve a **Authentication → Sign In / Providers → Email**.
2. Deja **Enable Email provider** activado.
3. **Desactiva «Confirm email»**. Si queda activado, la cuenta se crea pero nadie puede entrar hasta confirmar un correo que probablemente no llegará.
4. En **Minimum password length** pon `8`.
5. Guarda.

Más adelante, si conectas un servicio de correo propio (SMTP), puedes volver a activar la confirmación y agregar «olvidé mi contraseña».

## 4. Copiar la URL y la clave publicable (≈ 2 min)

1. Arriba en el proyecto, toca **Connect** (o ve a **Project Settings → API Keys**).
2. Copia la **Project URL** (`https://xxxx.supabase.co`) y la **Publishable key** (`sb_publishable_...`). Si tu proyecto solo muestra la clave antigua **anon public** (`eyJ...`), también sirve.
3. Abre `js/config.js` y complétalo:

```js
const SUPABASE_URL='https://TU_PROYECTO.supabase.co';
const SUPABASE_ANON_KEY='sb_publishable_TU_CLAVE';
```

4. Guarda, recarga la app, entra a **Social → Amigos** y toca **Probar conexión**. Debe decir «Conectado a Supabase».

La clave publicable **es pública por diseño**: cualquiera que abra la app puede verla, y está bien subirla a GitHub. La seguridad la dan las reglas **RLS** de `schema.sql`. **Nunca** pongas en `config.js` la clave secreta (`sb_secret_...`) ni la `service_role`: la app se niega a usarlas.

## 5. Probar con dos cuentas (≈ 10 min)

1. En tu navegador normal: **Social → Amigos → Crear cuenta** con tu nombre, un correo y una contraseña.
2. En una **ventana de incógnito** (Ctrl + Shift + N): crea otra cuenta con otro correo.
3. Copia el código de amigo de una cuenta e ingrésalo en la otra; acepta la solicitud.
4. Crea una sesión de estudio e invita a la otra cuenta; acéptala desde la ventana de incógnito y revisa que aparezca en **Planificación → Semana**.
5. Activa «Compartir las fechas de este ramo» en un ramo y revisa que la otra cuenta vea esas fechas.

En **Authentication → Users** verás las cuentas creadas y en **Table Editor** las filas de cada tabla.

## 6. Estudiar juntos (pomodoro compartido)

**Social → Estudiar juntos** crea una sala de pomodoro en tiempo real con tus amigos: todos ven el mismo reloj y el Arvis de cada persona aparece estudiando junto a los demás.

- Usa las tablas `pomodoro_rooms` y `pomodoro_room_members` y los RPCs `create_pomodoro_room`, `join_room`, `leave_room`, `room_sync`, `room_control`, `room_advance`, `my_rooms` y `close_room`, que están en `schema.sql`.
- **Si ya habías ejecutado `schema.sql` antes de esta función, vuelve a ejecutarlo completo** (SQL Editor → pegar → Run). No borra tus cuentas ni tus datos. Si no lo haces, la app muestra «Falta actualizar la base de datos de Supabase».
- No usa websockets: cada participante consulta la sala cada 3 s y el servidor guarda la hora exacta de término, así que todos ven el mismo reloj. Iniciar, pausar o saltar se refleja en los demás en 3 s o menos.
- Al servidor van el título y ramo de la sala, quién participa, el estado del reloj y los accesorios equipados de cada Arvis. **Nunca** el ánimo de Arvis, la energía, el check-in ni las notas.
- Para probarlo: con las dos cuentas del paso 5, crea una sala desde una e invita a la otra; en la otra aparece la invitación (puede tardar hasta 30 s) y al tocar **Unirme** ambos ven el mismo reloj.

## 7. Chat de Arvis con IA real (modo Personal, ≈ 15 min)

En modo Personal, el chat de Arvis responde con **Gemini**, la IA de Google. La clave de Gemini **nunca** va en `js/config.js` ni en ningún archivo de la app (GitHub Pages es público): vive como secreto en Supabase y solo la usa la Edge Function `arvis-chat`.

1. **Clave de Gemini:** entra a [Google AI Studio](https://aistudio.google.com) → *Get API key* → crea una clave y cópiala.
2. **Secreto en Supabase:** *Edge Functions → Secrets* → agrega `GEMINI_API_KEY` con la clave.
   Opcionales: `GEMINI_MODEL` (por defecto `gemini-flash-latest`) y `ARVIS_LIMITE_DIARIO` (por defecto `30` mensajes por persona al día).
3. **Tabla de cupos:** en *SQL Editor* ejecuta el bloque "Chat de Arvis con IA real" del final de `supabase/schema.sql` (o el archivo completo; se puede repetir sin errores).
4. **Desplegar la función:** *Edge Functions → Deploy a new function → Via editor*, nombre `arvis-chat`, pega el contenido de `supabase/functions/arvis-chat/index.ts` y presiona *Deploy*. Deja activada la verificación de JWT.
   Con la CLI: `supabase functions deploy arvis-chat`.
5. **Probar:** en la app (modo Personal), inicia sesión en *Social → Amigos*, abre "Pregúntale a Arvis", acepta el permiso y pregunta "¿qué tengo esta semana?".

Cómo funciona y qué se envía:
- Solo usuarios con sesión pueden usar el chat; cada cuenta tiene un cupo diario (`public.ai_usage`, que solo guarda cuántos mensajes se usaron, nunca su contenido).
- La app envía únicamente: ramos y notas, fechas de los próximos 21 días, tareas de hoy y mañana y la capacidad del día. **Nunca** el check-in, energía, ánimo, sueño, diario, nombre, correo ni carrera.
- Antes del primer uso se pide permiso explícito (se puede retirar en *Ajustes → Tema*). En el nivel gratuito, Google puede usar lo enviado para mejorar sus productos; el aviso lo explica.
- Arvis no cambia nada por su cuenta: propone agregar, mover o eliminar fechas o marcar tareas, y el estudiante confirma.
- Si la función no está desplegada o falla, el chat muestra "No pude conectarme ahora" y el resto de la app sigue funcionando.
- El modo Institucional sigue con la IA simulada (no llama a esta función).

## Cosas a tener en cuenta

- **Proyecto pausado:** en el plan gratuito, Supabase pausa los proyectos tras una semana sin actividad. Si la app dice que no puede conectarse, entra al panel y toca **Restore project**. Antes de una presentación, abre la app el día anterior.
- **Olvidé mi contraseña:** todavía no existe (necesita un servicio de correo). Mientras tanto puedes borrar al usuario desde **Authentication → Users** y crear la cuenta de nuevo.
- **Modo demo:** si `config.js` queda vacío, Amigos ofrece **Probar con datos de ejemplo** sin ninguna petición de red.

## Métricas de uso y comentarios

Ambas funciones son opcionales y están **apagadas por defecto** en **Ajustes → Privacidad**.

- Al activar las estadísticas se genera un `anon_id` aleatorio (`crypto.randomUUID`) que no se liga a `auth.users`, al correo ni al correo institucional. El intervalo entre envíos es de un día: se manda un único lote a `usage_events` con `anon_id`, `evento`, `seccion` (solo en `seccion_vista` y `modo_elegido`), `dia` (sin hora), `university`, `career` (solo si están llenos) y `app_version`.
- Lista blanca de eventos: `app_abierta`, `seccion_vista`, `pomodoro_completado`, `flashcards_repasadas`, `certamen_activado`, `ics_importado`, `syllabus_importado`, `notas_calculadas`, `amigo_agregado`, `modo_elegido`. Cualquier otro evento se descarta en el cliente y la tabla vuelve a validarlo con un `check`.
- Al desactivar las estadísticas se borran el ID y la cola pendiente. Sin Supabase configurado o sin red no se envía nada y la app no muestra errores.
- Los comentarios se envían desde el mismo apartado a `feedback` con `dia`, `tipo` (`idea`, `problema`, `otro`), `mensaje` (≤ 1000 caracteres), `university`, `career` y `app_version`. Sin Supabase, el botón **Copiar comentario** lo deja en el portapapeles.
- `usage_events` y `feedback` permiten `insert` a `anon` y `authenticated`; `select` solo a `service_role`. La vista `usage_events_weekly` agrega por semana, evento y universidad con `count(distinct anon_id)` como `usuarios_unicos`, y tampoco se expone a `anon`/`authenticated`.

## Privacidad

Si usas Amigos, se envían a Supabase: tu correo y tu contraseña (Supabase la guarda protegida, nunca en texto plano), nombre visible, código de amigo, relaciones de amistad, fechas de los ramos que marques como compartidos y sesiones de estudio. Si activas estadísticas o envías un comentario, se añaden solo los campos enumerados arriba.

**Nunca** se envían check-ins, energía, ánimo, sueño, diario ni notas personales: no hay tablas para esos datos en el esquema y el cliente no los incluye en ningún cuerpo de petición. Las calificaciones tampoco se guardan en el servidor; solo si el estudiante acepta el chat de Arvis con IA, cada mensaje las envía (junto con ramos, fechas y tareas) a la función `arvis-chat`, que las pasa a Gemini para responder y no las guarda (ver sección 7). La universidad y la carrera son opcionales; «Prefiero no decir» no se envía.

Para borrar todo lo que sí está en el servidor, usa **Amigos → Eliminar mi cuenta y mis datos del servidor**. Eso llama al RPC `delete_my_account()` y borra perfil, amistades, fechas, sesiones e invitaciones por cascada. No afecta tus datos locales ni tu respaldo JSON, ni borra los eventos anónimos: para dejar de compartirlos, desactiva el interruptor en **Ajustes → Privacidad**.

La Ley 21.719 de protección de datos personales de Chile aplica a lo que se guarda en el servidor si activas Amigos, las estadísticas o los comentarios. Esto no es asesoría legal.

## Pruebas

`npm test` ejecuta `social.test.js` y `metrics.test.js` con un Supabase simulado por `page.route()`: no necesitas un proyecto real ni credenciales para correr las pruebas.
