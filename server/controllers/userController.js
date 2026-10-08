import { getOrganizationId, organizationFilter, sameObjectId } from '../utils/organization.js';
import User from "../models/User.js";
import { createTombstone } from "../utils/tombstoneHelper.js";
import Logger from "../middleware/logger.js";
// bcrypt is not needed here as password hashing is handled in the User model

// @desc    Get all users
// @route   GET /api/users
// @access  Private (Admin only)
export const getUsers = async (req, res) => {
    try {
        const {
            page = 1,
            limit = 10,
            search = "",
            role = "",
            status = "",
            sortBy = "createdAt",
            sortOrder = "desc",
        } = req.query;

        // Build query
        const query = { ...organizationFilter(req.user) };

        if (search) {
            query.$or = [
                { name: { $regex: search, $options: "i" } },
                { email: { $regex: search, $options: "i" } },
                { phone: { $regex: search, $options: "i" } },
            ];
        }

        if (role) {
            query.role = role;
        }

        if (status) {
            query.status = status;
        }

        // Execute query
        const users = await User.find(query)
            .select("-password -refreshToken")
            .sort({ [sortBy]: sortOrder === "desc" ? -1 : 1 })
            .limit(limit * 1)
            .skip((page - 1) * limit)
            .populate("organization", "name");

        const total = await User.countDocuments(query);

        res.json({
            success: true,
            count: users.length,
            total,
            totalPages: Math.ceil(total / limit),
            currentPage: page,
            data: users,
        });
    } catch (error) {
        res.status(500).json({
            success: false,
            message: "خطأ في جلب المستخدمين",
            error: error.message,
        });
    }
};

// @desc    Get single user
// @route   GET /api/users/:id
// @access  Private
export const getUser = async (req, res) => {
    try {
        const user = await User.findById(req.params.id)
            .select("-password -refreshToken")
            .populate("organization", "name");

        if (!user) {
            return res.status(404).json({
                success: false,
                message: "المستخدم غير موجود",
            });
        }

        // Check if user belongs to same organization
        if (!sameObjectId(user.organization, req.user)) {
            return res.status(403).json({
                success: false,
                message: "ليس لديك صلاحية لعرض هذا المستخدم",
            });
        }

        res.json({
            success: true,
            data: user,
        });
    } catch (error) {
        res.status(500).json({
            success: false,
            message: "خطأ في جلب المستخدم",
            error: error.message,
        });
    }
};

// @desc    Create new user
// @route   POST /api/users
// @access  Private (Admin only)
export const createUser = async (req, res) => {
    try {
        const { 
            name, 
            email, 
            password, 
            role, 
            permissions, 
            phone, 
            username,
            address,
            department,
            position,
            hireDate,
            salary,
            notes,
            status,
            maxDateRangeDays
        } = req.body;

        // Check if user already exists
        const existingUser = await User.findOne({ email });
        if (existingUser) {
            return res.status(400).json({
                success: false,
                message: "المستخدم موجود بالفعل",
            });
        }
        
        // Validate unique username if provided
        if (username) {
            const usernameExists = await User.findOne({ username: username.trim().toLowerCase() });
            if (usernameExists) {
                return res.status(400).json({ success: false, message: "اسم المستخدم مستخدم بالفعل" });
            }
        }
        
        // Validate unique phone if provided
        if (phone) {
            const phoneExists = await User.findOne({ phone: phone.trim() });
            if (phoneExists) {
                return res.status(400).json({ success: false, message: "رقم الهاتف مستخدم بالفعل" });
            }
        }

        // Create user
        // Only organization owner can create admins or grant full access
        if (role === 'admin' || (Array.isArray(permissions) && permissions.includes('all'))) {
            const Organization = (await import('../models/Organization.js')).default;
            const organization = await Organization.findById(getOrganizationId(req.user));
            const isCurrentUserOwner = organization && organization.owner &&
                (organization.owner.toString() === req.user._id.toString() || req.user.role === 'owner');
            if (!isCurrentUserOwner) {
                return res.status(403).json({
                    success: false,
                    message: "فقط مالك المنشأة يمكنه إنشاء مديرين أو منح صلاحية كاملة",
                });
            }
        }
        // تنظيف القيم المجهولة (قديمة/مدخلة يدوياً) حتى لا يفشل الحفظ كله
        const cleanPermissions = User.sanitizePermissions(permissions || []);
        const droppedCreate = (permissions || []).filter((p) => !cleanPermissions.includes(p));
        if (droppedCreate.length > 0) {
            Logger.warn(`createUser: dropped unknown permissions: ${droppedCreate.join(",")}`);
        }
        const user = await User.create({
            name,
            email,
            password,
            username: username?.trim().toLowerCase(),
            role: role || "staff",
            permissions: cleanPermissions,
            phone,
            address,
            department,
            position,
            hireDate: hireDate ? new Date(hireDate) : null,
            salary,
            notes,
            status: status || "active",
            maxDateRangeDays: maxDateRangeDays !== undefined && maxDateRangeDays !== null && maxDateRangeDays !== ""
                ? Math.max(0, Math.floor(Number(maxDateRangeDays)))
                : null,
            organization: getOrganizationId(req.user),
        });

        // Remove password from response
        user.password = undefined;

        // Audit (fire-and-forget)
        import("../utils/auditHelper.js").then((m) => {
            m.logAudit({
                action: "user.created", collection: "users",
                documentId: user._id, documentNumber: user.username || user.email,
                user: req.user, organization: getOrganizationId(req.user),
                deviceId: req.headers?.["x-instance-id"] || null,
                details: { role: user.role, name: user.name },
            }).catch(() => {});
        }).catch(() => {});

        res.status(201).json({
            success: true,
            message: "تم إنشاء المستخدم بنجاح",
            data: user,
        });
    } catch (error) {
        res.status(500).json({
            success: false,
            message: "خطأ في إنشاء المستخدم",
            error: error.message,
        });
    }
};

