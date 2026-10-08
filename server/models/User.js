import mongoose from "mongoose";
import bcrypt from "bcryptjs";
import { applySyncMiddleware } from "../middleware/sync/syncMiddleware.js";
import { auditPlugin } from "../utils/audit.js";

const userSchema = new mongoose.Schema(
    {
        name: {
            type: String,
            required: [true, "الاسم مطلوب"],
            trim: true,
            maxlength: [50, "الاسم لا يجب أن يتجاوز 50 حرف"],
        },
        email: {
            type: String,
            required: [true, "البريد الإلكتروني مطلوب"],
            unique: true,
            lowercase: true,
            match: [
                /^\w+([.-]?\w+)*@\w+([.-]?\w+)*(\.\w{2,3})+$/,
                "البريد الإلكتروني غير صحيح",
            ],
        },
        username: {
            type: String,
            unique: true,
            sparse: true,
            trim: true,
            minlength: [3, "اسم المستخدم يجب أن يكون 3 أحرف على الأقل"],
            maxlength: [20, "اسم المستخدم لا يجب أن يتجاوز 20 حرف"],
            match: [/^[a-zA-Z0-9_]+$/, "اسم المستخدم يجب أن يحتوي على حروف وأرقام وشرطة سفلية فقط"],
        },
        password: {
            type: String,
            required: function() {
                return this.isNew; // فقط مطلوب عند إنشاء مستخدم جديد
            },
            minlength: [6, "كلمة المرور يجب أن تكون 6 أحرف على الأقل"],
            select: false,
        },
        role: {
            type: String,
            enum: ["admin", "staff", "cashier", "kitchen", "owner"],
            default: "staff",
        },
        permissions: [
            {
                type: String,
                enum: [
                    "dashboard",
                    "playstation",
                    "computer",
                    "cafe",
                    "menu",
                    "billing",
                    "tables",
                    "kitchenDisplay",
                    "view_all_bills",
                    "reports",
                    "consumption",
                    "soldItems",
                    "inventory",
                    "costs",
                    "users",
                    "settings",
                    "staff",
                    "orders",
                    "all",
                    "canAddOrder",
                    "canEditOrder",
                    "canDeleteOrder",
                    "canPartialPayment",
                    "canEditSessionTime",
                    "canPayFullBill",
                    "canDeleteBill",
                    "canEditPartialPayment",
                    "canEditItemPrice",
                    // Inventory permissions (detailed)
                    "canViewInventory",
                    "canAddInventoryItem",
                    "canEditInventoryItem",
                    "canDeleteInventoryItem",
                    "canAddStock",
                    "canRemoveStock",
                    "canAdjustStock",
                    "canViewStockMovements",
                    "canEditStockMovement",
                    "canDeleteStockMovement",
                    // Warehouse permissions
                    "warehouse",
                    "canTransferToInventory",
                    "canReturnToWarehouse",
                    "canAddWarehouseItem",
                    "canEditWarehouseItem",
                    "canDeleteWarehouseItem",
                    "canViewWarehouseMovements",
                    "canAdjustWarehouseStock",
                    "canEditWarehouseMovement",
                    "canDeleteWarehouseMovement",
                    // Page permissions
                    "takeaway",
                    "delivery",
                    "payroll",
                    "notifications",
                    "subscription",
                    "shifts",
                    "auditLog",
                    "syncStatus",
                    "viewCustomerContacts",
                    // Menu actions
                    "canAddMenuItem",
                    "canEditMenuItem",
                    "canDeleteMenuItem",
                    // Gaming devices actions
                    "canAddDevice",
                    "canEditDevice",
                    "canDeleteDevice",
                    // Costs actions
                    "canAddCost",
                    "canEditCost",
                    "canDeleteCost",
                    // Shifts actions
                    "canManageShifts",
                    // Payroll actions
                    "canAddEmployee",
                    "canEditEmployee",
                    "canDeleteEmployee",
                    "canApproveAdvance",
                    // Kitchen display actions
                    "canUpdateOrderStatus",
                    // Customer QR order review (accept/reject/edit pending requests)
                    "canReviewCustomerOrders",
                    // Notifications actions
                    "canDeleteNotification",
                    // Reports actions
                    "canExportReports",
                    // Bills page + creation + date filters
                    "bills",
                    // Customers page
                    "customers",
                    "canAddCustomer",
                    "canEditCustomer",
                    "canDeleteCustomer",
                    "canCreateTakeaway",
                    "canCreateDelivery",
                    "canEditTakeaway",
                    "canEditDelivery",
                    "canEditBill",
                    "canPayFullTakeaway",
                    "canPayPartialTakeaway",
                    "canPayFullDelivery",
                    "canPayPartialDelivery",
                    "canEditDateFilters",
                    // Active sessions actions
                    "canStartSession",
                    "canEndSession",
                    "canEditActiveSessionTime",
                    "canEditControllers",
                    "canEditControllersTime",
                    "canLinkSessionTable",
                ],
            },
        ],
        status: {
            type: String,
            enum: ["active", "inactive", "suspended", "pending"],
            default: "active",
        },
        // أقصى مدى زمني (بالأيام) يسمح للمستخدم باختياره في فلاتر التقارير — null/falsy = بلا حد
        maxDateRangeDays: {
            type: Number,
            default: null,
            min: 0,
        },
        lastLogin: {
            type: Date,
            default: null,
        },
        refreshToken: {
            type: String,
            select: false,
        },
        avatar: {
            type: String,
            default: null,
        },
        phone: {
            type: String,
            unique: true,
            sparse: true,
            trim: true,
            match: [/^(\+20|0)?1[0-9]{9}$/, "رقم الهاتف المصري غير صحيح (مثال: 01012345678)"],
        },
        address: {
            type: String,
            default: null,
        },
        organization: {
            type: mongoose.Schema.Types.ObjectId,
            ref: "Organization",
        },
        verificationToken: {
            type: String,
            default: null,
        },
        resetPasswordToken: {
            type: String,
            default: null,
        },
        resetPasswordExpire: {
            type: Date,
            default: null,
        },
        // إضافة حقول جديدة لتحسين إدارة المستخدمين
        department: {
            type: String,
            default: null,
        },
        position: {
            type: String,
            default: null,
        },
        hireDate: {
            type: Date,
            default: null,
        },
        salary: {
            type: Number,
            default: null,
        },
        notes: {
            type: String,
            default: null,
        },
        isActive: {
            type: Boolean,
            default: true,
        },
        profileImage: {
            type: String,
            default: null,
        },
        // Per-user printer settings (override organization defaults when enabled).
        // Same shape as Organization.printSettings. Empty = fall back to organization.
        useCustomPrintSettings: {
            type: Boolean,
            default: false,
        },
        printSettings: {
            type: mongoose.Schema.Types.Mixed,
            default: {},
        },
        // User-specific preferences (not organization-wide)
        preferences: {
            theme: {
                type: String,
                enum: ["light", "dark", "auto"],
                default: "light",
            },
            language: {
                type: String,
                // Accept any valid ISO 639-1/639-2 language code (2-3 lowercase letters)
                validate: {
                    validator: function(v) {
                        return /^[a-z]{2,3}$/.test(v);
                    },
                    message: props => `${props.value} is not a valid language code!`
                },
                default: "ar",
            },
            // إعدادات الإشعارات لكل مستخدم (تتبعه على أي جهاز؛ الغائب = مفعّل).
            // smartAlerts: استقبال التنبيهات الذكية (طاولة خاملة) — إيقافها شخصي.
            // callDeliveryTarget: أين يُنشأ دليفري المكالمة — phone (الهاتف) أو desktop (تاب جديد على الرئيسي).
            callDeliveryTarget: {
                type: String,
                enum: ["phone", "desktop"],
                default: "phone",
            },
            notifications: {
                smartAlerts: { type: Boolean, default: true },
                toastKinds: {
                    order: { type: Boolean, default: true },
                    bill: { type: Boolean, default: true },
                    session: { type: Boolean, default: true },
                    table: { type: Boolean, default: true },
                    inventory: { type: Boolean, default: true },
                    system: { type: Boolean, default: true },
                },
                sound: { type: Boolean, default: true },
                kitchenAlarm: { type: Boolean, default: false },
            },
        },
    },
    {
        timestamps: true,
    }
);

