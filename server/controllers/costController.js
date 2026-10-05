import Cost from "../models/Cost.js";
import { writeToAtlas } from "../utils/atlasWrite.js";
import { createTombstone } from "../utils/tombstoneHelper.js";
import { organizationFilter } from "../utils/organization.js";
import Logger from "../middleware/logger.js";

// @desc    Get all costs
// @route   GET /api/costs
// @access  Private
export const getCosts = async (req, res) => {
    try {
        const {
            category,
            status,
            page = 1,
            limit = 50,
            startDate,
            endDate,
            vendor,
            search,
        } = req.query;

        const query = {};

        // Organization filter — unified for find() AND aggregation $match.
        // (find() auto-casts ObjectId/string/object, $match does NOT, so a raw
        // organization value made the list show while all aggregations returned 0.)
        const orgFilter = organizationFilter(req.user);
        const andClauses = [];
        if (orgFilter.$and) {
            andClauses.push(...orgFilter.$and);
        } else {
            // Null org → match nothing (fail closed instead of leaking all orgs)
            Object.assign(query, orgFilter);
        }

        // Category filter (Requirements 6.1)
        if (category) {
            query.category = category;
        }

        // Status filter (Requirements 6.2)
        // Support 'all' to return all statuses.
        // 'overdue' is COMPUTED (pending + past dueDate) — never written to the DB.
        const todayStart = new Date();
        todayStart.setHours(0, 0, 0, 0);
        if (status === 'overdue') {
            andClauses.push({ status: 'pending' }, { dueDate: { $lt: todayStart } });
        } else if (status === 'pending') {
            // Pending excludes past-due items (they surface under 'overdue')
            andClauses.push({ status: 'pending' }, { $or: [{ dueDate: { $exists: false } }, { dueDate: null }, { dueDate: { $gte: todayStart } }] });
        } else if (status && status !== 'all') {
            query.status = status;
        }

        // Vendor filter
        if (vendor) {
            query.vendor = { $regex: vendor, $options: "i" };
        }

        // Search functionality for description and vendor (Requirements 6.1, 6.2, 6.3, 6.4)
        if (search) {
            andClauses.push({
                $or: [
                    { description: { $regex: search, $options: "i" } },
                    { vendor: { $regex: search, $options: "i" } }
                ]
            });
        }

        if (andClauses.length > 0) {
            query.$and = andClauses;
        }

        // Enhanced date range filter - only filter by cost date for better performance
        // YYYY-MM-DD تُفسر كيوم كامل بتوقيت المنشأة (DST-safe) — لا midnight UTC ولا يوم ناقص
        if (startDate || endDate) {
            const { dayBoundsInTz, isDateOnly, orgTzFromReq } = await import("../utils/tzDay.js");
            const tz = await orgTzFromReq(req);
            const dateFilter = {};

            if (startDate) {
                if (isDateOnly(startDate)) {
                    const b = dayBoundsInTz(startDate, tz);
                    if (b) dateFilter.$gte = b.start;
                    else dateFilter.$gte = new Date(startDate);
                } else {
                    // Use the exact time provided by the user
                    dateFilter.$gte = new Date(startDate);
                }
            }

            if (endDate) {
                if (isDateOnly(endDate)) {
                    const b = dayBoundsInTz(endDate, tz);
                    if (b) dateFilter.$lte = b.end;
                    else dateFilter.$lte = new Date(endDate);
                } else {
                    // Use the exact time provided by the user
                    dateFilter.$lte = new Date(endDate);
                }
            }

            query.date = dateFilter;
        }

        // Fix organization query for aggregation - convert to ObjectId if needed
        const aggregationQuery = { ...query };
        if (typeof aggregationQuery.organization === 'object' && aggregationQuery.organization._id) {
            aggregationQuery.organization = aggregationQuery.organization._id;
        }

        // Also ensure category is properly handled for aggregation
        if (aggregationQuery.category && typeof aggregationQuery.category === 'string') {
            // Convert category string to ObjectId for aggregation
            const mongoose = await import('mongoose');
            try {
                aggregationQuery.category = new mongoose.default.Types.ObjectId(aggregationQuery.category);
            } catch (error) {
                // If conversion fails, keep original value
            }
        }

        // Get costs with pagination
        const costs = await Cost.find(query)
            .populate("category", "name icon color")
            .populate("createdBy", "name")
            .populate("approvedBy", "name")
            .populate("amountHistory.addedBy", "name")
            .populate("paymentHistory.paidBy", "name")
            .sort({ date: -1, createdAt: -1 })
            .limit(limit * 1)
            .skip((page - 1) * limit);

        const total = await Cost.countDocuments(query);

        // Calculate comprehensive statistics for all matching costs (not just paginated)
        // $convert with onError (not $toDouble): a single bad value (e.g. "") must not kill the whole aggregation
        const totalStats = await Cost.aggregate([
            { $match: aggregationQuery },
            {
                $addFields: {
                    // Ensure numeric fields are treated as numbers
                    numericAmount: { $convert: { input: { $ifNull: ["$amount", 0] }, to: "double", onError: 0, onNull: 0 } },
                    numericPaidAmount: { $convert: { input: { $ifNull: ["$paidAmount", 0] }, to: "double", onError: 0, onNull: 0 } },
                    numericRemainingAmount: { $convert: { input: { $ifNull: ["$remainingAmount", 0] }, to: "double", onError: 0, onNull: 0 } }
                }
            },
            { 
                $group: { 
                    _id: null, 
                    total: { $sum: "$numericAmount" },
                    paid: { $sum: "$numericPaidAmount" },
                    remaining: { $sum: "$numericRemainingAmount" },
                    count: { $sum: 1 },
                    // Add debug fields
                    avgAmount: { $avg: "$numericAmount" },
                    maxAmount: { $max: "$numericAmount" },
                    minAmount: { $min: "$numericAmount" }
                } 
            },
        ]);

        const stats = totalStats[0] || { total: 0, paid: 0, remaining: 0, count: 0 };

        // Get category breakdown for filtered results
        const categoryBreakdown = await Cost.aggregate([
            { $match: aggregationQuery },
            {
                $lookup: {
                    from: 'costcategories',
                    localField: 'category',
                    foreignField: '_id',
                    as: 'categoryInfo'
                }
            },
            { $unwind: { path: '$categoryInfo', preserveNullAndEmptyArrays: true } },
            {
                $addFields: {
                    numericAmount: { $convert: { input: { $ifNull: ["$amount", 0] }, to: "double", onError: 0, onNull: 0 } },
                    numericPaidAmount: { $convert: { input: { $ifNull: ["$paidAmount", 0] }, to: "double", onError: 0, onNull: 0 } },
                    numericRemainingAmount: { $convert: { input: { $ifNull: ["$remainingAmount", 0] }, to: "double", onError: 0, onNull: 0 } }
                }
            },
            {
                $group: {
                    _id: '$category',
                    categoryName: { $first: '$categoryInfo.name' },
                    categoryColor: { $first: '$categoryInfo.color' },
                    categoryIcon: { $first: '$categoryInfo.icon' },
                    total: { $sum: '$numericAmount' },
                    paid: { $sum: '$numericPaidAmount' },
                    remaining: { $sum: '$numericRemainingAmount' },
                    count: { $sum: 1 }
                }
            },
            { $sort: { total: -1 } }
        ]);

        // Get status breakdown for filtered results ('overdue' is computed, never stored)
        const statusBreakdown = await Cost.aggregate([
            { $match: aggregationQuery },
            {
                $addFields: {
                    numericAmount: { $convert: { input: { $ifNull: ["$amount", 0] }, to: "double", onError: 0, onNull: 0 } },
                    numericPaidAmount: { $convert: { input: { $ifNull: ["$paidAmount", 0] }, to: "double", onError: 0, onNull: 0 } },
                    numericRemainingAmount: { $convert: { input: { $ifNull: ["$remainingAmount", 0] }, to: "double", onError: 0, onNull: 0 } }
                }
            },
            {
                $addFields: {
                    effectiveStatus: {
                        $cond: [
                            {
                                $and: [
                                    { $eq: ['$status', 'pending'] },
                                    { $ne: [{ $type: '$dueDate' }, 'missing'] },
                                    { $ne: ['$dueDate', null] },
                                    { $lt: ['$dueDate', todayStart] }
                                ]
                            },
                            'overdue',
                            '$status'
                        ]
                    }
                }
            },
            {
                $group: {
                    _id: '$effectiveStatus',
                    total: { $sum: '$numericAmount' },
                    paid: { $sum: '$numericPaidAmount' },
                    remaining: { $sum: '$numericRemainingAmount' },
                    count: { $sum: 1 }
                }
            }
        ]);

        res.json({
            success: true,
            count: costs.length,
            total,
            totalAmount: stats.total,
            totalStats: {
                total: stats.total,
                paid: stats.paid,
                remaining: stats.remaining,
                count: stats.count
            },
            categoryBreakdown,
            statusBreakdown,
            data: costs,
            pagination: {
                page: parseInt(page),
                limit: parseInt(limit),
                totalPages: Math.ceil(total / limit),
                hasNext: page * limit < total,
                hasPrev: page > 1
            },
            filters: {
                category,
                status,
                startDate,
                endDate,
                vendor,
                search
            }
        });
    } catch (error) {
        res.status(500).json({
            success: false,
            message: "خطأ في جلب التكاليف",
            error: error.message,
        });
    }
};

