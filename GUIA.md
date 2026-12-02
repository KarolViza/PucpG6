# App PUCP Grupo 6: dashboard + registro de créditos (Azure Static Web Apps + Azure SQL)

## Qué hace
- **Home / Reports:** dashboard con datos en vivo de Azure SQL (participación de Interbank, créditos por mes, estados, distritos, últimas operaciones).
- **Registrar** (solo para correos autorizados a escribir):
  - **Nuevo crédito:** cliente (existente o nuevo) + vivienda + cotización + operación, **todo en una sola transacción** (si algo falla no queda nada a medias).
  - **Cliente:** registrar un cliente solo.
  - **Cambiar estado:** pasar operaciones En evaluación → Aprobado/Rechazado/Desistido y Aprobado → Desembolsado/Desistido.
  - **Mercado del mes:** registrar el total del mercado de cada mes (denominador del indicador).
- Cada alta o cambio queda en la tabla `G6.AUDITORIA` (quién, qué, cuándo; sin datos personales).

## Reglas que aplica (las mismas que siguen tus datos)
- Monto financiado = monto solicitado; cuota inicial = valor del inmueble − monto; monto desembolsado = monto solo si el estado es Desembolsado.
- Estados finales: Rechazado, Desistido y Desembolsado no se pueden cambiar desde la página.
- Un desembolso cuenta en el **mes de su fecha** (al desembolsar una operación antigua se usa la fecha de desembolso).
- Un mes aparece en el gráfico de participación **solo si tiene dato de mercado**; la página avisa cuando falta.
- Interbank no puede superar al mercado de un mes (la API lo rechaza).
- No hay opción de borrar: el usuario de escritura no tiene permiso DELETE.

## Pasos de configuración

### 1. Base de datos
Portal → base `pucp_g6` → **Editor de consultas** (con el administrador) → pega y ejecuta `1_configurar_base_de_datos.sql`
(cambia antes la contraseña). Crea la tabla de auditoría y el usuario `dashboard_app`, que puede leer, agregar registros y cambiar estados, pero no borrar ni modificar tablas.

### 2. Firewall
Servidor SQL → **Redes** → "Permitir que los servicios y recursos de Azure accedan a este servidor" (ya debería estar marcado).

### 3. Variables de entorno (Static Web App → Variables de entorno)
| Nombre | Valor |
|---|---|
| `SQL_SERVER` | `pucpg6.database.windows.net` |
| `SQL_DATABASE` | `pucp_g6` |
| `SQL_USER` / `SQL_PASSWORD` | `dashboard_app` y su contraseña |
| `AAD_CLIENT_ID` | `ac6d1a14-9cce-4830-b623-efdc1daf1697` |
| `WRITER_EMAILS` | correos que **pueden registrar y consultar**, separados por coma |
| `ALLOWED_EMAILS` / `ALLOWED_DOMAINS` | (opcional) quienes solo **consultan** |

(Opcional: si quieres separar lectura y escritura con dos usuarios de SQL, define también `SQL_WRITE_USER` / `SQL_WRITE_PASSWORD`; la API los usa solo para escribir.)

Sin ninguna de las listas, nadie entra. Estar en `ALLOWED_*` no da permiso de escritura.

### 4. Subir a GitHub
Reemplaza en el repositorio: `index.html`, `staticwebapp.config.json`, la carpeta `api/` y el workflow de `.github/workflows/`
(tiene `api_location: "api"`). Commit en `main` y espera el visto verde en **Actions**.

### 5. Probar (en este orden)
1. Entra con un correo de `WRITER_EMAILS`: debe verse el menú **Registrar**.
2. **Cliente** → registra uno de prueba. 3. **Nuevo crédito** → regístralo. 4. Revisa **Reports → Últimas operaciones**.
5. Revisa la auditoría en el Editor de consultas: `SELECT TOP 50 * FROM G6.AUDITORIA ORDER BY AUDITORIA_ID DESC;`

## Si algo falla
| Mensaje | Causa probable |
|---|---|
| "no tiene permiso para registrar" | El correo no está en `WRITER_EMAILS` |
| "La API no tiene permisos en la base de datos" | No se ejecutó el script del paso 1 o falló a medias |
| "No se pudo consultar la base de datos" / error de login SQL | Firewall (paso 2), usuario/contraseña de las variables |
| 404 en `/api/...` | La carpeta `api/` no se subió o `api_location` está vacío |
| "Sesión no válida o vencida" | Vuelve a iniciar sesión; revisa `AAD_CLIENT_ID` |
| Una base serverless tarda | Estaba pausada; reintenta en un minuto |

