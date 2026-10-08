import { emitActivity } from "../utils/activity.js";
import Notification from "../models/Notification.js";
import NotificationService from "../services/notificationService.js";
import { getRequestActor } from "../middleware/auditStamping.js";

// منشئ الصف من المستند نفسه (updatedBy أولاً) ثم سياق الطلب — null تعني لا صف.
function rowCreator(doc) {
    try {
        if (doc && typeof doc === "object" && (doc.updatedBy || doc.createdBy)) return doc.updatedBy || doc.createdBy;
        return getRequestActor()?.userId || null;
    } catch {
        return null;
    }
}

// Debounce utility function
const debounce = (func, delay) => {
    let timeoutId;
    return (...args) => {
        clearTimeout(timeoutId);
        timeoutId = setTimeout(() => func(...args), delay);
    };
};

// Create debounced emitters with 100ms delay
const createDebouncedEmitters = (io) => {
    const debouncedEmitters = new Map();
    
    const getDebouncedEmitter = (eventName) => {
        if (!debouncedEmitters.has(eventName)) {
            debouncedEmitters.set(
                eventName,
                debounce((data) => {
                    io.emit(eventName, data);
                }, 100)
            );
        }
        return debouncedEmitters.get(eventName);
    };
    
    return getDebouncedEmitter;
};