// @desc    Get single cost
// @route   GET /api/costs/:id
// @access  Private
export const getCost = async (req, res) => {
    try {
        const cost = await Cost.findOne({
            _id: req.params.id,
            organization: req.user.organization,
        })
            .populate("category", "name icon color")
            .populate("createdBy", "name")
            .populate("approvedBy", "name")
            .populate("amountHistory.addedBy", "name")
            .populate("paymentHistory.paidBy", "name");

        if (!cost) {
            return res.status(404).json({
                success: false,
                message: "التكلفة غير موجودة",
            });
        }

        res.json({
            success: true,
            data: cost,
        });
    } catch (error) {
        res.status(500).json({
            success: false,
            message: "خطأ في جلب التكلفة",
            error: error.message,
        });
    }
};

// @desc    Create new cost
// @route   POST /api/costs
// @access  Private
export const createCost = async (req, res) => {
    try {
        const {
            category,
            subcategory,
            description,
            amount,
            paidAmount,
            currency,
            date,
            dueDate,
            paymentMethod,
            receipt,
            vendor,
            vendorContact,
            isRecurring,
            recurringPeriod,
            tags,
            notes,
        } = req.body;

        // Validation: Required fields (Requirements 2.1)
        if (!category) {
            return res.status(400).json({
                success: false,
                message: "فئة التكلفة مطلوبة",
            });
        }

        if (!description || description.trim() === '') {
            return res.status(400).json({
                success: false,
                message: "وصف التكلفة مطلوب",
            });
        }

        if (amount === undefined || amount === null || amount < 0) {
            return res.status(400).json({
                success: false,
                message: "المبلغ مطلوب ويجب أن يكون أكبر من أو يساوي صفر",
            });
        }

        if (!date) {
            return res.status(400).json({
                success: false,
                message: "تاريخ التكلفة مطلوب",
            });
        }

        // Validation: paidAmount should not exceed amount
        let validatedPaidAmount = paidAmount || 0;
        if (validatedPaidAmount > amount) {
            return res.status(400).json({
                success: false,
                message: "المبلغ المدفوع لا يمكن أن يتجاوز المبلغ الكلي",
            });
        }

        const cost = await Cost.create({
            category,
            subcategory,
            description,
            amount,
            paidAmount: validatedPaidAmount,
            currency: currency || "EGP",
            date: date || new Date(),
            dueDate,
            paymentMethod: paymentMethod || "cash",
            receipt,
            vendor,
            vendorContact,
            isRecurring: isRecurring || false,
            recurringPeriod,
            tags: tags || [],
            notes,
            createdBy: req.user._id,
            organization: req.user.organization,
        });

        // Calculate next due date for recurring costs
        if (cost.isRecurring && cost.recurringPeriod) {
            cost.calculateNextDueDate();
            await cost.save();
        }

        // Fire-and-forget Atlas write
        writeToAtlas('costs', 'upsert', cost.toObject ? cost.toObject() : cost, { _id: cost._id });

        // Prepare minimal response data
        const responseData = {
            _id: cost._id,
            category: cost.category,
            description: cost.description,
            amount: cost.amount,
            paidAmount: cost.paidAmount,
            currency: cost.currency,
            date: cost.date,
            status: cost.status,
            createdAt: cost.createdAt,
        };

        if (req.io) {
            try { req.io.notifyCostUpdate("created", cost, req.user.organization); } catch (e) {}
        }

        // Return response IMMEDIATELY
        res.status(201).json({
            success: true,
            message: "تم إضافة التكلفة بنجاح",
            data: responseData,
        });

        // All background work in setImmediate - non-blocking
        setImmediate(async () => {
            try {
                await cost.populate("category", "name icon color");
                await cost.populate("createdBy", "name");
            } catch (bgError) {
                Logger.error('Background tasks failed for createCost:', bgError);
            }
        });
    } catch (error) {
        // Handle validation errors from Mongoose
        if (error.name === 'ValidationError') {
            const messages = Object.values(error.errors).map(err => err.message);
            return res.status(400).json({
                success: false,
                message: messages.join(', '),
            });
        }

        res.status(500).json({
            success: false,
            message: "خطأ في إضافة التكلفة",
            error: error.message,
        });
    }
};