// @desc    Update user
// @route   PUT /api/users/:id
// @access  Private (Admin only)
export const updateUser = async (req, res) => {
    try {
        const { 
            name, 
            email, 
            password,
            role, 
            permissions, 
            status, 
            phone, 
            username,
            address,
            department,
            position,
            hireDate,
            salary,
            notes,
            maxDateRangeDays
        } = req.body;

        const user = await User.findById(req.params.id);

        if (!user) {
            return res.status(404).json({
                success: false,
                message: "المستخدم غير موجود",
            });
        }

        // Check if user belongs to same organization
        if (!sameObjectId(user.organization, req.user)) {
            return res.status(403).json({
                success: false,
                message: "ليس لديك صلاحية لتعديل هذا المستخدم",
            });
        }

        // Additional check: Allow admins to update users even without explicit "users" permission
        const canUpdate = req.user.role === 'admin' || 
                         req.user.hasPermission('users') || 
                         req.user.hasPermission('all');

        if (!canUpdate) {
            return res.status(403).json({
                success: false,
                message: "ليس لديك صلاحية لتعديل المستخدمين. يجب أن تكون مديراً أو تملك صلاحية إدارة المستخدمين.",
            });
        }

        // New rule: Only organization owner can edit other admins
        // التحقق من قاعدة البيانات مباشرة
        const isTargetAdmin = user.role === 'admin';
        const isEditingSelf = user._id.toString() === req.user._id.toString();

        // Nobody may change their own role/permissions (no self-service path by design)
        if (isEditingSelf && (role !== undefined || permissions !== undefined)) {
            return res.status(403).json({
                success: false,
                message: "لا يمكنك تعديل دورك أو صلاحياتك بنفسك",
            });
        }
        // Nobody may deactivate themselves via this endpoint (dedicated route guards it)
        if (isEditingSelf && status !== undefined && status !== 'active') {
            return res.status(403).json({
                success: false,
                message: "لا يمكنك تعطيل حسابك الخاص",
            });
        }

        // Only organization owner can grant admin role or full access to others
        if (!isEditingSelf && (role === 'admin' || (Array.isArray(permissions) && permissions.includes('all')))) {
            const Organization = (await import('../models/Organization.js')).default;
            const organization = await Organization.findById(getOrganizationId(req.user));
            const isCurrentUserOwner = organization && organization.owner &&
                (organization.owner.toString() === req.user._id.toString() || req.user.role === 'owner');
            if (!isCurrentUserOwner) {
                return res.status(403).json({
                    success: false,
                    message: "فقط مالك المنشأة يمكنه منح دور المدير أو الصلاحية الكاملة",
                });
            }
        }

        if (isTargetAdmin && !isEditingSelf) {
            // جلب المنشأة من قاعدة البيانات للتحقق من المالك
            const Organization = (await import('../models/Organization.js')).default;
            const organization = await Organization.findById(getOrganizationId(req.user));
            
         
            if (!organization) {
                return res.status(404).json({
                    success: false,
                    message: "المنشأة غير موجودة",
                });
            }

            const isCurrentUserOwner = organization.owner &&
                (req.user._id.toString() === organization.owner.toString() || req.user.role === 'owner');

            if (!isCurrentUserOwner) {
                return res.status(403).json({
                    success: false,
                    message: "لا يمكن للمديرين تعديل بيانات مديرين آخرين. فقط مالك المنشأة يمكنه ذلك.",
                });
            }
        }

        // Check if email is already taken by another user
        if (email && email !== user.email) {
            const existingUser = await User.findOne({ 
                email, 
                _id: { $ne: req.params.id } 
            });
            
            if (existingUser) {
                return res.status(400).json({
                    success: false,
                    message: "البريد الإلكتروني مستخدم بالفعل",
                });
            }
        }
        
        // Validate unique username if provided
        if (username && username !== user.username) {
            const usernameExists = await User.findOne({ 
                username: username.trim().toLowerCase(), 
                _id: { $ne: req.params.id } 
            });
            
            if (usernameExists) {
                return res.status(400).json({
                    success: false,
                    message: "اسم المستخدم مستخدم بالفعل",
                });
            }
        }
        
        // Validate unique phone if provided
        if (phone && phone !== user.phone) {
            const phoneExists = await User.findOne({ 
                phone: phone.trim(), 
                _id: { $ne: req.params.id } 
            });
            
            if (phoneExists) {
                return res.status(400).json({
                    success: false,
                    message: "رقم الهاتف مستخدم بالفعل",
                });
            }
        }

        // Update fields
        if (name) user.name = name;
        if (email) user.email = email;
        if (password) user.password = password; // Will be hashed by pre-save middleware
        if (username) user.username = username.trim().toLowerCase();
        if (role) user.role = role;
        if (permissions) {
            const clean = User.sanitizePermissions(permissions);
            const dropped = permissions.filter((p) => !clean.includes(p));
            if (dropped.length > 0) {
                Logger.warn(`updateUser ${user._id}: dropped unknown permissions: ${dropped.join(",")}`);
            }
            user.permissions = clean;
        }
        if (status) user.status = status;
        if (phone !== undefined) user.phone = phone;
        if (address !== undefined) user.address = address;
        if (department !== undefined) user.department = department;
        if (position !== undefined) user.position = position;
        if (hireDate !== undefined) user.hireDate = hireDate ? new Date(hireDate) : null;
        if (salary !== undefined) user.salary = salary;
        if (notes !== undefined) user.notes = notes;
        if (maxDateRangeDays !== undefined) {
            user.maxDateRangeDays = (maxDateRangeDays === null || maxDateRangeDays === "")
                ? null
                : Math.max(0, Math.floor(Number(maxDateRangeDays)));
        }

        await user.save();

        // Remove password from response
        user.password = undefined;

        // Audit (fire-and-forget)
        import("../utils/auditHelper.js").then((m) => {
            m.logAudit({
                action: "user.updated", collection: "users",
                documentId: user._id, documentNumber: user.username || user.email,
                user: req.user, organization: getOrganizationId(req.user),
                deviceId: req.headers?.["x-instance-id"] || null,
                details: { fields: Object.keys(req.body || {}) },
            }).catch(() => {});
        }).catch(() => {});

        res.json({
            success: true,
            message: "تم تحديث المستخدم بنجاح",
            data: user,
        });
    } catch (error) {
        console.error('Update user error:', error);
        res.status(500).json({
            success: false,
            message: "خطأ في تحديث المستخدم",
            error: error.message,
        });
    }
};

