import * as admin from "firebase-admin";
import { HttpsError, CallableRequest } from "firebase-functions/v2/https";

export const ADMIN_ROLES = ["ADMIN"] as const;
export const MANAGER_ROLES = ["ADMIN", "GERENTE", "GERENTE_TICKETS", "SUPERVISOR"] as const;
export const STAFF_ROLES = ["ADMIN", "GERENTE", "GERENTE_TICKETS", "SUPERVISOR", "TECNICO", "CONTRATISTA"] as const;

const SUPER_ADMIN_EMAIL = (process.env.SUPER_ADMIN_EMAIL || "lcaa27@gmail.com").toLowerCase();

export interface CallerAuthContext {
    uid: string;
    email: string | null;
    role: string;
}

/**
 * Verifies that a callable Cloud Function caller is authenticated, active, and holds one of `allowedRoles`.
 * Reads both `rol` and legacy `role` fields from `users/{uid}` to stay consistent with firestore.rules and server-auth.ts.
 */
export async function requireCallerRole(
    auth: CallableRequest["auth"],
    allowedRoles: readonly string[] = MANAGER_ROLES
): Promise<CallerAuthContext> {
    if (!auth) {
        throw new HttpsError("unauthenticated", "Debes iniciar sesión para realizar esta acción.");
    }

    const email = typeof auth.token?.email === "string" ? auth.token.email.toLowerCase() : null;
    let role = "";

    if (email && email === SUPER_ADMIN_EMAIL) {
        role = "ADMIN";
    } else {
        const snap = await admin.firestore().collection("users").doc(auth.uid).get();
        const data = snap.exists ? snap.data() : null;
        if (data && data.activo === false) {
            throw new HttpsError("permission-denied", "Tu cuenta se encuentra desactivada.");
        }
        role = String(data?.rol || data?.role || "");
    }

    if (!allowedRoles.includes(role)) {
        throw new HttpsError("permission-denied", "No tienes permisos suficientes para esta operación.");
    }

    return { uid: auth.uid, email, role };
}