// @desc    Update cost
// @route   PUT /api/costs/:id
// @access  Private
export const updateCost = async (req, res) => {
    try {
        const {
            category,
            subcategory,
            description,
            amount,
            paidAmount,
            currency,
            date,
            dueDate,
            paymentMethod,
            receipt,
            vendor,
            vendorContact,
            isRecurring,
            recurringPeriod,
            tags,
            notes,
        } = req.body;

        const cost = await Cost.findOne({
            _id: req.params.id,
            organization: req.user.organization,
        });

        if (!cost) {
            return res.status(404).json({
                success: false,
                message: "التكلفة غير موجودة",
            });
        }

        // Validation: Required fields (Requirements 2.1)
        if (description !== undefined && description.trim() === '') {
            return res.status(400).json({
                success: false,
                message: "وصف التكلفة لا يمكن أن يكون فارغاً",
            });
        }

        if (amount !== undefined && amount < 0) {
            return res.status(400).json({
                success: false,
                message: "المبلغ يجب أن يكون أكبر من أو يساوي صفر",
            });
        }

        // Update fields
        if (category) cost.category = category;
        if (subcategory !== undefined) cost.subcategory = subcategory;
        if (description) cost.description = description;
        if (amount !== undefined) cost.amount = amount;
        
        // Validation: paidAmount should not exceed amount
        if (paidAmount !== undefined) {
            const currentAmount = amount !== undefined ? amount : cost.amount;
            if (paidAmount > currentAmount) {
                return res.status(400).json({
                    success: false,
                    message: "المبلغ المدفوع لا يمكن أن يتجاوز المبلغ الكلي",
                });
            }
            cost.paidAmount = paidAmount;
        }
        
        if (currency) cost.currency = currency;
        if (date) cost.date = date;
        if (dueDate !== undefined) cost.dueDate = dueDate;
        if (paymentMethod) cost.paymentMethod = paymentMethod;
        if (receipt !== undefined) cost.receipt = receipt;
        if (vendor !== undefined) cost.vendor = vendor;
        if (vendorContact !== undefined) cost.vendorContact = vendorContact;
        if (isRecurring !== undefined) cost.isRecurring = isRecurring;
        if (recurringPeriod !== undefined) cost.recurringPeriod = recurringPeriod;
        if (tags) cost.tags = tags;
        if (notes !== undefined) cost.notes = notes;

// Recalculate next due date if recurring settings changed
        if (cost.isRecurring && cost.recurringPeriod) {
            cost.calculateNextDueDate();
        }

        // Save to trigger pre-save hook for automatic status calculation
        await cost.save();

        // Fire-and-forget Atlas write
        writeToAtlas('costs', 'upsert', cost.toObject ? cost.toObject() : cost, { _id: cost._id });

        // Prepare minimal response data
        const responseData = {
            _id: cost._id,
            category: cost.category,
            description: cost.description,
            amount: cost.amount,
            paidAmount: cost.paidAmount,
            currency: cost.currency,
            date: cost.date,
            status: cost.status,
            updatedAt: cost.updatedAt,
        };

        if (req.io) {
            try { req.io.notifyCostUpdate("updated", cost, req.user.organization); } catch (e) {}
        }

        // Return response IMMEDIATELY
        res.json({
            success: true,
            message: "تم تحديث التكلفة بنجاح",
            data: responseData,
        });

        // All background work in setImmediate - non-blocking
        setImmediate(async () => {
            try {
                await cost.populate("category", "name icon color");
                await cost.populate("createdBy", "name");
                await cost.populate("approvedBy", "name");
            } catch (bgError) {
                Logger.error('Background tasks failed for updateCost:', bgError);
            }
        });
    } catch (error) {
        // Handle validation errors from Mongoose
        if (error.name === 'ValidationError') {
            const messages = Object.values(error.errors).map(err => err.message);
            return res.status(400).json({
                success: false,
                message: messages.join(', '),
            });
        }

        res.status(500).json({
            success: false,
            message: "خطأ في تحديث التكلفة",
            error: error.message,
        });
    }
};