// @desc    Delete user
// @route   DELETE /api/users/:id
// @access  Private (Admin only)
export const deleteUser = async (req, res) => {
    try {
        const user = await User.findById(req.params.id);

        if (!user) {
            return res.status(404).json({
                success: false,
                message: "المستخدم غير موجود",
            });
        }

        // Check if user belongs to same organization
        if (!sameObjectId(user.organization, req.user)) {
            return res.status(403).json({
                success: false,
                message: "ليس لديك صلاحية لحذف هذا المستخدم",
            });
        }

        // Prevent deleting yourself
        if (user._id.toString() === req.user._id.toString()) {
            return res.status(400).json({
                success: false,
                message: "لا يمكنك حذف حسابك الخاص",
            });
        }

        // Additional check: Allow admins to delete users even without explicit "users" permission
        const canDelete = req.user.role === 'admin' || 
                         req.user.hasPermission('users') || 
                         req.user.hasPermission('all');

        if (!canDelete) {
            return res.status(403).json({
                success: false,
                message: "ليس لديك صلاحية لحذف المستخدمين. يجب أن تكون مديراً أو تملك صلاحية إدارة المستخدمين.",
            });
        }

        // New rule: Only organization owner can delete other admins
        // التحقق من قاعدة البيانات مباشرة
        const isTargetAdmin = user.role === 'admin';

     
        if (isTargetAdmin) {
            // جلب المنشأة من قاعدة البيانات للتحقق من المالك
            const Organization = (await import('../models/Organization.js')).default;
            const organization = await Organization.findById(getOrganizationId(req.user));
            
         
            if (!organization) {
                return res.status(404).json({
                    success: false,
                    message: "المنشأة غير موجودة",
                });
            }

            const isCurrentUserOwner = organization.owner &&
                (req.user._id.toString() === organization.owner.toString() || req.user.role === 'owner');

            if (!isCurrentUserOwner) {
                return res.status(403).json({
                    success: false,
                    message: "لا يمكن للمديرين حذف مديرين آخرين. فقط مالك المنشأة يمكنه ذلك.",
                });
            }
        }

        // Tombstone FIRST (before delete): `user` above is org-verified.
        // Crash after this point still converges to deleted via polling.
        try { await createTombstone('users', user._id, user.organization || getOrganizationId(req.user), req.user._id); } catch (e) {}

        const deletedUser = await User.findByIdAndDelete(req.params.id);

        // Audit (fire-and-forget)
        import("../utils/auditHelper.js").then((m) => {
            m.logAudit({
                action: "user.deleted", collection: "users",
                documentId: req.params.id,
                documentNumber: deletedUser?.username || deletedUser?.email || null,
                user: req.user, organization: getOrganizationId(req.user),
                deviceId: req.headers?.["x-instance-id"] || null,
                details: { name: deletedUser?.name || null, role: deletedUser?.role || null },
            }).catch(() => {});
        }).catch(() => {});

        res.json({
            success: true,
            message: "تم حذف المستخدم بنجاح",
        });
    } catch (error) {
        console.error('Delete user error:', error);
        res.status(500).json({
            success: false,
            message: "خطأ في حذف المستخدم",
            error: error.message,
        });
    }
};

