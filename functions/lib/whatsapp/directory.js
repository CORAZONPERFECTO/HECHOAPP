"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.WHATSAPP_PHONE_INDEX_COLLECTION = void 0;
exports.normalizeStaffRole = normalizeStaffRole;
exports.isManagerRole = isManagerRole;
exports.createFirestoreDirectoryStore = createFirestoreDirectoryStore;
exports.resolveCollaboratorByPhone = resolveCollaboratorByPhone;
const admin = require("firebase-admin");
const security_1 = require("./security");
exports.WHATSAPP_PHONE_INDEX_COLLECTION = "whatsapp_phone_index";
const MANAGER_ROLES = new Set([
    "ADMIN",
    "GERENTE",
    "GERENTE_TICKETS",
    "SUPERVISOR",
]);
const ALLOWED_STAFF_ROLES = new Set([
    "ADMIN",
    "GERENTE",
    "GERENTE_TICKETS",
    "SUPERVISOR",
    "TECNICO",
    "CONTRATISTA",
]);
const SUPER_ADMIN_EMAIL = (process.env.SUPER_ADMIN_EMAIL || "lcaa27@gmail.com").toLowerCase();
function normalizeStaffRole(rawRole, email) {
    if (email && email.toLowerCase() === SUPER_ADMIN_EMAIL) {
        return "ADMIN";
    }
    if (typeof rawRole !== "string")
        return null;
    const upper = rawRole
        .trim()
        .toUpperCase()
        .normalize("NFD")
        .replace(/[\u0300-\u036f]/g, "");
    if (upper === "TECNICO")
        return "TECNICO";
    if (ALLOWED_STAFF_ROLES.has(upper)) {
        return upper;
    }
    return null;
}
function isManagerRole(role) {
    return MANAGER_ROLES.has(role);
}
function buildAuthorizedCollaborator(user, phoneE164) {
    const email = user.email ? user.email.toLowerCase() : null;
    const isSuperAdmin = Boolean(email && email === SUPER_ADMIN_EMAIL);
    // Deactivated accounts immediately lose WhatsApp Ops access (except super admin safeguard).
    if (!isSuperAdmin && user.activo === false) {
        return null;
    }
    const role = normalizeStaffRole(user.rol ?? user.role, email);
    if (!role)
        return null;
    return {
        uid: user.uid,
        name: (user.nombre || user.displayName || email || "Colaborador").trim(),
        email,
        phoneE164,
        role,
        isManager: isManagerRole(role),
    };
}
function createFirestoreDirectoryStore(db) {
    return {
        async getPhoneIndex(phoneE164) {
            const snap = await db.collection(exports.WHATSAPP_PHONE_INDEX_COLLECTION).doc(phoneE164).get();
            return snap.exists ? snap.data() : null;
        },
        async setPhoneIndex(phoneE164, entry) {
            await db.collection(exports.WHATSAPP_PHONE_INDEX_COLLECTION).doc(phoneE164).set({
                ...entry,
                updatedAt: admin.firestore.FieldValue.serverTimestamp(),
            }, { merge: true });
        },
        async getUserById(uid) {
            const snap = await db.collection("users").doc(uid).get();
            if (!snap.exists)
                return null;
            return { uid: snap.id, ...snap.data() };
        },
        async listUsers() {
            const snap = await db.collection("users").get();
            return snap.docs.map((d) => ({
                uid: d.id,
                ...d.data(),
            }));
        },
        async listPersonnel() {
            const snap = await db.collection("personnel").get();
            return snap.docs.map((d) => ({
                id: d.id,
                ...d.data(),
            }));
        },
    };
}
/**
 * Resolves an inbound WhatsApp phone number to an active, authorized internal HECHOAPP collaborator.
 *
 * Strategy:
 * 1. O(1) lookup in `whatsapp_phone_index/{e164}` -> always re-verifies `users/{uid}` for live `activo`/role state.
 * 2. Fallback scan over `users.telefono` (auto-populates `whatsapp_phone_index` on match).
 * 3. Secondary fallback over `personnel.phone` / `secondaryPhone` linked via `personnel.userId`.
 */
async function resolveCollaboratorByPhone(store, rawPhone) {
    const phoneE164 = (0, security_1.normalizePhoneE164)(rawPhone);
    if (!phoneE164) {
        return { authorized: false, collaborator: null, reason: "INVALID_PHONE" };
    }
    // 1. Fast path via whatsapp_phone_index/{e164}
    const indexed = await store.getPhoneIndex(phoneE164);
    if (indexed?.uid) {
        const liveUser = await store.getUserById(indexed.uid);
        if (liveUser) {
            const email = liveUser.email ? liveUser.email.toLowerCase() : null;
            if (liveUser.activo === false && email !== SUPER_ADMIN_EMAIL) {
                return { authorized: false, collaborator: null, reason: "INACTIVE_USER" };
            }
            const collab = buildAuthorizedCollaborator(liveUser, phoneE164);
            if (!collab) {
                return { authorized: false, collaborator: null, reason: "UNAUTHORIZED_ROLE" };
            }
            return { authorized: true, collaborator: collab, source: "PHONE_INDEX" };
        }
    }
    // 2. Fallback: match against `users.telefono`
    const allUsers = await store.listUsers();
    const matchedUser = allUsers.find((u) => (0, security_1.normalizePhoneE164)(u.telefono) === phoneE164);
    if (matchedUser) {
        const email = matchedUser.email ? matchedUser.email.toLowerCase() : null;
        if (matchedUser.activo === false && email !== SUPER_ADMIN_EMAIL) {
            return { authorized: false, collaborator: null, reason: "INACTIVE_USER" };
        }
        const collab = buildAuthorizedCollaborator(matchedUser, phoneE164);
        if (!collab) {
            return { authorized: false, collaborator: null, reason: "UNAUTHORIZED_ROLE" };
        }
        // Warm index for O(1) lookups on future messages
        await store.setPhoneIndex(phoneE164, {
            uid: collab.uid,
            phoneE164,
            nombre: collab.name,
            email: collab.email,
            rol: collab.role,
            activo: true,
        });
        return { authorized: true, collaborator: collab, source: "USERS_FALLBACK" };
    }
    // 3. Fallback: match against `personnel.phone` / `secondaryPhone` linked to `users/{userId}`
    const personnelList = await store.listPersonnel();
    const matchedPersonnel = personnelList.find((p) => p.userId &&
        ((0, security_1.normalizePhoneE164)(p.phone) === phoneE164 ||
            (0, security_1.normalizePhoneE164)(p.secondaryPhone) === phoneE164));
    if (matchedPersonnel?.userId) {
        const linkedUser = await store.getUserById(matchedPersonnel.userId);
        if (linkedUser) {
            const email = linkedUser.email ? linkedUser.email.toLowerCase() : null;
            if (linkedUser.activo === false && email !== SUPER_ADMIN_EMAIL) {
                return { authorized: false, collaborator: null, reason: "INACTIVE_USER" };
            }
            const collab = buildAuthorizedCollaborator(linkedUser, phoneE164);
            if (!collab) {
                return { authorized: false, collaborator: null, reason: "UNAUTHORIZED_ROLE" };
            }
            await store.setPhoneIndex(phoneE164, {
                uid: collab.uid,
                phoneE164,
                nombre: collab.name,
                email: collab.email,
                rol: collab.role,
                activo: true,
            });
            return { authorized: true, collaborator: collab, source: "PERSONNEL_FALLBACK" };
        }
    }
    return { authorized: false, collaborator: null, reason: "NOT_FOUND" };
}
//# sourceMappingURL=directory.js.map