// @desc    Approve cost
// @route   PUT /api/costs/:id/approve
// @access  Private (Admin only)
export const approveCost = async (req, res) => {
    try {
        const cost = await Cost.findOne({
            _id: req.params.id,
            organization: req.user.organization,
        });

        if (!cost) {
            return res.status(404).json({
                success: false,
                message: "التكلفة غير موجودة",
            });
        }

        cost.approvedBy = req.user._id;
        cost.approvedAt = new Date();
        cost.status = "paid";

        await cost.save();

        // Fire-and-forget Atlas write
        writeToAtlas('costs', 'upsert', cost.toObject ? cost.toObject() : cost, { _id: cost._id });

        // Prepare minimal response data
        const responseData = {
            _id: cost._id,
            status: cost.status,
            approvedBy: cost.approvedBy,
            approvedAt: cost.approvedAt,
            updatedAt: cost.updatedAt,
        };

        if (req.io) {
            try { req.io.notifyCostUpdate("updated", cost, req.user.organization); } catch (e) {}
        }

        // Return response IMMEDIATELY
        res.json({
            success: true,
            message: "تم اعتماد التكلفة بنجاح",
            data: responseData,
        });

        // All background work in setImmediate - non-blocking
        setImmediate(async () => {
            try {
                await cost.populate(["createdBy", "approvedBy"], "name");
            } catch (bgError) {
                Logger.error('Background tasks failed for approveCost:', bgError);
            }
        });
    } catch (error) {
        res.status(500).json({
            success: false,
            message: "خطأ في اعتماد التكلفة",
            error: error.message,
        });
    }
};

