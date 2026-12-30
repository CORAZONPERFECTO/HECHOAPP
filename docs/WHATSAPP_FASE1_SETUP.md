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
```

---

## 3. Desplegar únicamente las 2 funciones de la Fase 1

Cuando autorices el despliegue de prueba, despliega **solo** estas dos funciones nuevas (no toca el resto de tus Cloud Functions):

```bash
firebase deploy --only functions:whatsappOpsWebhook,functions:onWhatsappInboxCreated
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

## 5. Prueba en vivo (Criterios de Aceptación Fase 1)

1. Desde tu WhatsApp (agregado en la lista de prueba), envía un mensaje al número de prueba oficial de Meta, por ejemplo: `Hola prueba`.
2. En pocos segundos deberías recibir:
   - Saludo personalizado confirmando la conexión con **HECHO App (Fase 1)**.
   - Dos botones interactivos: **`Probar estado`** y **`Ver ayuda`**.
3. Toca **`Probar estado`** y verifica que responda confirmando HMAC-SHA256, idempotencia por `wamid` y motor asíncrono.
4. En **Firebase Console → Firestore**, verifica:
   - `whatsapp_inbox/{wamid}` con `status: "PROCESSED"` y `replyMetaMessageId`.
   - `whatsapp_ops_logs` con los eventos `MESSAGE_QUEUED` y `MESSAGE_PROCESSED` (y `latencyMs`).

---

## 6. Apagado de emergencia y Reversión (Rollback)

- **Pausa inmediata (sin borrar funciones):** configurar `WHATSAPP_OPS_ENABLED=false` y redesplegar `onWhatsappInboxCreated` (el webhook sigue devolviendo `200 OK` a Meta pero no procesa ni responde mensajes).
- **Reversión total en Firebase:**
  ```bash
  firebase functions:delete whatsappOpsWebhook onWhatsappInboxCreated
  ```
- **Reversión en Git:** `master` permanece completamente intacto porque todo vive en la rama `feat/whatsapp-ai-ops`.
