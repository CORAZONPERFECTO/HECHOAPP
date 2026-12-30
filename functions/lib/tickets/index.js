"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.createTicket = exports.createTicketFromChannel = void 0;
const https_1 = require("firebase-functions/v2/https");
const admin = require("firebase-admin");
const auth_1 = require("../utils/auth");
const db = admin.firestore();
/**
 * Creates a ticket from an external channel (e.g., WhatsApp, Mobile App).
 * This function is designed to be called via HTTPS or directly from other internal functions.
 */
exports.createTicketFromChannel = (0, https_1.onCall)(async (request) => {
    const caller = await (0, auth_1.requireCallerRole)(request.auth, auth_1.MANAGER_ROLES);
    const data = request.data;
    // 1. Validate Input
    if (!data.channel || !data.nombreCliente || !data.mensajeInicial) {
        throw new https_1.HttpsError("invalid-argument", "Missing required fields: channel, nombreCliente, mensajeInicial");
    }
    try {
        // 2. Find or Create Client (Simplified logic: match by phone)
        // In a real scenario, we might want more complex matching or creation logic.
        let clientId = "UNKNOWN_CLIENT";
        const clientsRef = db.collection("clients");
        const clientQuery = await clientsRef.where("telefonoContacto", "==", data.numeroContacto).limit(1).get();
        if (!clientQuery.empty) {
            clientId = clientQuery.docs[0].id;
        }
        else {
            // Create a temporary/new client
            const newClientRef = await clientsRef.add({
                nombreComercial: data.nombreCliente,
                tipoCliente: "RESIDENCIAL", // Default
                personaContacto: data.nombreCliente,
                telefonoContacto: data.numeroContacto,
                emailContacto: "",
                createdAt: admin.firestore.FieldValue.serverTimestamp(),
                updatedAt: admin.firestore.FieldValue.serverTimestamp(),
            });
            clientId = newClientRef.id;
        }
        // 3. Generate Ticket Code (Simple Counter or Random for now)
        // Ideally, use a distributed counter or transaction.
        const ticketCount = (await db.collection("tickets").count().get()).data().count;
        const currentYear = new Date().getFullYear();
        const code = `TCK-${currentYear}-${String(ticketCount + 1).padStart(4, "0")}`;
        // 4. Create Ticket
        const newTicket = {
            codigo: code,
            titulo: `Nuevo ticket de ${data.nombreCliente}`,
            descripcion: data.mensajeInicial,
            prioridad: "MEDIA",
            estado: "ABIERTO",
            tipoServicio: "MANTENIMIENTO", // Default
            origen: data.channel,
            clientId,
            locationId: "PENDING", // Needs triage
            creadoPorId: caller.uid,
            canalContactoDetalle: data.numeroContacto,
            externalConversationId: data.externalId,
            createdAt: admin.firestore.FieldValue.serverTimestamp(),
            updatedAt: admin.firestore.FieldValue.serverTimestamp(),
        };
        const ticketRef = await db.collection("tickets").add(newTicket);
        // 5. Create Initial Event
        await db.collection("ticketEvents").add({
            ticketId: ticketRef.id,
            usuarioId: caller.uid,
            tipoEvento: "CREACION",
            descripcion: `Ticket creado desde ${data.channel}`,
            fechaEvento: admin.firestore.FieldValue.serverTimestamp(),
        });
        return { success: true, ticketId: ticketRef.id, code };
    }
    catch (error) {
        console.error("Error creating ticket:", error);
        throw new https_1.HttpsError("internal", "Failed to create ticket");
    }
});
exports.createTicket = (0, https_1.onCall)(async (request) => {
    const caller = await (0, auth_1.requireCallerRole)(request.auth, auth_1.MANAGER_ROLES);
    const data = request.data;
    const auth = { uid: caller.uid };
    try {
        const ticketCount = (await db.collection("tickets").count().get()).data().count;
        const currentYear = new Date().getFullYear();
        const code = `TCK-${currentYear}-${String(ticketCount + 1).padStart(4, "0")}`;
        const newTicket = {
            codigo: code,
            titulo: data.titulo,
            descripcion: data.descripcion,
            prioridad: data.prioridad,
            estado: "ABIERTO",
            tipoServicio: data.tipoServicio,
            origen: "LLAMADA", // Default for internal creation
            clientId: data.clientId,
            locationId: data.locationId,
            equipmentId: data.equipmentId,
            tecnicoAsignadoId: data.tecnicoAsignadoId,
            creadoPorId: auth.uid,
            createdAt: admin.firestore.FieldValue.serverTimestamp(),
            updatedAt: admin.firestore.FieldValue.serverTimestamp(),
        };
        const ticketRef = await db.collection("tickets").add(newTicket);
        await db.collection("ticketEvents").add({
            ticketId: ticketRef.id,
            usuarioId: auth.uid,
            tipoEvento: "CREACION",
            descripcion: "Ticket creado manualmente por usuario",
            fechaEvento: admin.firestore.FieldValue.serverTimestamp(),
        });
        return { success: true, ticketId: ticketRef.id, code };
    }
    catch (error) {
        console.error("Error creating ticket:", error);
        throw new https_1.HttpsError("internal", "Failed to create ticket");
    }
});
//# sourceMappingURL=index.js.map