// @desc    Delete cost
// @route   DELETE /api/costs/:id
// @access  Private
export const deleteCost = async (req, res) => {
    try {
        const cost = await Cost.findOne({
            _id: req.params.id,
            organization: req.user.organization,
        });
        
        if (!cost) {
            return res.status(404).json({
                success: false,
                message: "التكلفة غير موجودة",
            });
        }
        
        // Only allow deletion if cost is not fully paid
        if (cost.status === "paid") {
            return res.status(400).json({
                success: false,
                message: "لا يمكن حذف تكلفة مدفوعة بالكامل",
            });
        }

        const costId = cost._id;
        // Tombstone FIRST (before delete): crash after this point still converges
        // to deleted via polling instead of resurrecting.
        try { await createTombstone('costs', costId, cost.organization || req.user.organization, req.user._id); } catch (e) {}
        await cost.deleteOne();

        // Fire-and-forget Atlas write for delete
        writeToAtlas('costs', 'delete', null, { _id: costId });

        // Tombstone لمنع إحياء التكلفة المحذوفة على الأجهزة الأخرى
        try { await createTombstone('costs', costId, cost.organization || req.user.organization, req.user._id); } catch (e) {}

        if (req.io) {
            try { req.io.notifyCostUpdate("deleted", { _id: req.params.id }, req.user.organization); } catch (e) {}
        }

        // Return response IMMEDIATELY
        res.json({
            success: true,
            message: "تم حذف التكلفة بن成功",
        });

        // All background work in setImmediate - non-blocking
        setImmediate(async () => {
            try {
            } catch (bgError) {
                Logger.error('Background tasks failed for deleteCost:', bgError);
            }
        });
    } catch (error) {
        res.status(500).json({
            success: false,
            message: "خطأ في حذف التكلفة",
            error: error.message,
        });
    }
};