// @desc    Update user profile
// @route   PUT /api/settings/profile
// @access  Private
export const updateProfile = async (req, res) => {
    try {
        const { name, email, phone, address } = req.body;

       
        const user = await User.findById(req.user._id);

        if (!user) {
            return res.status(404).json({
                success: false,
                message: "المستخدم غير موجود",
            });
        }

        // Check if email is already taken by another user
        if (email && email !== user.email) {
            const existingUser = await User.findOne({ 
                email, 
                _id: { $ne: req.user._id } 
            });
            
            if (existingUser) {
                return res.status(400).json({
                    success: false,
                    message: "البريد الإلكتروني مستخدم بالفعل",
                });
            }
        }

        // Update only the specified fields
        const updateData = {};
        if (name) updateData.name = name;
        if (email) updateData.email = email;
        if (phone !== undefined) updateData.phone = phone;
        if (address !== undefined) updateData.address = address;


        // Use findByIdAndUpdate to avoid password validation issues
        const updatedUser = await User.findByIdAndUpdate(
            req.user._id,
            updateData,
            { 
                new: true, 
                runValidators: true,
                select: '-password -refreshToken' // Exclude sensitive fields
            }
        );


        res.json({
            success: true,
            message: "تم تحديث الملف الشخصي بنجاح",
            data: updatedUser,
        });
    } catch (error) {
        console.error('Error updating profile:', error);
        res.status(500).json({
            success: false,
            message: "خطأ في تحديث الملف الشخصي",
            error: error.message,
        });
    }
};

// @desc    Change password
// @route   PUT /api/settings/change-password
// @access  Private
export const changePassword = async (req, res) => {
    try {
        const { currentPassword, newPassword, confirmPassword } = req.body;

        // Validation
        if (!currentPassword || !newPassword || !confirmPassword) {
            return res.status(400).json({
                success: false,
                message: "جميع الحقول مطلوبة",
            });
        }

        if (newPassword !== confirmPassword) {
            return res.status(400).json({
                success: false,
                message: "كلمة المرور الجديدة غير متطابقة",
            });
        }

        if (newPassword.length < 6) {
            return res.status(400).json({
                success: false,
                message: "كلمة المرور يجب أن تكون 6 أحرف على الأقل",
            });
        }

        // Get user with password
        const user = await User.findById(req.user._id).select("+password");

        if (!user) {
            return res.status(404).json({
                success: false,
                message: "المستخدم غير موجود",
            });
        }

        // Check current password
        const isCurrentPasswordCorrect = await user.comparePassword(currentPassword);

        if (!isCurrentPasswordCorrect) {
            return res.status(400).json({
                success: false,
                message: "كلمة المرور الحالية غير صحيحة",
            });
        }

        // Update password
        user.password = newPassword;
        await user.save();

        res.json({
            success: true,
            message: "تم تغيير كلمة المرور بنجاح",
        });
    } catch (error) {
        res.status(500).json({
            success: false,
            message: "خطأ في تغيير كلمة المرور",
            error: error.message,
        });
    }
};

