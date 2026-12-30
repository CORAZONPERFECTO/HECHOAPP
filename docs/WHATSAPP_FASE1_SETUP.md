# Guía de Configuración — WhatsApp Fase 1 (Conectividad Segura)

Esta guía explica paso a paso cómo conectar el **número de prueba oficial de Meta for Developers** con las Cloud Functions de la Fase 1 (`whatsappOpsWebhook` y `onWhatsappInboxCreated`) sin afectar ninguna funcionalidad existente de HECHOAPP.

---

## 1. Obtener credenciales en Meta for Developers

1. Entra a [Meta for Developers](https://developers.facebook.com/) y abre tu App de tipo **Business** (o crea una nueva y agrega el producto **WhatsApp**).
2. Ve a **WhatsApp → API Setup**:
   - Copia el **Temporary access token** (para Fase 1) → será `WHATSAPP_ACCESS_TOKEN`.
   - Copia el **Phone number ID** del número de prueba oficial → será `WHATSAPP_PHONE_NUMBER_ID`.
   - En **To (Manage phone number list)**, agrega tu número personal de WhatsApp (ej. `+1 809 ...`) y verifica el código OTP que Meta te enviará. *(En modo prueba, Meta solo entrega mensajes a números agregados en esta lista).*
3. Ve a **App Settings → Basic**:
   - Copia el **App Secret** → será `WHATSAPP_APP_SECRET` (este secreto permite verificar la firma criptográfica `X-Hub-Signature-256` en cada mensaje entrante).
4. Inventa una clave aleatoria segura para el *handshake* de verificación (ejemplo: `hecho-wa-verify-2026-x9k2`) → será `WHATSAPP_VERIFY_TOKEN`.

---

## 2. Cargar secretos en Firebase (sin guardarlos en GitHub)

Desde la carpeta raíz de `HECHOAPP`, ejecuta estos comandos en tu terminal (Firebase te pedirá pegar el valor de cada secreto de forma segura):

```bash
firebase functions:secrets:set WHATSAPP_VERIFY_TOKEN
firebase functions:secrets:set WHATSAPP_APP_SECRET
firebase functions:secrets:set WHATSAPP_ACCESS_TOKEN
firebase functions:secrets:set WHATSAPP_PHONE_NUMBER_ID
firebase functions:secrets:set GEMINI_API_KEY
```

---

## 3. Desplegar únicamente las funciones de WhatsApp Ops (Fases 1 a 4)

Cuando autorices el despliegue de prueba, despliega **solo** estas funciones nuevas (no toca el resto de tus Cloud Functions):

```bash
firebase deploy --only functions:whatsappOpsWebhook,functions:onWhatsappInboxCreated,functions:onUserPhoneSync
```

Al terminar, la terminal te mostrará la URL pública de **`whatsappOpsWebhook`**, por ejemplo:
`https://whatsappopswebhook-xxxxxxxxxx-uc.a.run.app`

---

## 4. Registrar el Webhook en Meta for Developers

1. En Meta for Developers, ve a **WhatsApp → Configuration → Webhook → Edit**:
   - **Callback URL:** pega la URL de `whatsappOpsWebhook`.
   - **Verify token:** pega exactamente tu `WHATSAPP_VERIFY_TOKEN`.
   - Haz clic en **Verify and save**.
     - Meta hará una petición `GET`; si todo coincide, verás el check verde y quedará registrado `WEBHOOK_VERIFIED` en la colección `whatsapp_ops_logs` de Firestore.
2. En **Webhook fields**, haz clic en **Manage** y suscríbete al campo **`messages`**.

---

## 5. Prueba en vivo (Fases 1, 2, 3 y 4)

1. Verifica que tu usuario en Firestore (`users/{uid}`) tenga tu número de WhatsApp en el campo `telefono` y `activo: true`.
2. Desde tu WhatsApp (agregado en la lista de prueba de Meta), envía `hola` al número de prueba oficial:
   - Recibirás saludo personalizado con tu nombre y rol verificado, más una **Lista Interactiva** con tus órdenes activas (`TK-...` + cliente/villa).
   - Al tocar una orden verás su ficha resumida con el botón **Reportar avance**.
   - Si eres Admin/Gerente, prueba escribir **`buscar Villa`** o **`buscar <nombre de cliente>`**.
3. **Prueba conversacional y registro real (Fases 3 y 4):**
   - Envía un reporte natural, por ejemplo: `"Estoy en el apartamento B301. El aire tiene un liqueo de agua. Encontré el drenaje obstruido, lo limpié y ahora está funcionando correctamente"`.
   - El asistente identificará la orden (o te pedirá elegir si hay más de una), extraerá los campos con `gemini-3.5-flash-lite` y preguntará **únicamente los datos faltantes**.
   - Prueba tocar **Pausar borrador**, iniciar otro reporte en otra orden, y luego escribir **`borradores`** para retomar el primero sin mezclar datos.
   - Al completar todos los datos, revisa el resumen y toca **Confirmar**:
     - **Sobre orden existente:** actualiza diagnóstico/solución/pruebas en `tickets/{id}` (sin autocerrarla a `COMPLETED`), agrega el evento en `ticketEvents` y auditoría en `auditLogs`.
     - **Servicio extra (Subticket):** genera `TK-YYYY-MM-DD-XXX-S1` heredando cliente y villa de la orden padre.
     - **Trabajo no programado:** genera `BOR-YYYY-MM-DD-XXX` (`PENDING_VALIDATION`) si eres técnico, o `TK-YYYY-MM-DD-XXX` si eres gerente/admin.
   - Recibirás tu comprobante oficial por WhatsApp con el número y el ID del registro, y la campana de notificaciones de HECHOAPP mostrará la alerta a los supervisores con enlace directo `/tickets/{id}`.
4. **Control de presupuesto IA (opcional en Firestore):**
   - Por defecto: tope mensual `$25 USD`, tope diario por colaborador `$1.50 USD`, alertas al `70%` y `90%`.
   - Puedes ajustar estos límites en cualquier momento en el documento `ai_budget_config/whatsapp_ops` (`aiEnabled`, `monthlyCapUsd`, `dailyUserCapUsd`, `alertThresholds`).
5. En **Firebase Console → Firestore**, verifica:
   - `whatsapp_inbox/{wamid}` con `status: "PROCESSED"`, `phase: "PHASE_4_REGISTRATION"`.
   - `tickets/{id}`, `ticketEvents`, `auditLogs` y `users/{supervisorUid}/notifications`.
   - `ai_usage_ledger` y `ai_budget_usage` con tokens y coste estimado por llamada.
   - `whatsapp_ops_logs` con auditoría completa (`DRAFT_COMMITTED`, `SUPERVISOR_NOTIFIED`).

---

## 6. Apagado de emergencia y Reversión (Rollback)

- **Pausa inmediata solo de la IA (dejando Fase 2 activa):** establecer `aiEnabled: false` en `ai_budget_config/whatsapp_ops`.
- **Pausa total de WhatsApp Ops:** configurar `WHATSAPP_OPS_ENABLED=false` y redesplegar `onWhatsappInboxCreated` (el webhook sigue devolviendo `200 OK` a Meta pero no procesa mensajes).
- **Reversión total en Firebase:**
  ```bash
  firebase functions:delete whatsappOpsWebhook onWhatsappInboxCreated onUserPhoneSync
  ```
- **Reversión en Git:** `master` permanece completamente intacto porque todo vive en la rama `feat/whatsapp-ai-ops`.