// @desc    Add payment to cost
// @route   POST /api/costs/:id/payment
// @access  Private
export const addCostPayment = async (req, res) => {
    try {
        const { paymentAmount, paymentMethod = "cash", reference } = req.body;

        // Validation: Payment amount is required and must be positive (Requirements 2.5)
        if (!paymentAmount || paymentAmount <= 0) {
            return res.status(400).json({
                success: false,
                message: "المبلغ المدفوع مطلوب ويجب أن يكون أكبر من صفر",
            });
        }

        const cost = await Cost.findOne({
            _id: req.params.id,
            organization: req.user.organization,
        });

        if (!cost) {
            return res.status(404).json({
                success: false,
                message: "التكلفة غير موجودة",
            });
        }

        // Validation: Payment amount should not exceed remaining amount (Requirements 2.5)
        if (paymentAmount > cost.remainingAmount) {
            return res.status(400).json({
                success: false,
                message: `المبلغ المدفوع (${paymentAmount}) أكبر من المبلغ المتبقي (${cost.remainingAmount})`,
            });
        }

        // Validation: Payment method must be valid
        const validPaymentMethods = ['cash', 'card', 'transfer', 'check'];
        if (!validPaymentMethods.includes(paymentMethod)) {
            return res.status(400).json({
                success: false,
                message: "طريقة الدفع غير صالحة",
            });
        }

// Add payment using the method from the model
        // This will automatically update paidAmount, remainingAmount, and status
        // Pass user ID and reference as notes
        await cost.addPayment(
            paymentAmount, 
            paymentMethod, 
            req.user._id,
            reference || null
        );

        // Fire-and-forget Atlas write
        writeToAtlas('costs', 'upsert', cost.toObject ? cost.toObject() : cost, { _id: cost._id });

        // Prepare minimal response data
        const responseData = {
            _id: cost._id,
            paidAmount: cost.paidAmount,
            remainingAmount: cost.remainingAmount,
            status: cost.status,
            updatedAt: cost.updatedAt,
        };

        if (req.io) {
            try { req.io.notifyCostUpdate("updated", cost, req.user.organization); } catch (e) {}
        }

        // Return response IMMEDIATELY
        res.json({
            success: true,
            message: "تم إضافة الدفعة بنجاح",
            data: responseData,
        });

        // All background work in setImmediate - non-blocking
        setImmediate(async () => {
            try {
                await cost.populate("category", "name icon color");
                await cost.populate("createdBy", "name");
                await cost.populate("amountHistory.addedBy", "name");
                await cost.populate("paymentHistory.paidBy", "name");
            } catch (bgError) {
                Logger.error('Background tasks failed for addCostPayment:', bgError);
            }
        });
    } catch (error) {
        // Handle specific errors from addPayment method
        if (error.message.includes('Payment amount') || error.message.includes('remaining amount')) {
            return res.status(400).json({
                success: false,
                message: error.message,
            });
        }

        res.status(500).json({
            success: false,
            message: "خطأ في إضافة الدفعة",
            error: error.message,
        });
    }
};