// @desc    Update user permissions
// @route   PUT /api/users/:id/permissions
// @access  Private (Admin only)
export const updateUserPermissions = async (req, res) => {
    try {
        const { permissions } = req.body;

        if (!permissions || !Array.isArray(permissions)) {
            return res.status(400).json({
                success: false,
                message: "الصلاحيات مطلوبة ويجب أن تكون مصفوفة",
            });
        }

        const user = await User.findById(req.params.id);

        if (!user) {
            return res.status(404).json({
                success: false,
                message: "المستخدم غير موجود",
            });
        }

        // Check if user belongs to same organization
        if (!sameObjectId(user.organization, req.user)) {
            return res.status(403).json({
                success: false,
                message: "ليس لديك صلاحية لتعديل صلاحيات هذا المستخدم",
            });
        }

        // Nobody may change their own permissions (no self-service path by design)
        // This also covers the old self-demotion case (stricter, simpler rule).
        if (user._id.toString() === req.user._id.toString()) {
            return res.status(403).json({
                success: false,
                message: "لا يمكنك تعديل صلاحياتك بنفسك",
            });
        }

        // Only organization owner can grant full access to others
        if (Array.isArray(permissions) && permissions.includes('all')) {
            const Organization = (await import('../models/Organization.js')).default;
            const organization = await Organization.findById(getOrganizationId(req.user));
            const isCurrentUserOwner = organization && organization.owner &&
                (organization.owner.toString() === req.user._id.toString() || req.user.role === 'owner');
            if (!isCurrentUserOwner) {
                return res.status(403).json({
                    success: false,
                    message: "فقط مالك المنشأة يمكنه منح الصلاحية الكاملة",
                });
            }
        }

        // Only organization owner can edit other admins' permissions (consistent with edit/delete rules)
        if (user.role === 'admin') {
            const Organization = (await import('../models/Organization.js')).default;
            const organization = await Organization.findById(getOrganizationId(req.user));
            const isCurrentUserOwner = organization && organization.owner &&
                (organization.owner.toString() === req.user._id.toString() || req.user.role === 'owner');
            if (!isCurrentUserOwner) {
                return res.status(403).json({
                    success: false,
                    message: "لا يمكن للمديرين تعديل صلاحيات مديرين آخرين. فقط مالك المنشأة يمكنه ذلك.",
                });
            }
        }

        const cleanPermissions = User.sanitizePermissions(permissions);
        const droppedPerms = permissions.filter((p) => !cleanPermissions.includes(p));
        if (droppedPerms.length > 0) {
            Logger.warn(`updateUserPermissions ${user._id}: dropped unknown permissions: ${droppedPerms.join(",")}`);
        }
        user.permissions = cleanPermissions;
        await user.save();

        // Remove password from response
        user.password = undefined;

        // Audit (fire-and-forget)
        import("../utils/auditHelper.js").then((m) => {
            m.logAudit({
                action: "permissions.changed", collection: "users",
                documentId: user._id, documentNumber: user.username || user.email,
                user: req.user, organization: getOrganizationId(req.user),
                deviceId: req.headers?.["x-instance-id"] || null,
                details: { permissions },
            }).catch(() => {});
        }).catch(() => {});

        res.json({
            success: true,
            message: "تم تحديث صلاحيات المستخدم بنجاح",
            data: user,
        });
    } catch (error) {
        res.status(500).json({
            success: false,
            message: "خطأ في تحديث صلاحيات المستخدم",
            error: error.message,
        });
    }
};