// Hash password before saving
userSchema.pre("save", async function (next) {
    // Skip password hashing if password is not modified or not present
    if (!this.isModified("password") || !this.password) return next();

    const salt = await bcrypt.genSalt(12);
    this.password = await bcrypt.hash(this.password, salt);
    next();
});

// Pre-validate middleware to handle password requirement
userSchema.pre("validate", function(next) {
    // If this is an update operation and password is not being modified, skip password validation
    if (!this.isNew && !this.isModified("password")) {
        this.schema.path('password').required(false);
    }
    next();
});

// Compare password method
userSchema.methods.comparePassword = async function (candidatePassword) {
    // حساب بلا كلمة سر (دعوة غير مكتملة/مستورد) → رفض نظيف بدل انفجار bcrypt
    if (!candidatePassword || !this.password) return false;
    return await bcrypt.compare(candidatePassword, this.password);
};

// Update last login
userSchema.methods.updateLastLogin = function () {
    this.lastLogin = new Date();
    return this.save({ validateBeforeSave: false });
};

// Check if user has permission
userSchema.methods.hasPermission = function (permission) {
    return (
        this.permissions.includes("all") ||
        this.permissions.includes(permission)
    );
};

// Check if user has any of the given permissions
userSchema.methods.hasAnyPermission = function (permissions) {
    if (this.permissions.includes("all")) return true;
    return permissions.some((permission) =>
        this.permissions.includes(permission)
    );
};