export const setupSocketIO = (io) => {
    // Initialize debounced emitters
    const getDebouncedEmitter = createDebouncedEmitters(io);
    
    io.on("connection", (socket) => {
        const userRole = socket.data.role;
        const userOrg = socket.data.organization;
        
        // Auto-join organization room (support both dash and colon for compatibility)
        if (userOrg) {
            socket.join(`org-${userOrg}`);
            socket.join(`org:${userOrg}`);
            console.log(`[socket] client ${socket.id} joined org-${userOrg} (role=${userRole || "?"})`);
        } else {
            console.warn(`[socket] client ${socket.id} joined NO org room (no organization on socket)`);
        }
        
        // Join user to their role room — only if role matches actual JWT role
        socket.on("join-role", (role) => {
            if (role === userRole || (role === "admin" && userRole === "admin")) {
                socket.join(role);
            }
        });

        // Join specific rooms
        socket.on("join-room", (room) => {
            socket.join(room);
        });

        // Session events — scoped to organization
        socket.on("session-started", (data) => {
            socket.to(`org-${userOrg}`).emit("session-update", {
                type: "started",
                session: data,
            });
        });

        socket.on("session-ended", (data) => {
            socket.to(`org-${userOrg}`).emit("session-update", {
                type: "ended",
                session: data,
            });
        });

        socket.on("session-paused", (data) => {
            socket.to(`org-${userOrg}`).emit("session-update", {
                type: "paused",
                session: data,
            });
        });

        socket.on("controllers-changed", (data) => {
            socket.to(`org-${userOrg}`).emit("session-update", {
                type: "controllers-changed",
                session: data,
            });
        });

        // هاتف → رئيسي: مكالمة واردة يطلب صاحبها فتح دليفري على الديسكتوب.
        // يُبث لغرفة المنشأة (بلا المرسل)؛ عميل الديسكتوب يفتح تابًا جديدًا بالبيانات.
        // مع إيصال استلام (ack) للهاتف ليميز "استلم الرئيسي" عن "أُرسل فقط".
        socket.on("delivery:call-create", (data, ack) => {
            try {
                if (!userOrg) return;
                const d = (data && typeof data === "object") ? data : {};
                const number = String(d.number || "").replace(/\D/g, "").slice(0, 20);
                if (!number) return;
                console.log(`[delivery] call-create ${number} from ${socket.id} → org-${userOrg}`);
                socket.to(`org-${userOrg}`).emit("delivery:incoming-call", {
                    number,
                    name: String(d.name || "").slice(0, 80),
                    address: String(d.address || "").slice(0, 200),
                    fromUser: socket.data.userId || null,
                    at: Date.now(),
                });
                try {
                    if (typeof ack === "function") ack({ ok: true, relayed: true, at: Date.now() });
                } catch {}
            } catch {}
        });

        // هاتف → رئيسي: رنين لحظي (قبل الضغط على إنشاء) — بطاقة جانبية + صوت على الديسكتوب.
        socket.on("delivery:ringing", (data) => {
            try {
                if (!userOrg) return;
                const d = (data && typeof data === "object") ? data : {};
                const number = String(d.number || "").replace(/\D/g, "").slice(0, 20);
                if (!number) return;
                console.log(`[delivery] ringing ${number} from ${socket.id} → org-${userOrg}`);
                socket.to(`org-${userOrg}`).emit("delivery:phone-ringing", {
                    number,
                    callId: String(d.callId || `${number}-${Date.now()}`).slice(0, 60),
                    fromUser: socket.data.userId || null,
                    at: Date.now(),
                });
            } catch {}
        });

        // رئيسي → هاتف: أمر الرد التلقائي (زر الإنشاء في بطاقة الرئيسي الجانبية).
        socket.on("delivery:answer-request", (data) => {
            try {
                if (!userOrg) return;
                const d = (data && typeof data === "object") ? data : {};
                console.log(`[delivery] answer-request from ${socket.id} → org-${userOrg}`);
                socket.to(`org-${userOrg}`).emit("delivery:answer-now", {
                    callId: String(d.callId || "").slice(0, 60),
                    at: Date.now(),
                });
            } catch {}
        });

        // رئيسي → هاتف: إخفاء نافذة/عائمة الهاتف بعد الإنشاء على الرئيسي.
        socket.on("delivery:phone-dismiss", (data) => {
            try {
                if (!userOrg) return;
                const d = (data && typeof data === "object") ? data : {};
                console.log(`[delivery] phone-dismiss from ${socket.id} → org-${userOrg}`);
                socket.to(`org-${userOrg}`).emit("delivery:dismiss-now", {
                    callId: String(d.callId || "").slice(0, 60),
                    at: Date.now(),
                });
            } catch {}
        });

        // Order events — scoped to organization
        socket.on("order-created", (data) => {
            io.to(`org-${userOrg}`).emit("new-order", data);
            socket.to(`org-${userOrg}`).emit("order-update", {
                type: "created",
                order: data,
            });
        });

        socket.on("order-status-changed", (data) => {
            socket.to(`org-${userOrg}`).emit("order-update", {
                type: "status-changed",
                order: data,
            });

            if (data.status === "ready") {
                io.to(`org-${userOrg}`).emit("order-ready", data);
            }
        });

        // Inventory events — scoped to organization
        socket.on("inventory-low-stock", (data) => {
            io.to(`org-${userOrg}`).emit("low-stock-alert", data);
        });

        socket.on("inventory-updated", (data) => {
            socket.to(`org-${userOrg}`).emit("inventory-update", data);
        });

        // Bill events — scoped to organization (both channels: dash + colon)
        socket.on("bill-created", (data) => {
            socket.to(`org-${userOrg}`).emit("bill-update", {
                type: "created",
                bill: data,
            });
            socket.to(`org-${userOrg}`).emit("bill:created", data);
        });

        socket.on("payment-received", (data) => {
            socket.to(`org-${userOrg}`).emit("bill-update", {
                type: "payment-received",
                bill: data,
            });
            socket.to(`org-${userOrg}`).emit("bill:updated", data?.bill || data);
            socket.to(`org-${userOrg}`).emit("payment-received", data);
        });

        // System notifications — scoped to organization
        socket.on("system-notification", (data) => {
            io.to(`org-${userOrg}`).emit("notification", data);
        });

        // Disconnect event
        socket.on("disconnect", () => {
        });
    });

    // Helper: normalize organizationId (may be ObjectId or populated object)
    const normalizeOrg = (orgId) => {
        if (!orgId) return undefined;
        if (typeof orgId === 'object' && orgId._id) return String(orgId._id);
        return String(orgId);
    };
    // Helper functions to emit events from controllers — scoped by organizationId
    // emit to both dash and colon rooms and support both hyphen and colon event names for instant <100ms sync
    const emitToOrgBothRooms = (event, data, org) => {
        const dashRoom = org ? `org-${org}` : null;
        const colonRoom = org ? `org:${org}` : null;
        if (dashRoom) {
            io.to(dashRoom).emit(event, data);
            io.to(colonRoom).emit(event, data);
        } else {
            io.emit(event, data);
        }
    };
    io.notifySessionUpdate = (type, session, organizationId) => {
        const org = normalizeOrg(organizationId);
        const targetDash = org ? `org-${org}` : undefined;
        const targetColon = org ? `org:${org}` : undefined;
        const doEmit = (event, data) => {
            if (org) { io.to(targetDash).emit(event, data); io.to(targetColon).emit(event, data); }
            else io.emit(event, data);
        };
        doEmit("session-update", { type, session });
        // colon-style for instant frontend listeners
        doEmit("session:updated", session);
        if (type === "started") doEmit("session:created", session);
        if (type === "ended") doEmit("session:ended", session);
        // نشاط لحظي للتوست الموحد (الفاعل من سياق الطلب تلقائياً)
        emitActivity(io, org, { kind: "session", action: type, doc: session, number: session && typeof session === "object" ? session.deviceName || null : null });
    };

    io.notifyOrderUpdate = (type, order, organizationId, opts = {}) => {
        const org = normalizeOrg(organizationId);
        const targetDash = org ? `org-${org}` : undefined;
        const targetColon = org ? `org:${org}` : undefined;
        const emit = (event, data) => {
            if (org) { io.to(targetDash).emit(event, data); io.to(targetColon).emit(event, data); }
            else io.emit(event, data);
        };
        emit("order-update", { type, order });

        // colon-style instant events
        if (type === "created") {
            emit("order:created", order);
        } else if (type === "deleted") {
            emit("order:deleted", { _id: order._id || order.id });
        } else {
            emit("order:updated", order);
        }

        if (type === "created") {
            emit("new-order", order);
        } else if (order.status === "ready") {
            emit("order-ready", order);
        }
        // نشاط لحظي للتوست الموحد (الفاعل من سياق الطلب تلقائياً)
        emitActivity(io, org, { kind: "order", action: type, doc: order, number: order && typeof order === "object" ? order.orderNumber || null : null, silent: opts && opts.silent === true });
        // صف إشعار تلقائي للأنواع بلا منشئ صف (updated/deleted/delivered/transferred) — created/ready/cancelled لها صفوفها.
        // silent = تحديث جانبي مدمج: بلا توست وبلا صف. منع التكرار: نفس الصف خلال 90 ثانية يُنشأ مرة واحدة.
        if ((type === "updated" || type === "deleted" || type === "item-delivered" || type === "transferred") && order && typeof order === "object" && !(opts && opts.silent)) {
            (async () => {
                try {
                    // حمولات الحذف المختصرة بلا منظمة (حقل مطلوب) — كمّلها من الغرفة.
                    if (!order.organization && org) {
                        try { order.organization = org; } catch {}
                    }
                    const rowType = type === "item-delivered" ? "delivered" : type;
                    const entityId = String(order._id || order.id || "");
                    if (entityId && org) {
                        const dup = await Notification.exists({
                            organization: org,
                            category: "order",
                            "metadata.rowType": rowType,
                            "metadata.orderId": entityId,
                            createdAt: { $gte: new Date(Date.now() - 90000) },
                        }).catch(() => false);
                        if (dup) return;
                    }
                    await NotificationService.createOrderNotification(rowType, order, rowCreator(order), "ar").catch(() => {});
                } catch {}
            })();
        }
    };

    io.notifyInventoryUpdate = (item, organizationId) => {
        const org = normalizeOrg(organizationId);
        const target = org ? `org-${org}` : undefined;
        const emit = (event, data) => target ? io.to(target).emit(event, data) : io.emit(event, data);
        emit("inventory-update", item);

        if (item.isLowStock) {
            emit("low-stock-alert", item);
        }
    };

    io.notifyBillUpdate = (type, bill, organizationId, opts = {}) => {
        const org = normalizeOrg(organizationId);
        const targetDash = org ? `org-${org}` : undefined;
        const targetColon = org ? `org:${org}` : undefined;
        const doEmit = (event, data) => {
            if (org) { io.to(targetDash).emit(event, data); io.to(targetColon).emit(event, data); }
            else io.emit(event, data);
        };
        doEmit("bill-update", { type, bill });
        // Keep the colon events type-specific.  In particular, a delete must
        // not be delivered as a create/update (which would resurrect a bill
        // in clients that merge event payloads into their local state).
        if (type === "created") {
            doEmit("bill:created", bill);
        } else if (type === "deleted") {
            doEmit("bill:deleted", bill);
        } else {
            doEmit("bill:updated", bill);
        }
        // also emit payment-specific for compatibility
        if (type === "payment-received" || type === "partial-payment" || type === "paid") {
            doEmit("payment-received", { bill, type });
            doEmit("partial-payment-received", { bill, type });
        }
        // النقل يُوزع كتحديث بيانات (لا إحياء) + نشاط وصف خاصين.
        if (type === "transferred") {
            doEmit("bill:updated", bill);
        }
        // نشاط لحظي للتوست الموحد (الفاعل من سياق الطلب تلقائياً)
        emitActivity(io, org, { kind: "bill", action: type, doc: bill, number: bill && typeof bill === "object" ? bill.billNumber || null : null, silent: opts && opts.silent === true });
        // صف إشعار تلقائي للأنواع بلا منشئ صف (updated/deleted/transferred) — created/paid/partial لها صفوفها.
        // silent = تحديث جانبي مدمج: بلا توست وبلا صف. منع التكرار: نفس الصف خلال 90 ثانية يُنشأ مرة واحدة.
        if ((type === "updated" || type === "deleted" || type === "transferred") && bill && typeof bill === "object" && !(opts && opts.silent)) {
            (async () => {
                try {
                    // حمولات الحذف المختصرة بلا منظمة (حقل مطلوب) — كمّلها من الغرفة.
                    if (!bill.organization && org) {
                        try { bill.organization = org; } catch {}
                    }
                    const entityId = String(bill._id || bill.id || "");
                    if (entityId && org) {
                        const dup = await Notification.exists({
                            organization: org,
                            category: "billing",
                            "metadata.rowType": type,
                            "metadata.billId": entityId,
                            createdAt: { $gte: new Date(Date.now() - 90000) },
                        }).catch(() => false);
                        if (dup) return;
                    }
                    await NotificationService.createBillingNotification(type, bill, rowCreator(bill), "ar").catch(() => {});
                } catch {}
            })();
        }
    };

    io.sendNotification = (message, type = "info", targetRole = null, organizationId = null) => {
        const notification = {
            message,
            type,
            timestamp: new Date(),
        };

        if (targetRole && organizationId) {
            io.to(`org-${organizationId}`).emit("notification", notification);
        } else {
            io.emit("notification", notification);
        }
    };

    // Table status update — instant, scoped, emits both hyphen and colon events to dash & colon rooms
    io.notifyTableStatusUpdate = (data, organizationId) => {
        const org = normalizeOrg(organizationId);
        const targetDash = org ? `org-${org}` : undefined;
        const targetColon = org ? `org:${org}` : undefined;
        const doEmit = (event, payload) => {
            if (org) { io.to(targetDash).emit(event, payload); io.to(targetColon).emit(event, payload); }
            else io.emit(event, payload);
        };
        doEmit("table-status-update", data);
        doEmit("table:statusChanged", data);
    };

    // ── Generic real-time sync for remaining schemas (ثانوية — لحظية) ──────
    io.notifyMenuUpdate = (type, item, organizationId) => {
        const org = normalizeOrg(organizationId);
        const target = org ? `org-${org}` : undefined;
        if (target) io.to(target).emit("menu-update", { type, item });
        else io.emit("menu-update", { type, item });
    };
    io.notifyCostUpdate = (type, cost, organizationId) => {
        const org = normalizeOrg(organizationId);
        const target = org ? `org-${org}` : undefined;
        if (target) io.to(target).emit("cost-update", { type, cost });
        else io.emit("cost-update", { type, cost });
    };
    io.notifyDeviceUpdate = (type, device, organizationId) => {
        const org = normalizeOrg(organizationId);
        const target = org ? `org-${org}` : undefined;
        if (target) io.to(target).emit("device-update", { type, device });
        else io.emit("device-update", { type, device });
    };
    io.notifyTableUpdate = (type, table, organizationId) => {
        const org = normalizeOrg(organizationId);
        const targetDash = org ? `org-${org}` : undefined;
        const targetColon = org ? `org:${org}` : undefined;
        const doEmit = (event, payload) => {
            if (org) { io.to(targetDash).emit(event, payload); io.to(targetColon).emit(event, payload); }
            else io.emit(event, payload);
        };
        doEmit("table-update", { type, table });
        // colon-style
        if (type === "created") doEmit("table:created", table);
        else if (type === "updated") doEmit("table:updated", table);
        else if (type === "deleted") doEmit("table:deleted", { _id: (table && (table._id || table.id)) || table });
        // generic table:updated for all mutations
        doEmit("table:updated", table);
        // نشاط لحظي للتوست الموحد (الفاعل من سياق الطلب تلقائياً)
        emitActivity(io, org, { kind: "table", action: type, doc: table, number: table && typeof table === "object" ? table.number ?? null : null });
    };
    io.notifyTableSectionUpdate = (type, section, organizationId) => {
        const org = normalizeOrg(organizationId);
        const target = org ? `org-${org}` : undefined;
        if (target) io.to(target).emit("table-section-update", { type, section });
        else io.emit("table-section-update", { type, section });
    };
    io.notifySettingsUpdate = (settings, organizationId) => {
        const org = normalizeOrg(organizationId);
        const target = org ? `org-${org}` : undefined;
        if (target) io.to(target).emit("settings-update", settings);
        else io.emit("settings-update", settings);
    };
};
