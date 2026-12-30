"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.onUserPhoneSync = void 0;
const firestore_1 = require("firebase-functions/v2/firestore");
const admin = require("firebase-admin");
const security_1 = require("./security");
const directory_1 = require("./directory");
const inbox_1 = require("./inbox");
/**
 * Keeps `whatsapp_phone_index/{e164}` in sync whenever a user is created, updated, or deleted in `users/{uid}`.
 * Guarantees O(1) phone authentication and immediate revocation when `activo` becomes false or phone changes.
 */
exports.onUserPhoneSync = (0, firestore_1.onDocumentWritten)("users/{uid}", async (event) => {
    const uid = event.params.uid;
    const beforeData = event.data?.before.exists ? event.data.before.data() : null;
    const afterData = event.data?.after.exists ? event.data.after.data() : null;
    const oldPhone = (0, security_1.normalizePhoneE164)(beforeData?.telefono);
    const newPhone = (0, security_1.normalizePhoneE164)(afterData?.telefono);
    const db = admin.firestore();
    const indexCol = db.collection(directory_1.WHATSAPP_PHONE_INDEX_COLLECTION);
    const store = (0, inbox_1.createFirestoreInboxStore)(db);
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
    const role = (0, directory_1.normalizeStaffRole)(afterData.rol ?? afterData.role, email);
    const isActive = afterData.activo !== false;
    if (!role || !isActive) {
        // Remove index entry if user is deactivated or not an authorized staff role
        const curRef = indexCol.doc(newPhone);
        const curSnap = await curRef.get();
        if (curSnap.exists && curSnap.data()?.uid === uid) {
            await curRef.delete();
        }
        await (0, inbox_1.logWhatsappOpsEvent)(store, "PHONE_INDEX_SYNCED", {
            uid,
            phoneE164: newPhone,
            action: "REMOVED",
        });
        return;
    }
    await indexCol.doc(newPhone).set({
        uid,
        phoneE164: newPhone,
        nombre: String(afterData.nombre || afterData.displayName || email || "Colaborador").trim(),
        email,
        rol: role,
        activo: true,
        updatedAt: admin.firestore.FieldValue.serverTimestamp(),
    }, { merge: true });
    await (0, inbox_1.logWhatsappOpsEvent)(store, "PHONE_INDEX_SYNCED", {
        uid,
        phoneE164: newPhone,
        rol: role,
        action: "UPSERTED",
    });
});
//# sourceMappingURL=phone-sync.js.map