// Check if user has all of the given permissions
userSchema.methods.hasAllPermissions = function (permissions) {
    if (this.permissions.includes("all")) return true;
    return permissions.every((permission) =>
        this.permissions.includes(permission)
    );
};

// Get user's accessible pages based on permissions
userSchema.methods.getAccessiblePages = function () {
    const pagePermissions = {
        dashboard: ["dashboard"],
        playstation: ["playstation"],
        computer: ["computer"],
        cafe: ["cafe"],
        tables: ["tables", "cafe", "billing"],
        takeaway: ["takeaway", "tables", "cafe", "billing"],
        delivery: ["delivery", "tables", "cafe", "billing"],
        menu: ["menu"],
        billing: ["billing"],
        reports: ["reports"],
        consumption: ["consumption", "reports"],
        soldItems: ["soldItems"],
        inventory: ["inventory"],
        warehouse: ["warehouse"],
        kitchenDisplay: ["kitchenDisplay"],
        costs: ["costs"],
        payroll: ["payroll", "users"],
        users: ["users"],
        settings: ["settings"],
        shifts: ["shifts"],
        auditLog: ["auditLog"],
        syncStatus: ["syncStatus"],
        subscription: ["subscription"],
        notifications: [
            "notifications",
            "dashboard",
            "playstation",
            "computer",
            "cafe",
            "menu",
            "billing",
            "reports",
            "consumption",
            "inventory",
            "warehouse",
            "costs",
            "users",
            "settings",
        ],
    };

    const accessiblePages = [];

    for (const [page, requiredPermissions] of Object.entries(pagePermissions)) {
        if (this.hasAnyPermission(requiredPermissions)) {
            accessiblePages.push(page);
        }
    }

    return accessiblePages;
};

// Get user's role display name
userSchema.methods.getRoleDisplayName = function () {
    const roleNames = {
        admin: "مدير",
        staff: "موظف",
        cashier: "كاشير",
        kitchen: "مطبخ",
        owner: "مالك",
    };
    return roleNames[this.role] || this.role;
};

// Check if user can access a specific page
userSchema.methods.canAccessPage = function (page) {
    const pagePermissions = {
        dashboard: ["dashboard"],
        playstation: ["playstation"],
        computer: ["computer"],
        cafe: ["cafe"],
        tables: ["tables", "cafe", "billing"],
        takeaway: ["takeaway", "tables", "cafe", "billing"],
        delivery: ["delivery", "tables", "cafe", "billing"],
        menu: ["menu"],
        billing: ["billing"],
        reports: ["reports"],
        consumption: ["consumption", "reports"],
        soldItems: ["soldItems"],
        inventory: ["inventory"],
        warehouse: ["warehouse"],
        kitchenDisplay: ["kitchenDisplay"],
        costs: ["costs"],
        payroll: ["payroll", "users"],
        users: ["users"],
        settings: ["settings"],
        shifts: ["shifts"],
        auditLog: ["auditLog"],
        syncStatus: ["syncStatus"],
        subscription: ["subscription"],
        notifications: [
            "notifications",
            "dashboard",
            "playstation",
            "computer",
            "cafe",
            "menu",
            "billing",
            "reports",
            "consumption",
            "inventory",
            "warehouse",
            "costs",
            "users",
            "settings",
        ],
    };

    const requiredPermissions = pagePermissions[page];
    if (!requiredPermissions) return false;

    return this.hasAnyPermission(requiredPermissions);
};

// تنظيف الصلاحيات: إسقاط أي قيم غير معروفة بدل فشل الحفظ كله.
// (يحمي من قيم قديمة/مدخلة يدوياً في الداتا — المصدر الوحيد هو enum أدناه)
userSchema.statics.sanitizePermissions = function (permissions) {
    let allowed = [];
    try {
        allowed = userSchema.path("permissions").caster.enumValues || [];
    } catch {}
    const set = new Set(allowed);
    const list = Array.isArray(permissions) ? permissions : [];
    return list.filter((p) => typeof p === "string" && set.has(p));
};

// Soft delete fields - isDeleted, deletedAt, deletedBy
userSchema.add({
    isDeleted: { type: Boolean, default: false, index: true },
    deletedAt: { type: Date, default: null },
    deletedBy: { type: mongoose.Schema.Types.ObjectId, ref: "User", default: null },
});
// Apply sync middleware
applySyncMiddleware(userSchema, 'User');
auditPlugin(userSchema, 'users');

export default mongoose.model("User", userSchema);
