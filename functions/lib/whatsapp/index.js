"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.onUserPhoneSync = exports.onWhatsappInboxCreated = exports.whatsappOpsWebhook = void 0;
var webhook_1 = require("./webhook");
Object.defineProperty(exports, "whatsappOpsWebhook", { enumerable: true, get: function () { return webhook_1.whatsappOpsWebhook; } });
var processor_1 = require("./processor");
Object.defineProperty(exports, "onWhatsappInboxCreated", { enumerable: true, get: function () { return processor_1.onWhatsappInboxCreated; } });
var phone_sync_1 = require("./phone-sync");
Object.defineProperty(exports, "onUserPhoneSync", { enumerable: true, get: function () { return phone_sync_1.onUserPhoneSync; } });
//# sourceMappingURL=index.js.map