// @desc    Update user status
// @route   PUT /api/users/:id/status
// @access  Private (Admin only)
export const updateUserStatus = async (req, res) => {
    try {
        const { status } = req.body;

        if (!status || !['active', 'inactive', 'suspended'].includes(status)) {
            return res.status(400).json({
                success: false,
                message: "حالة المستخدم غير صحيحة",
            });
        }

        const user = await User.findById(req.params.id);

        if (!user) {
            return res.status(404).json({
                success: false,
                message: "المستخدم غير موجود",
            });
        }

        // Check if user belongs to same organization
        if (!sameObjectId(user.organization, req.user)) {
            return res.status(403).json({
                success: false,
                message: "ليس لديك صلاحية لتعديل حالة هذا المستخدم",
            });
        }

        // Prevent deactivating yourself
        if (user._id.toString() === req.user._id.toString() && status !== 'active') {
            return res.status(400).json({
                success: false,
                message: "لا يمكنك تعطيل حسابك الخاص",
            });
        }

        // Only organization owner can change other admins' status (consistent with edit/delete rules)
        if (user.role === 'admin' && user._id.toString() !== req.user._id.toString()) {
            const Organization = (await import('../models/Organization.js')).default;
            const organization = await Organization.findById(getOrganizationId(req.user));
            const isCurrentUserOwner = organization && organization.owner &&
                (organization.owner.toString() === req.user._id.toString() || req.user.role === 'owner');
            if (!isCurrentUserOwner) {
                return res.status(403).json({
                    success: false,
                    message: "لا يمكن للمديرين تعديل حالة مديرين آخرين. فقط مالك المنشأة يمكنه ذلك.",
                });
            }
        }

        user.status = status;
        await user.save();

        // Remove password from response
        user.password = undefined;

        res.json({
            success: true,
            message: "تم تحديث حالة المستخدم بنجاح",
            data: user,
        });
    } catch (error) {
        res.status(500).json({
            success: false,
            message: "خطأ في تحديث حالة المستخدم",
            error: error.message,
        });
    }
};

// Allowed keys for per-user printer settings (same shape as Organization.printSettings)
const USER_PRINT_SETTINGS_KEYS = [
    "printerType", "printerDevice", "printerIP", "printerPort", "printerName",
    "openCashDrawer", "openCashDrawerOnPayment", "openCashDrawerShortcut",
    "autoPrintOnPayment", "autoPrintOnBillCreate", "autoPrintOnOrderCreate", "autoPrintOnOrderUpdate",
    "printMarksPaid", "printFont", "customFooterBill", "customFooterOrder", "customFooterConsumption",
    "promptOrderPrintSections", "defaultOrderPrintSections",
    "autoPrintOrderSections", "printers",
    "openCashDrawerTakeaway", "openCashDrawerDelivery",
    "openCashDrawerOnPaymentTakeaway", "openCashDrawerOnPaymentDelivery",
    "autoPrintOnPaymentTakeaway", "autoPrintOnPaymentDelivery",
    "printMarksPaidTakeaway", "printMarksPaidDelivery",
    "promptOrderPrintSectionsTakeaway", "promptOrderPrintSectionsDelivery",
    "defaultOrderPrintSectionsTakeaway", "defaultOrderPrintSectionsDelivery",
    "autoPrintOrderSectionsTakeaway", "autoPrintOrderSectionsDelivery",
    "sectionPrinterMap", "sectionPrinterMapTakeaway", "sectionPrinterMapDelivery",
    "documentPrinterMap", "documentCopies", "documentCopyPrinters", "printLayout",
    "sectionCopyPrinterMap", "sectionCopyPrinterMapTakeaway", "sectionCopyPrinterMapDelivery",
    "sectionCopyPrinterMapBill", "sectionCopyPrinterMapBillTakeaway", "sectionCopyPrinterMapBillDelivery",
    "sectionCopyPrinterMapConsumption",
    "printBothDelivery", "printBothTakeaway",
    "charactersPerLine", "printHeader", "printFooter", "autoCut", "printQRCode",
];

function sanitizeUserPrintSettings(input) {
    if (!input || typeof input !== "object" || Array.isArray(input)) return {};
    const out = {};
    for (const key of USER_PRINT_SETTINGS_KEYS) {
        if (input[key] === undefined) continue;
        out[key] = input[key];
    }
    // Light shape validation for the printers list
    if (out.printers !== undefined) {
        if (!Array.isArray(out.printers)) {
            throw new Error("printers must be an array");
        }
        out.printers = out.printers
            .filter((p) => p && typeof p === "object" && (p.id || p.printerName || p.name))
            .map((p) => ({
                id: String(p.id || p.printerName || p.name),
                name: String(p.name || p.printerName || p.id),
                printerName: String(p.printerName || p.name || p.id),
                printerPath: p.printerPath ? String(p.printerPath) : "",
                paperWidthMm: Math.min(150, Math.max(30, Number(p.paperWidthMm) || 80)),
                arabicSupport: p.arabicSupport !== false,
            }));
    }
    return out;
}

