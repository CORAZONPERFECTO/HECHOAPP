import { onDocumentWritten } from "firebase-functions/v2/firestore";
import * as admin from "firebase-admin";
import { normalizePhoneE164 } from "./security";
import {
    normalizeStaffRole,
    WHATSAPP_PHONE_INDEX_COLLECTION,
} from "./directory";
import { createFirestoreInboxStore, logWhatsappOpsEvent } from "./inbox";

/**
 * Keeps `whatsapp_phone_index/{e164}` in sync whenever a user is created, updated, or deleted in `users/{uid}`.
 * Guarantees O(1) phone authentication and immediate revocation when `activo` becomes false or phone changes.
 */
export const onUserPhoneSync = onDocumentWritten("users/{uid}", async (event) => {
    const uid = event.params.uid;
    const beforeData = event.data?.before.exists ? event.data.before.data() : null;
    const afterData = event.data?.after.exists ? event.data.after.data() : null;

    const oldPhone = normalizePhoneE164(beforeData?.telefono);
    const newPhone = normalizePhoneE164(afterData?.telefono);

    const db = admin.firestore();
    const indexCol = db.collection(WHATSAPP_PHONE_INDEX_COLLECTION);
    const store = createFirestoreInboxStore(db);

    // Clean up previous phone mapping if phone was removed, changed, or user deleted
    if (oldPhone && oldPhone !== newPhone) {
        const oldRef = indexCol.doc(oldPhone);
        const oldSnap = await oldRef.get();
        if (oldSnap.exists && oldSnap.data()?.uid === uid) {
            await oldRef.delete();
        }
    }

    if (!afterData || !newPhone) {
        return;
    }

    const email = typeof afterData.email === "string" ? afterData.email.toLowerCase() : null;
    const role = normalizeStaffRole(afterData.rol ?? afterData.role, email);
    const isActive = afterData.activo !== false;

    if (!role || !isActive) {
        // Remove index entry if user is deactivated or not an authorized staff role
        const curRef = indexCol.doc(newPhone);
        const curSnap = await curRef.get();
        if (curSnap.exists && curSnap.data()?.uid === uid) {
            await curRef.delete();
        }
        await logWhatsappOpsEvent(store, "PHONE_INDEX_SYNCED", {
            uid,
            phoneE164: newPhone,
            action: "REMOVED",
        });
        return;
    }

    await indexCol.doc(newPhone).set(
        {
            uid,
            phoneE164: newPhone,
            nombre: String(afterData.nombre || afterData.displayName || email || "Colaborador").trim(),
            email,
            rol: role,
            activo: true,
            updatedAt: admin.firestore.FieldValue.serverTimestamp(),
        },
        { merge: true }
    );

    await logWhatsappOpsEvent(store, "PHONE_INDEX_SYNCED", {
        uid,
        phoneE164: newPhone,
        rol: role,
        action: "UPSERTED",
    });
});
