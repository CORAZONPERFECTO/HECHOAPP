# 🏗️ Stack Tecnológico de HECHOAPP

> Análisis actualizado al estado real del código fuente — Diciembre 2026

---

## 🎨 Modern Web Stack (Frontend)

```
Next.js 16 (App Router)  ←  El núcleo del proyecto
├── React 19              ←  Última versión estable de React
├── TypeScript 5.9        ←  Tipado estricto en app y Cloud Functions
├── Tailwind CSS 3.4      ←  Estilos utility-first (migración a v4 planeada para Sprint 3)
├── shadcn/ui + Radix UI  ←  Componentes accesibles (Select, Dialog, Tabs, Toast...)
└── Lucide React          ←  Iconografía consistente
```

### Capacidades clave del frontend

| Característica | Tecnología | Archivo clave |
|---|---|---|
| **PWA (Offline)** | `@ducanh2912/next-pwa` + Workbox | `next.config.ts` |
| **Drag & Drop** | `@dnd-kit/core` + `@dnd-kit/sortable` | `src/app/page.tsx` |
| **Gráficas** | Recharts 3 | `src/components/income/` |
| **Calendario** | `react-big-calendar` | `src/components/tickets/ticket-calendar.tsx` |
| **Formularios** | `react-hook-form` + Zod 4 | Formularios validados |
| **Mapas** | Mapbox GL 3 | Vista de ruta técnico |
| **Firma Digital** | `react-signature-canvas` | Cierre de tickets |
| **Exportación / Excel** | **ExcelJS** (dinámico) + `@react-pdf/renderer` + jsPDF + docx | `src/lib/excel-utils.ts`, `src/lib/dgii-tax-service.ts` |
| **Estado Global** | Zustand 5 | `src/stores/` |
| **Testing Unitario** | **Vitest 5** | `src/lib/__tests__/` |

---

## ☁️ Serverless Stack & Inteligencia Artificial

```
Google Firebase (hecho-srl-free)
├── 🔐 Firebase Auth      → Login/Logout, verificación ID token en servidor
├── 🗄️ Firestore          → Base de datos NoSQL en tiempo real + persistentLocalCache multipestaña
├── 📦 Firebase Storage   → Evidencias fotográficas, videos y PDFs con reglas por rol/MIME/tamaño
└── ⚡ Cloud Functions v2 → Node 22 + TypeScript 5.9 + auth centralizada por roles

Google Gemini AI (@google/genai >= 3.12 — Interactions API)
├── 🤖 Modelo Principal   → gemini-helium (extracción fiscal DGII, reportes, cotizaciones con function calling)
└── ⚡ Modelo Rápido      → gemini-3.5-flash-lite (respaldo rápido de baja latencia)
```

### Arquitectura de seguridad y servidor

- **Autenticación centralizada en API Routes:** [`src/lib/server-auth.ts`](file:///home/antigravity/CORAZONPERFECTO/HECHOAPP/src/lib/server-auth.ts) (`requireAuth`, `requireAuthToken`, `getAdminApp`, `isAllowedImageUrl` anti-SSRF).
- **Autenticación centralizada en Cloud Functions:** [`functions/src/utils/auth.ts`](file:///home/antigravity/CORAZONPERFECTO/HECHOAPP/functions/src/utils/auth.ts) (`requireCallerRole` validando `rol || role` y `activo !== false`).
- **Firestore Rules endurecidas:** [`firestore.rules`](file:///home/antigravity/CORAZONPERFECTO/HECHOAPP/firestore.rules) con RBAC por rol, bloqueo a usuarios inactivos, validación de campos en escritura, anti-escalada de privilegios y *Default Deny*.
- **Storage Rules endurecidas:** [`storage.rules`](file:///home/antigravity/CORAZONPERFECTO/HECHOAPP/storage.rules) con validación de roles vía `firestore.get`, límites de tamaño (5–50 MB) y validación de `contentType`.
- **Verificación de NCF duplicados en servidor:** [`/api/purchases/check-duplicate`](file:///home/antigravity/CORAZONPERFECTO/HECHOAPP/src/app/api/purchases/check-duplicate/route.ts) vía Admin SDK para que técnicos en campo detecten duplicados sin acceso global a `purchases`.

---

## 🔄 Flujo CI/CD

GitHub Actions ([`.github/workflows/ci.yml`](file:///home/antigravity/CORAZONPERFECTO/HECHOAPP/.github/workflows/ci.yml)) en **Node.js 22** ejecuta en cada push y PR a `master`:
1. `npm ci`
2. `npm run typecheck` (`tsc --noEmit`)
3. `npm test` (Vitest)
4. `npm run build` (Next.js producción)
5. `npm ci --prefix functions && npm run build --prefix functions`

Deploy:
- **Vercel:** automático en push a `master`.
- **Firebase:** `firebase deploy --only firestore:rules,storage,functions`.

---

## 📋 Próximas mejoras (Sprint 3)

- Migrar `@ducanh2912/next-pwa` → `@serwist/next` (habilitando Turbopack en producción y React Compiler).
- Migrar Tailwind CSS 3.4 → Tailwind CSS v4.
- Consolidar motores PDF y modernizar `python-worker` (o migrarlo a servicio único en Cloud Run).
- Migrar cola offline (`localStorage` + IndexedDB manual) a **Dexie.js** y dividir componentes monolíticos (`villa-bitacora.tsx`, `ticket-purchases.tsx`).
- Migrar roles a **Firebase Auth Custom Claims** e integrar **Sentry** para observabilidad en campo.