// @desc    Get my printer settings (own + effective after org fallback)
// @route   GET /api/users/me/print-settings
// @access  Private (own user only)
export const getMyPrintSettings = async (req, res) => {
    try {
        const user = await User.findById(req.user._id).select("printSettings useCustomPrintSettings organization");
        if (!user) {
            return res.status(404).json({ success: false, message: "المستخدم غير موجود" });
        }
        const { resolvePrintSettingsForUser, resolvePrintSettings } = await import("../utils/organization.js");
        const { default: Organization } = await import("../models/Organization.js");
        const orgId = user.organization?._id || user.organization || req.user.organization;
        const organization = orgId ? await Organization.findById(orgId).select("printSettings devicePrinters") : null;
        const own = user.printSettings && typeof user.printSettings === "object" ? user.printSettings : {};
        res.json({
            success: true,
            data: {
                useCustomPrintSettings: user.useCustomPrintSettings === true,
                printSettings: own,
                effective: resolvePrintSettingsForUser(user, organization),
                organizationDefaults: resolvePrintSettings(organization),
            },
        });
    } catch (error) {
        res.status(500).json({ success: false, message: "خطأ في جلب إعدادات الطباعة", error: error.message });
    }
};

// @desc    Update my printer settings
// @route   PUT /api/users/me/print-settings
// @access  Private (own user only)
export const updateMyPrintSettings = async (req, res) => {
    try {
        const { useCustomPrintSettings, printSettings } = req.body || {};
        const user = await User.findById(req.user._id);
        if (!user) {
            return res.status(404).json({ success: false, message: "المستخدم غير موجود" });
        }
        if (useCustomPrintSettings !== undefined) {
            user.useCustomPrintSettings = useCustomPrintSettings === true;
        }
        if (printSettings !== undefined) {
            try {
                const clean = sanitizeUserPrintSettings(printSettings);
                user.printSettings = { ...(user.printSettings || {}), ...clean };
            } catch (e) {
                return res.status(400).json({ success: false, message: e.message });
            }
        }
        await user.save();
        res.json({
            success: true,
            message: "تم حفظ إعدادات الطباعة الخاصة بك بنجاح",
            data: {
                useCustomPrintSettings: user.useCustomPrintSettings === true,
                printSettings: user.printSettings || {},
            },
        });
    } catch (error) {
        res.status(500).json({ success: false, message: "خطأ في حفظ إعدادات الطباعة", error: error.message });
    }
};

// ── إعدادات الإشعارات لكل مستخدم ──────────────────────────────────
const NOTIF_KINDS = ["order", "bill", "session", "table", "inventory", "system"];

function sanitizeNotificationPrefs(input = {}) {
    const clean = { toastKinds: {}, sound: undefined, kitchenAlarm: undefined, smartAlerts: undefined };
    const kinds = input.toastKinds && typeof input.toastKinds === "object" ? input.toastKinds : {};
    for (const k of NOTIF_KINDS) {
        if (kinds[k] !== undefined) clean.toastKinds[k] = kinds[k] === true;
    }
    if (input.sound !== undefined) clean.sound = input.sound === true;
    if (input.kitchenAlarm !== undefined) clean.kitchenAlarm = input.kitchenAlarm === true;
    if (input.smartAlerts !== undefined) clean.smartAlerts = input.smartAlerts === true;
    return clean;
}

function readNotificationPrefs(user) {
    const p = (user.preferences && user.preferences.notifications) || {};
    const kinds = {};
    for (const k of NOTIF_KINDS) kinds[k] = p.toastKinds ? p.toastKinds[k] !== false : true;
    return {
        toastKinds: kinds,
        sound: p.sound !== false,
        kitchenAlarm: p.kitchenAlarm === true,
        smartAlerts: p.smartAlerts !== false,
    };
}

export const getMyNotificationSettings = async (req, res) => {
    try {
        const user = await User.findById(req.user._id);
        if (!user) {
            return res.status(404).json({ success: false, message: "المستخدم غير موجود" });
        }
        res.json({ success: true, data: readNotificationPrefs(user) });
    } catch (error) {
        res.status(500).json({ success: false, message: "خطأ في جلب إعدادات الإشعارات", error: error.message });
    }
};

