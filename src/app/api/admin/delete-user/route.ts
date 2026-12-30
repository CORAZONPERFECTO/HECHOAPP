export const dynamic = "force-dynamic";
export const runtime = "nodejs";

import { NextRequest, NextResponse } from "next/server";
import * as admin from "firebase-admin";
import { getAdminApp, requireAuth, MANAGER_ROLES } from "@/lib/server-auth";

export async function POST(req: NextRequest) {
    try {
        const authz = await requireAuth(req, MANAGER_ROLES);
        if (!authz.ok) return authz.response;

        const { uid } = await req.json();

        if (!uid) {
            return NextResponse.json({ error: "UID requerido." }, { status: 400 });
        }

        if (uid === authz.ctx.uid) {
            return NextResponse.json({ error: "No puedes eliminar tu propia cuenta." }, { status: 400 });
        }

        const app = getAdminApp();
        const db = admin.firestore(app);

        if (authz.ctx.role !== "ADMIN") {
            const target = await db.collection("users").doc(uid).get();
            const targetRole = String(target.data()?.rol || target.data()?.role || "");
            if (targetRole === "ADMIN") {
                return NextResponse.json({ error: "Solo un ADMIN puede eliminar a otro ADMIN." }, { status: 403 });
            }
        }

        // 1. Borrar de Firebase Auth (si existe)
        try {
            await admin.auth(app).deleteUser(uid);
            console.log("Usuario borrado de Auth:", uid);
        } catch (authError: any) {
            // Si el usuario no existe en Auth, no importa, seguimos para borrarlo de Firestore
            if (authError.code !== "auth/user-not-found") {
                console.error("Error al borrar de Auth:", authError);
            }
        }

        // 2. Borrar de Firestore
        await db.collection("users").doc(uid).delete();
        console.log("Usuario borrado de Firestore:", uid);

        return NextResponse.json({ success: true, message: "Usuario eliminado completamente del sistema." });

    } catch (error: any) {
        console.error("Error deleting user:", error);
        return NextResponse.json(
            { error: error.message || "Error interno al eliminar el usuario." },
            { status: 500 }
        );
    }
}