// @desc    Increase cost amount
// @route   POST /api/costs/:id/increase
// @access  Private
export const increaseCostAmount = async (req, res) => {
    try {
        const { additionalAmount, reason } = req.body;

        // Validation
        if (!additionalAmount || additionalAmount <= 0) {
            return res.status(400).json({
                success: false,
                message: "المبلغ الإضافي مطلوب ويجب أن يكون أكبر من صفر",
            });
        }

        const cost = await Cost.findOne({
            _id: req.params.id,
            organization: req.user.organization,
        });

        if (!cost) {
            return res.status(404).json({
                success: false,
                message: "التكلفة غير موجودة",
            });
        }

// Increase amount using the method from the model
        await cost.increaseAmount(
            additionalAmount,
            req.user._id,
            reason || null
        );

        // Fire-and-forget Atlas write
        writeToAtlas('costs', 'upsert', cost.toObject ? cost.toObject() : cost, { _id: cost._id });

        // Prepare minimal response data
        const responseData = {
            _id: cost._id,
            amount: cost.amount,
            amountHistory: cost.amountHistory,
            updatedAt: cost.updatedAt,
        };

        if (req.io) {
            try { req.io.notifyCostUpdate("updated", cost, req.user.organization); } catch (e) {}
        }

        // Return response IMMEDIATELY
        res.json({
            success: true,
            message: "تم زيادة المبلغ بن成功",
            data: responseData,
        });

        // All background work in setImmediate - non-blocking
        setImmediate(async () => {
            try {
                await cost.populate("category", "name icon color");
                await cost.populate("createdBy", "name");
                await cost.populate("amountHistory.addedBy", "name");
                await cost.populate("paymentHistory.paidBy", "name");
            } catch (bgError) {
                Logger.error('Background tasks failed for increaseCostAmount:', bgError);
            }
        });
    } catch (error) {
        if (error.message.includes('Additional amount')) {
            return res.status(400).json({
                success: false,
                message: error.message,
            });
        }

        res.status(500).json({
            success: false,
            message: "خطأ في زيادة المبلغ",
            error: error.message,
        });
    }
};