export const updateMyNotificationSettings = async (req, res) => {
    try {
        const user = await User.findById(req.user._id);
        if (!user) {
            return res.status(404).json({ success: false, message: "المستخدم غير موجود" });
        }
        const clean = sanitizeNotificationPrefs(req.body || {});
        user.preferences = user.preferences || {};
        user.preferences.notifications = user.preferences.notifications || {};
        if (!user.preferences.notifications.toastKinds) {
            user.preferences.notifications.toastKinds = {};
        }
        Object.assign(user.preferences.notifications.toastKinds, clean.toastKinds);
        if (clean.sound !== undefined) user.preferences.notifications.sound = clean.sound;
        if (clean.kitchenAlarm !== undefined) user.preferences.notifications.kitchenAlarm = clean.kitchenAlarm;
        if (clean.smartAlerts !== undefined) user.preferences.notifications.smartAlerts = clean.smartAlerts;
        user.markModified("preferences");
        await user.save();
        res.json({ success: true, message: "تم حفظ إعدادات الإشعارات بنجاح", data: readNotificationPrefs(user) });
    } catch (error) {
        res.status(500).json({ success: false, message: "خطأ في حفظ إعدادات الإشعارات", error: error.message });
    }
};

// ── وجهة إنشاء دليفري المكالمة لكل مستخدم (حصري: phone أو desktop) ────
function readCallDeliveryTarget(user) {
    const v = user.preferences && user.preferences.callDeliveryTarget;
    return v === "desktop" ? "desktop" : "phone";
}

export const getMyCallSettings = async (req, res) => {
    try {
        const user = await User.findById(req.user._id);
        if (!user) {
            return res.status(404).json({ success: false, message: "المستخدم غير موجود" });
        }
        res.json({ success: true, data: { callDeliveryTarget: readCallDeliveryTarget(user) } });
    } catch (error) {
        res.status(500).json({ success: false, message: "خطأ في جلب إعدادات المكالمات", error: error.message });
    }
};

export const updateMyCallSettings = async (req, res) => {
    try {
        const user = await User.findById(req.user._id);
        if (!user) {
            return res.status(404).json({ success: false, message: "المستخدم غير موجود" });
        }
        const target = req.body && req.body.callDeliveryTarget;
        if (target !== "phone" && target !== "desktop") {
            return res.status(400).json({ success: false, message: "قيمة غير صالحة (phone أو desktop)" });
        }
        user.preferences = user.preferences || {};
        user.preferences.callDeliveryTarget = target;
        user.markModified("preferences");
        await user.save();
        res.json({ success: true, message: "تم الحفظ بنجاح", data: { callDeliveryTarget: target } });
    } catch (error) {
        res.status(500).json({ success: false, message: "خطأ في حفظ إعدادات المكالمات", error: error.message });
    }
};

function canManageTargetUser(req, user) {
    if (!sameObjectId(user.organization, req.user)) return false;
    return req.user.role === "admin" || req.user.hasPermission("users") || req.user.hasPermission("all");
}

export const getUserNotificationSettings = async (req, res) => {
    try {
        const user = await User.findById(req.params.id);
        if (!user) {
            return res.status(404).json({ success: false, message: "المستخدم غير موجود" });
        }
        if (!canManageTargetUser(req, user)) {
            return res.status(403).json({ success: false, message: "ليس لديك صلاحية" });
        }
        res.json({ success: true, data: readNotificationPrefs(user) });
    } catch (error) {
        res.status(500).json({ success: false, message: "خطأ في جلب إعدادات الإشعارات", error: error.message });
    }
};

export const updateUserNotificationSettings = async (req, res) => {
    try {
        const user = await User.findById(req.params.id);
        if (!user) {
            return res.status(404).json({ success: false, message: "المستخدم غير موجود" });
        }
        if (!canManageTargetUser(req, user)) {
            return res.status(403).json({ success: false, message: "ليس لديك صلاحية" });
        }
        const clean = sanitizeNotificationPrefs(req.body || {});
        user.preferences = user.preferences || {};
        user.preferences.notifications = user.preferences.notifications || {};
        if (!user.preferences.notifications.toastKinds) {
            user.preferences.notifications.toastKinds = {};
        }
        Object.assign(user.preferences.notifications.toastKinds, clean.toastKinds);
        if (clean.sound !== undefined) user.preferences.notifications.sound = clean.sound;
        if (clean.kitchenAlarm !== undefined) user.preferences.notifications.kitchenAlarm = clean.kitchenAlarm;
        if (clean.smartAlerts !== undefined) user.preferences.notifications.smartAlerts = clean.smartAlerts;
        user.markModified("preferences");
        await user.save();
        res.json({ success: true, message: "تم حفظ إعدادات الإشعارات بنجاح", data: readNotificationPrefs(user) });
    } catch (error) {
        res.status(500).json({ success: false, message: "خطأ في حفظ إعدادات الإشعارات", error: error.message });
    }
};