"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.STAFF_ROLES = exports.MANAGER_ROLES = exports.ADMIN_ROLES = void 0;
exports.requireCallerRole = requireCallerRole;
const admin = require("firebase-admin");
const https_1 = require("firebase-functions/v2/https");
exports.ADMIN_ROLES = ["ADMIN"];
exports.MANAGER_ROLES = ["ADMIN", "GERENTE", "GERENTE_TICKETS", "SUPERVISOR"];
exports.STAFF_ROLES = ["ADMIN", "GERENTE", "GERENTE_TICKETS", "SUPERVISOR", "TECNICO", "CONTRATISTA"];
const SUPER_ADMIN_EMAIL = (process.env.SUPER_ADMIN_EMAIL || "lcaa27@gmail.com").toLowerCase();
/**
 * Verifies that a callable Cloud Function caller is authenticated, active, and holds one of `allowedRoles`.
 * Reads both `rol` and legacy `role` fields from `users/{uid}` to stay consistent with firestore.rules and server-auth.ts.
 */
async function requireCallerRole(auth, allowedRoles = exports.MANAGER_ROLES) {
    if (!auth) {
        throw new https_1.HttpsError("unauthenticated", "Debes iniciar sesión para realizar esta acción.");
    }
    const email = typeof auth.token?.email === "string" ? auth.token.email.toLowerCase() : null;
    let role = "";
    if (email && email === SUPER_ADMIN_EMAIL) {
        role = "ADMIN";
    }
    else {
        const snap = await admin.firestore().collection("users").doc(auth.uid).get();
        const data = snap.exists ? snap.data() : null;
        if (data && data.activo === false) {
            throw new https_1.HttpsError("permission-denied", "Tu cuenta se encuentra desactivada.");
        }
        role = String(data?.rol || data?.role || "");
    }
    if (!allowedRoles.includes(role)) {
        throw new https_1.HttpsError("permission-denied", "No tienes permisos suficientes para esta operación.");
    }
    return { uid: auth.uid, email, role };
}
//# sourceMappingURL=auth.js.map