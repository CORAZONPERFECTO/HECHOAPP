import * as admin from "firebase-admin";
import { normalizePhoneE164 } from "./security";
import {
    AuthorizedCollaborator,
    AuthorizedStaffRole,
    PhoneIndexDocument,
} from "./types";

export const WHATSAPP_PHONE_INDEX_COLLECTION = "whatsapp_phone_index";

const MANAGER_ROLES = new Set<AuthorizedStaffRole>([
    "ADMIN",
    "GERENTE",
    "GERENTE_TICKETS",
    "SUPERVISOR",
]);

const ALLOWED_STAFF_ROLES = new Set<AuthorizedStaffRole>([
    "ADMIN",
    "GERENTE",
    "GERENTE_TICKETS",
    "SUPERVISOR",
    "TECNICO",
    "CONTRATISTA",
]);

const SUPER_ADMIN_EMAIL = (process.env.SUPER_ADMIN_EMAIL || "lcaa27@gmail.com").toLowerCase();

export interface RawUserRecord {
    uid: string;
    nombre?: string;
    displayName?: string;
    email?: string | null;
    telefono?: string | null;
    rol?: string | null;
    role?: string | null;
    activo?: boolean;
}

export interface RawPersonnelRecord {
    id: string;
    userId?: string | null;
    phone?: string | null;
    secondaryPhone?: string | null;
    active?: boolean;
}

/**
 * Storage abstraction so phone resolution and RBAC rules can be unit-tested cleanly without an emulator.
 */
export interface DirectoryStore {
    getPhoneIndex(phoneE164: string): Promise<PhoneIndexDocument | null>;
    setPhoneIndex(phoneE164: string, entry: PhoneIndexDocument): Promise<void>;
    getUserById(uid: string): Promise<RawUserRecord | null>;
    listUsers(): Promise<RawUserRecord[]>;
    listPersonnel(): Promise<RawPersonnelRecord[]>;
}

export function normalizeStaffRole(rawRole: unknown, email?: string | null): AuthorizedStaffRole | null {
    if (email && email.toLowerCase() === SUPER_ADMIN_EMAIL) {
        return "ADMIN";
    }
    if (typeof rawRole !== "string") return null;
    const upper = rawRole
        .trim()
        .toUpperCase()
        .normalize("NFD")
        .replace(/[\u0300-\u036f]/g, "");

    if (upper === "TECNICO") return "TECNICO";
    if (ALLOWED_STAFF_ROLES.has(upper as AuthorizedStaffRole)) {
        return upper as AuthorizedStaffRole;
    }
    return null;
}

export function isManagerRole(role: AuthorizedStaffRole): boolean {
    return MANAGER_ROLES.has(role);
}

function buildAuthorizedCollaborator(
    user: RawUserRecord,
    phoneE164: string
): AuthorizedCollaborator | null {
    const email = user.email ? user.email.toLowerCase() : null;
    const isSuperAdmin = Boolean(email && email === SUPER_ADMIN_EMAIL);

    // Deactivated accounts immediately lose WhatsApp Ops access (except super admin safeguard).
    if (!isSuperAdmin && user.activo === false) {
        return null;
    }

    const role = normalizeStaffRole(user.rol ?? user.role, email);
    if (!role) return null;

    return {
        uid: user.uid,
        name: (user.nombre || user.displayName || email || "Colaborador").trim(),
        email,
        phoneE164,
        role,
        isManager: isManagerRole(role),
    };
}

export function createFirestoreDirectoryStore(db: FirebaseFirestore.Firestore): DirectoryStore {
    return {
        async getPhoneIndex(phoneE164) {
            const snap = await db.collection(WHATSAPP_PHONE_INDEX_COLLECTION).doc(phoneE164).get();
            return snap.exists ? (snap.data() as PhoneIndexDocument) : null;
        },
        async setPhoneIndex(phoneE164, entry) {
            await db.collection(WHATSAPP_PHONE_INDEX_COLLECTION).doc(phoneE164).set(
                {
                    ...entry,
                    updatedAt: admin.firestore.FieldValue.serverTimestamp(),
                },
                { merge: true }
            );
        },
        async getUserById(uid) {
            const snap = await db.collection("users").doc(uid).get();
            if (!snap.exists) return null;
            return { uid: snap.id, ...(snap.data() as Omit<RawUserRecord, "uid">) };
        },
        async listUsers() {
            const snap = await db.collection("users").get();
            return snap.docs.map((d) => ({
                uid: d.id,
                ...(d.data() as Omit<RawUserRecord, "uid">),
            }));
        },
        async listPersonnel() {
            const snap = await db.collection("personnel").get();
            return snap.docs.map((d) => ({
                id: d.id,
                ...(d.data() as Omit<RawPersonnelRecord, "id">),
            }));
        },
    };
}

export interface CollaboratorResolutionResult {
    authorized: boolean;
    collaborator: AuthorizedCollaborator | null;
    reason?: "INVALID_PHONE" | "NOT_FOUND" | "INACTIVE_USER" | "UNAUTHORIZED_ROLE";
    source?: "PHONE_INDEX" | "USERS_FALLBACK" | "PERSONNEL_FALLBACK";
}

/**
 * Resolves an inbound WhatsApp phone number to an active, authorized internal HECHOAPP collaborator.
 *
 * Strategy:
 * 1. O(1) lookup in `whatsapp_phone_index/{e164}` -> always re-verifies `users/{uid}` for live `activo`/role state.
 * 2. Fallback scan over `users.telefono` (auto-populates `whatsapp_phone_index` on match).
 * 3. Secondary fallback over `personnel.phone` / `secondaryPhone` linked via `personnel.userId`.
 */
export async function resolveCollaboratorByPhone(
    store: DirectoryStore,
    rawPhone: string
): Promise<CollaboratorResolutionResult> {
    const phoneE164 = normalizePhoneE164(rawPhone);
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
    const matchedUser = allUsers.find((u) => normalizePhoneE164(u.telefono) === phoneE164);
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
    const matchedPersonnel = personnelList.find(
        (p) =>
            p.userId &&
            (normalizePhoneE164(p.phone) === phoneE164 ||
                normalizePhoneE164(p.secondaryPhone) === phoneE164)
    );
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