## Seguridad (resumen)
Las credenciales viven solo en Azure. Toda consulta usa parámetros (sin concatenar texto del usuario). El token de Microsoft se valida
en el servidor en cada llamada. El usuario de SQL tiene permisos mínimos (sin DELETE ni cambios de estructura). La búsqueda de clientes devuelve el documento
enmascarado y solo a escritores. Registra únicamente los datos personales necesarios (Ley N.º 29733).


---

# NUEVO: portal con 3 roles (Cliente, Asesor, Gerente)

## Qué hace cada rol
| Rol | Quién es | Qué ve / hace |
|---|---|---|
| **Cliente** | Cualquiera que inicie sesión con una cuenta Microsoft | Cotiza (recibe correo con la cuota estimada) → sube documentos → confirma "Sí, deseo solicitar" (recibe correo: respuesta en hasta 7 días) → recibe correo de APROBADO o RECHAZADO. Solo ve lo suyo. |
| **Asesor** | Correos en `ASESOR_EMAILS` | Bandeja **Solicitudes** (datos, documentos, días para responder), **Aprobar / Rechazar** (el rechazo exige motivo), y la pantalla **Registrar** de antes. |
| **Gerente** | Correos en `GERENTE_EMAILS` | Dashboard e indicadores (incluye solicitudes web en evaluación). |

Si un correo está en varias listas, aparece "Trabajar como" en el menú del avatar para cambiar de rol (útil para probar con tu equipo).

## Pasos nuevos
1. **Ejecuta de nuevo `1_configurar_base_de_datos.sql`** (como administrador): crea 4 tablas nuevas y permisos. Es seguro repetirlo.
2. **Correos (Azure Communication Services Email, gratis para pruebas)**:
   1. Portal de Azure → crear **Communication Services** y **Email Communication Services**.
   2. En Email Communication Services → *Provision domains* → **Azure managed domain** (crea un remitente tipo `DoNotReply@xxxx.azurecomm.net`).
   3. En Communication Services → *Email → Domains* → conectar ese dominio.
   4. Communication Services → *Keys* → copia la **Connection string**.
3. En tu Static Web App → *Environment variables* agrega:

| Variable | Valor |
|---|---|
| `ASESOR_EMAILS` | correos de los asesores, separados por coma |
| `GERENTE_EMAILS` | correos de los gerentes, separados por coma |
| `ACS_CONNECTION_STRING` | la connection string del paso 2 |
| `MAIL_FROM` | el remitente (`DoNotReply@xxxx.azurecomm.net`) |
| `TASA_ANUAL` | (opcional) TEA referencial, por defecto `0.095` |
| `MAX_FINANCIAMIENTO` | (opcional) por defecto `0.9` (cuota inicial mínima 10 %) |
| `BLOQUEAR_AUTOAPROBACION` | (opcional) `true` = un asesor no puede resolver una solicitud hecha con su propia cuenta |

   `WRITER_EMAILS` / `ALLOWED_EMAILS` / `ALLOWED_DOMAINS` siguen funcionando (equivalen a asesor y gerente).
4. Sube los archivos a GitHub como antes y espera el check verde en Actions.

## Cosas a saber
- Si el correo no está configurado o falla, **la cotización/solicitud igual se guarda** y la pantalla avisa. Cada intento queda en la tabla `G6.CORREO_LOG`.
- Documentos: PDF/JPG/PNG de hasta 3 MB, máx. 8 por solicitud; se guardan en la base (`G6.DOCUMENTO`). Obligatorios para solicitar: **DNI** y **Sustento de ingresos**.
- La cotización vale 30 días. Máx. 10 cotizaciones por día por cuenta.
- Tasa y cuota son **referenciales** (sistema francés); no son una oferta.
- Como cualquiera puede entrar como cliente, no pongas datos reales de personas en una web de prueba.
- Puedes mover "Desembolsado" desde Registrar → Cambiar estado.


## Estructura de la API (importante)
- `api/` es lo que se **despliega**: contiene un solo archivo empaquetado (`api/dist/functions.js`, con todas las librerías adentro). Así Azure instala muy poco y el despliegue es rápido.
- `api-src/` es el **código fuente**. Solo hace falta si quieres modificar la API: edita los archivos de `api-src/src`, ejecuta `npm install` y `npm run build` dentro de `api-src`, y sube el nuevo `api/dist/functions.js`.
- Si solo vas a usar la app tal como está, no toques `api-src`.