// @desc    Get costs summary
// @route   GET /api/costs/summary
// @access  Private
export const getCostsSummary = async (req, res) => {
    try {
        const { period = "month" } = req.query;

        // حدود بتوقيت المنشأة (DST-safe) — موحدة مع باقي التقارير ($gte/$lte).
        // الأسبوع يبدأ السبت كالتطبيق (لا الأحد الافتراضي).
        const { dayBoundsInTz, monthBoundsInTz, wallParts, wallDayStartUtc, orgTzFromReq } = await import("../utils/tzDay.js");
        const tz = await orgTzFromReq(req);
        const p2 = (n) => String(n).padStart(2, '0');
        const DB = (y, m, d) => dayBoundsInTz(`${y}-${p2(m)}-${p2(d)}`, tz);
        const w = wallParts(new Date(), tz);
        let startDate, endDate;

        switch (period) {
            case "today": {
                const b = DB(w.y, w.m, w.d);
                startDate = b.start; endDate = b.end;
                break;
            }
            case "week": {
                const dow = new Date(Date.UTC(w.y, w.m - 1, w.d, 12)).getUTCDay(); // 0=Sun..6=Sat
                const back = (dow + 1) % 7; // أيام منذ السبت
                const wsT = new Date(Date.UTC(w.y, w.m - 1, w.d, 12) - back * 86400000);
                const weT = new Date(Date.UTC(w.y, w.m - 1, w.d, 12) + (6 - back) * 86400000);
                startDate = DB(wsT.getUTCFullYear(), wsT.getUTCMonth() + 1, wsT.getUTCDate()).start;
                endDate = DB(weT.getUTCFullYear(), weT.getUTCMonth() + 1, weT.getUTCDate()).end;
                break;
            }
            case "month": {
                const b = monthBoundsInTz(`${w.y}-${p2(w.m)}`, tz);
                startDate = b.start; endDate = b.end;
                break;
            }
            case "year": {
                const s = wallDayStartUtc(w.y, 1, 1, tz);
                const e = wallDayStartUtc(w.y + 1, 1, 1, tz);
                startDate = s; endDate = new Date(e.getTime() - 1);
                break;
            }
            default: {
                const b = monthBoundsInTz(`${w.y}-${p2(w.m)}`, tz);
                startDate = b.start; endDate = b.end;
            }
        }

        // Organization matching unified for $match (no auto-cast there unlike find/count)
        const orgMatch = organizationFilter(req.user);

        const summary = await Cost.aggregate([
            {
                $match: {
                    date: { $gte: startDate, $lte: endDate },
                    ...orgMatch,
                },
            },
            {
                $group: {
                    _id: "$category",
                    totalAmount: { $sum: "$amount" },
                    count: { $sum: 1 },
                    avgAmount: { $avg: "$amount" },
                },
            },
            {
                $sort: { totalAmount: -1 },
            },
        ]);

        const totalCosts = await Cost.aggregate([
            {
                $match: {
                    date: { $gte: startDate, $lte: endDate },
                    ...orgMatch,
                },
            },
            {
                $group: {
                    _id: null,
                    total: { $sum: "$amount" },
                    count: { $sum: 1 },
                },
            },
        ]);

        const pendingCosts = await Cost.countDocuments({
            status: "pending",
            date: { $gte: startDate, $lt: endDate },
            ...orgMatch,
        });

        const overdueCosts = await Cost.countDocuments({
            status: "overdue",
            date: { $gte: startDate, $lt: endDate },
            ...orgMatch,
        });

        res.json({
            success: true,
            data: {
                period,
                summary,
                totals: {
                    amount: totalCosts[0]?.total || 0,
                    count: totalCosts[0]?.count || 0,
                    pending: pendingCosts,
                    overdue: overdueCosts,
                },
            },
        });
    } catch (error) {
        res.status(500).json({
            success: false,
            message: "خطأ في جلب ملخص التكاليف",
            error: error.message,
        });
    }
};

// @desc    Get recurring costs
// @route   GET /api/costs/recurring
// @access  Private
export const getRecurringCosts = async (req, res) => {
    try {
        const costs = await Cost.find({
            isRecurring: true,
            organization: req.user.organization,
        })
            .populate("createdBy", "name")
            .sort({ nextDueDate: 1 });

        res.json({
            success: true,
            count: costs.length,
            data: costs,
        });
    } catch (error) {
        res.status(500).json({
            success: false,
            message: "خطأ في جلب التكاليف المتكررة",
            error: error.message,
        });
    }
};
