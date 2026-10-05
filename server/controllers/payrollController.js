import Payroll from '../models/Payroll.js';
import Employee from '../models/Employee.js';
import Attendance from '../models/Attendance.js';
import Advance from '../models/Advance.js';
import Payment from '../models/Payment.js';
import Deduction from '../models/Deduction.js';
import Bonus from '../models/Bonus.js';
import mongoose from 'mongoose';
import { createTombstone } from '../utils/tombstoneHelper.js';
import { startOfMonth, endOfMonth, format, getDaysInMonth } from 'date-fns';
import { dailyRateOf, countWorkedDays, overtimeRateOf, advanceInstallment, isAdvanceDisbursed, validatePayAmount } from '../utils/payrollMath.js';

// Helper: Calculate payroll
const calculatePayroll = async (employee, month, year, organizationId) => {
  const monthStr = `${year}-${month.toString().padStart(2, '0')}`;
  // حدود الشهر بتوقيت المنشأة (DST-safe)
  const { monthBoundsInTz, orgTzById } = await import('../utils/tzDay.js');
  const tz = await orgTzById(organizationId);
  const mb = monthBoundsInTz(monthStr, tz);
  const startDate = (mb && mb.start) || new Date(year, month - 1, 1);
  const endDate = (mb && mb.end) || endOfMonth(startDate);
  
  // جلب الحضور
  const attendance = await Attendance.find({
    employeeId: employee._id,
    organizationId,
    date: { $gte: startDate, $lte: endDate }
  }).sort({ date: 1 });
  
  // حساب ملخص الحضور
  const attendanceSummary = {
    totalDays: attendance.length,
    workingDays: attendance.filter(a => a.status !== 'weekly_off').length,
    present: attendance.filter(a => a.status === 'present' || a.status === 'late').length,
    absent: attendance.filter(a => a.status === 'absent').length,
    absenceExcused: attendance.filter(a => a.status === 'absent' && a.excused).length,
    absenceUnexcused: attendance.filter(a => a.status === 'absent' && !a.excused).length,
    late: attendance.filter(a => a.status === 'late').length,
    lateExcused: attendance.filter(a => a.status === 'late' && a.excused).length,
    lateUnexcused: attendance.filter(a => a.status === 'late' && !a.excused).length,
    leaves: attendance.filter(a => a.status === 'leave').length,
    halfDays: attendance.filter(a => a.status === 'half_day').length,
    totalHours: attendance.reduce((sum, a) => sum + (a.details?.totalHours || 0), 0),
    regularHours: attendance.reduce((sum, a) => sum + (a.details?.regularHours || 0), 0),
    overtimeHours: attendance.reduce((sum, a) => sum + (a.details?.overtimeHours || 0), 0)
  };
  
  // حساب الراتب الأساسي — القاعدة المعتمدة: يومي/نصف يوم يُحتسب، والشهري كامل
  // مع خصم الغياب لاحقاً بسعر (الشهري ÷ 30)
  let basicAmount = 0;
  let basicCalculation = '';
  let daysWorked = countWorkedDays({ present: attendanceSummary.present, late: 0, halfDay: attendanceSummary.halfDays });
  // ملاحظة: attendanceSummary.present يشمل المتأخر أصلاً (present+late)
  
  if (employee.employment.type === 'monthly') {
    basicAmount = employee.compensation.monthly || 0;
    basicCalculation = `${basicAmount} جنيه شهري`;
  } else if (employee.employment.type === 'daily') {
    const dailyRate = employee.compensation.daily || 0;
    basicAmount = dailyRate * daysWorked;
    basicCalculation = `${daysWorked} يوم × ${dailyRate} جنيه`;
  } else if (employee.employment.type === 'hourly') {
    const hourlyRate = employee.compensation.hourly || 0;
    basicAmount = hourlyRate * attendanceSummary.regularHours;
    basicCalculation = `${attendanceSummary.regularHours} ساعة × ${hourlyRate} جنيه`;
  }
  
  // البدلات
  const allowances = [];
  let allowancesTotal = 0;
  
  if (employee.compensation.allowances) {
    if (employee.compensation.allowances.transport) {
      allowances.push({
        type: 'transport',
        name: 'بدل مواصلات',
        amount: employee.compensation.allowances.transport,
        reason: 'بدل ثابت شهري',
        isFixed: true
      });
      allowancesTotal += employee.compensation.allowances.transport;
    }
    
    if (employee.compensation.allowances.food) {
      allowances.push({
        type: 'food',
        name: 'بدل طعام',
        amount: employee.compensation.allowances.food,
        reason: 'بدل ثابت شهري',
        isFixed: true
      });
      allowancesTotal += employee.compensation.allowances.food;
    }
    
    if (employee.compensation.allowances.housing) {
      allowances.push({
        type: 'housing',
        name: 'بدل سكن',
        amount: employee.compensation.allowances.housing,
        reason: 'بدل ثابت شهري',
        isFixed: true
      });
      allowancesTotal += employee.compensation.allowances.housing;
    }
  }
  
  // الساعات الإضافية
  let overtimeAmount = 0;
  let overtimeRate = 0;
  const overtimeDetails = [];
  
  if (attendanceSummary.overtimeHours > 0) {
    // القاعدة المعتمدة: السعر الثابت أولاً ثم المشتق
    overtimeRate = overtimeRateOf(employee.compensation, employee.employment.type);
    
    overtimeAmount = overtimeRate * attendanceSummary.overtimeHours;
    
    // تفاصيل الساعات الإضافية
    attendance.forEach(a => {
      if (a.details?.overtimeHours > 0) {
        overtimeDetails.push({
          date: a.date,
          hours: a.details.overtimeHours,
          amount: overtimeRate * a.details.overtimeHours,
          reason: a.reason || 'ساعات إضافية'
        });
      }
    });
  }
  
  // العمولة (سيتم حسابها من المبيعات لاحقاً)
  const commission = {
    enabled: employee.compensation.commission?.enabled || false,
    salesAmount: 0,
    rate: employee.compensation.commission?.rate || 0,
    amount: 0,
    calculation: '',
    reason: 'عمولة مبيعات شهرية',
    target: employee.compensation.commission?.target || 0,
    exceeded: false,
    exceedanceBonus: 0
  };
  
  // المكافآت (فارغة - سيتم إضافتها يدوياً)
  const bonuses = [];
  const bonusesTotal = 0;
  
  // البقشيش (فارغ - سيتم إضافته يدوياً)
  const tips = {
    amount: 0,
    reason: '',
    distributionMethod: 'individual'
  };
  
  // إجمالي المستحقات
  const earningsTotal = basicAmount + allowancesTotal + overtimeAmount + 
                        commission.amount + bonusesTotal + tips.amount;
  
  // الخصومات
  
  // التأمينات (11% من الأساسي)
  const insuranceRate = 11;
  const insuranceAmount = (basicAmount * insuranceRate) / 100;
  
  // الضرائب (2.5% من الإجمالي)
  const taxRate = 2.5;
  const taxAmount = (earningsTotal * taxRate) / 100;
  
  // خصم الغياب
  const absenceDeductions = [];
  let absenceTotal = 0;
  
  attendance.forEach(a => {
    if (a.status === 'absent' && !a.excused) {
      // القاعدة المعتمدة: الأجر اليومي = الشهري ÷ 30
      const dailyRate = employee.employment.type === 'daily'
        ? employee.compensation.daily
        : dailyRateOf(employee.compensation, employee.employment.type);

      absenceDeductions.push({
        date: a.date,
        day: a.day,
        amount: dailyRate,
        reason: a.reason || 'غياب بدون عذر',
        excused: false
      });
      absenceTotal += dailyRate;
    }
    if (a.status === 'half_day' && !a.excused) {
      const dailyRate = employee.employment.type === 'daily'
        ? employee.compensation.daily
        : dailyRateOf(employee.compensation, employee.employment.type);
      const halfAmount = dailyRate / 2;
      absenceDeductions.push({
        date: a.date,
        day: a.day,
        amount: halfAmount,
        reason: a.reason || 'نصف يوم غياب',
        excused: false
      });
      absenceTotal += halfAmount;
    }
  });
  
  // خصم التأخير
  const lateDeductions = [];
  let lateTotal = 0;
  
  attendance.forEach(a => {
    if (a.status === 'late' && !a.excused && a.details?.lateMinutes > 0) {
      const dailyRate = employee.employment.type === 'daily'
        ? employee.compensation.daily
        : dailyRateOf(employee.compensation, employee.employment.type);
      
      // خصم حسب الدقائق (كل 60 دقيقة = يوم)
      const deductionAmount = (dailyRate / 480) * a.details.lateMinutes; // 480 دقيقة = 8 ساعات
      
      lateDeductions.push({
        date: a.date,
        minutes: a.details.lateMinutes,
        amount: deductionAmount,
        reason: `تأخير ${a.details.lateMinutes} دقيقة`,
        excused: false
      });
      lateTotal += deductionAmount;
    }
  });
  
  // السلف - مع منطق الترحيل — القاعدة المعتمدة: أقساط المصروفة فعلاً فقط
  const activeAdvances = await Advance.find({
    employeeId: employee._id,
    organizationId,
    status: 'paid',
    'repayment.remainingAmount': { $gt: 0 }
  });
  
  // جلب المبلغ المرحل من الشهر السابق
  const previousMonth = new Date(year, month - 2, 1); // الشهر السابق
  const previousMonthStr = format(previousMonth, 'yyyy-MM');
  const previousPayroll = await Payroll.findOne({
    employeeId: employee._id,
    organizationId,
    month: previousMonthStr,
    year: previousMonth.getFullYear()
  });
  
  let carriedForwardFromPrevious = 0;
  const carriedForwardAdvances = [];
  const carriedForwardDeductions = [];
  
  if (previousPayroll && previousPayroll.summary.carriedForwardToNext > 0) {
    carriedForwardFromPrevious = previousPayroll.summary.carriedForwardToNext;
    
    // جلب تفاصيل الترحيل من الشهر السابق
    if (previousPayroll.summary.carryforwardDetails) {
      if (previousPayroll.summary.carryforwardDetails.advances) {
        carriedForwardAdvances.push(...previousPayroll.summary.carryforwardDetails.advances);
      }
      if (previousPayroll.summary.carryforwardDetails.deductions) {
        carriedForwardDeductions.push(...previousPayroll.summary.carryforwardDetails.deductions);
      }
    }
  }
  
  const advanceDeductions = [];
  let advancesTotal = 0;
  
  activeAdvances.forEach(adv => {
    const deductionAmount = advanceInstallment(adv);
    
    advanceDeductions.push({
      advanceId: adv._id,
      originalAmount: adv.amount,
      installmentNumber: adv.repayment.deductions.length + 1,
      totalInstallments: adv.repayment.installments,
      amount: deductionAmount,
      remainingAfter: adv.repayment.remainingAmount - deductionAmount,
      reason: `${adv.reason} - قسط ${adv.repayment.deductions.length + 1} من ${adv.repayment.installments}`,
      requestDate: adv.requestDate
    });
    
    advancesTotal += deductionAmount;
  });
  
  // إضافة السلف المرحلة من الشهر السابق
  carriedForwardAdvances.forEach(cfa => {
    if (cfa.remainingToCarryforward > 0) {
      advanceDeductions.push({
        advanceId: cfa.advanceId,
        originalAmount: cfa.originalAmount,
        amount: cfa.remainingToCarryforward,
        remainingAfter: 0,
        reason: `${cfa.reason} (مرحل من الشهر السابق)`,
        isCarriedForward: true
      });
      advancesTotal += cfa.remainingToCarryforward;
    }
  });
  
  // الجزاءات (فارغة - سيتم إضافتها يدوياً)
  const penalties = [];
  const penaltiesTotal = 0;
  
  // خصومات أخرى - مع إضافة المرحل من الشهر السابق
  const otherDeductions = [];
  let otherTotal = 0;
  
  carriedForwardDeductions.forEach(cfd => {
    if (cfd.remainingToCarryforward > 0) {
      otherDeductions.push({
        type: cfd.type,
        amount: cfd.remainingToCarryforward,
        reason: `${cfd.reason} (مرحل من الشهر السابق)`,
        isCarriedForward: true
      });
      otherTotal += cfd.remainingToCarryforward;
    }
  });
  
  // إجمالي الخصومات قبل تطبيق منطق الترحيل
  const totalDeductionsBeforeCarryforward = insuranceAmount + taxAmount + absenceTotal + 
                          lateTotal + advancesTotal + penaltiesTotal + otherTotal;
  
  // حساب الراتب الإجمالي
  const grossSalary = earningsTotal;
  
  // منطق الترحيل: إذا كانت الخصومات أكبر من الراتب الإجمالي
  let actualDeductionsTotal = totalDeductionsBeforeCarryforward;
  let carriedForwardToNext = 0;
  const carryforwardDetails = {
    advances: [],
    deductions: []
  };
  
  if (totalDeductionsBeforeCarryforward > grossSalary) {
    // الخصومات أكبر من الراتب - نحتاج للترحيل
    let remainingToDeduct = grossSalary;
    actualDeductionsTotal = 0;
    
    // أولوية الخصم: التأمينات والضرائب أولاً (إلزامية)
    const mandatoryDeductions = insuranceAmount + taxAmount;
    if (remainingToDeduct >= mandatoryDeductions) {
      actualDeductionsTotal += mandatoryDeductions;
      remainingToDeduct -= mandatoryDeductions;
    } else {
      // حتى الخصومات الإلزامية لا يمكن خصمها بالكامل
      actualDeductionsTotal = remainingToDeduct;
      remainingToDeduct = 0;
      
      // ترحيل الباقي من الخصومات الإلزامية
      const remainingMandatory = mandatoryDeductions - actualDeductionsTotal;
      carriedForwardToNext += remainingMandatory;
      carryforwardDetails.deductions.push({
        type: 'mandatory',
        originalAmount: mandatoryDeductions,
        deductedThisMonth: actualDeductionsTotal,
        remainingToCarryforward: remainingMandatory,
        reason: 'تأمينات وضرائب'
      });
    }
    
    // ثانياً: خصم الغياب والتأخير
    if (remainingToDeduct > 0) {
      const attendanceDeductions = absenceTotal + lateTotal;
      if (remainingToDeduct >= attendanceDeductions) {
        actualDeductionsTotal += attendanceDeductions;
        remainingToDeduct -= attendanceDeductions;
      } else {
        actualDeductionsTotal += remainingToDeduct;
        const remainingAttendance = attendanceDeductions - remainingToDeduct;
        carriedForwardToNext += remainingAttendance;
        carryforwardDetails.deductions.push({
          type: 'attendance',
          originalAmount: attendanceDeductions,
          deductedThisMonth: remainingToDeduct,
          remainingToCarryforward: remainingAttendance,
          reason: 'خصومات الغياب والتأخير'
        });
        remainingToDeduct = 0;
      }
    } else if (absenceTotal + lateTotal > 0) {
      // لا يوجد مبلغ متبقي للخصم
      carriedForwardToNext += absenceTotal + lateTotal;
      carryforwardDetails.deductions.push({
        type: 'attendance',
        originalAmount: absenceTotal + lateTotal,
        deductedThisMonth: 0,
        remainingToCarryforward: absenceTotal + lateTotal,
        reason: 'خصومات الغياب والتأخير'
      });
    }
    
    // ثالثاً: السلف
    if (remainingToDeduct > 0 && advancesTotal > 0) {
      if (remainingToDeduct >= advancesTotal) {
        actualDeductionsTotal += advancesTotal;
        remainingToDeduct -= advancesTotal;
      } else {
        // خصم جزئي من السلف
        actualDeductionsTotal += remainingToDeduct;
        const remainingAdvances = advancesTotal - remainingToDeduct;
        carriedForwardToNext += remainingAdvances;
        
        // توزيع المبلغ المتبقي على السلف بالتناسب
        advanceDeductions.forEach(adv => {
          const proportion = adv.amount / advancesTotal;
          const deductedAmount = remainingToDeduct * proportion;
          const remainingAmount = adv.amount - deductedAmount;
          
          if (remainingAmount > 0) {
            carryforwardDetails.advances.push({
              advanceId: adv.advanceId,
              originalAmount: adv.amount,
              deductedThisMonth: deductedAmount,
              remainingToCarryforward: remainingAmount,
              reason: adv.reason
            });
          }
        });
        
        remainingToDeduct = 0;
      }
    } else if (advancesTotal > 0) {
      // لا يوجد مبلغ متبقي - ترحيل كل السلف
      carriedForwardToNext += advancesTotal;
      advanceDeductions.forEach(adv => {
        carryforwardDetails.advances.push({
          advanceId: adv.advanceId,
          originalAmount: adv.amount,
          deductedThisMonth: 0,
          remainingToCarryforward: adv.amount,
          reason: adv.reason
        });
      });
    }
    
    // رابعاً: الجزاءات والخصومات الأخرى
    if (remainingToDeduct > 0 && (penaltiesTotal + otherTotal) > 0) {
      const otherTotal2 = penaltiesTotal + otherTotal;
      if (remainingToDeduct >= otherTotal2) {
        actualDeductionsTotal += otherTotal2;
        remainingToDeduct -= otherTotal2;
      } else {
        actualDeductionsTotal += remainingToDeduct;
        const remainingOther = otherTotal2 - remainingToDeduct;
        carriedForwardToNext += remainingOther;
        carryforwardDetails.deductions.push({
          type: 'other',
          originalAmount: otherTotal2,
          deductedThisMonth: remainingToDeduct,
          remainingToCarryforward: remainingOther,
          reason: 'جزاءات وخصومات أخرى'
        });
        remainingToDeduct = 0;
      }
    } else if ((penaltiesTotal + otherTotal) > 0) {
      carriedForwardToNext += penaltiesTotal + otherTotal;
      carryforwardDetails.deductions.push({
        type: 'other',
        originalAmount: penaltiesTotal + otherTotal,
        deductedThisMonth: 0,
        remainingToCarryforward: penaltiesTotal + otherTotal,
        reason: 'جزاءات وخصومات أخرى'
      });
    }
  }
  
  // الملخص
  const netSalary = grossSalary - actualDeductionsTotal;
  
  return {
    employeeSnapshot: {
      type: employee.employment.type,
      dailyRate: employee.compensation.daily,
      hourlyRate: employee.compensation.hourly,
      monthlyRate: employee.compensation.monthly,
      department: employee.employment.department,
      position: employee.employment.position
    },
    attendance: {
      ...attendanceSummary,
      dailyRecords: attendance.map(a => ({
        date: a.date,
        day: a.day,
        status: a.status,
        checkIn: a.checkIn ? format(a.checkIn, 'HH:mm') : null,
        checkOut: a.checkOut ? format(a.checkOut, 'HH:mm') : null,
        hours: a.details?.totalHours || 0,
        overtime: a.details?.overtimeHours || 0,
        lateMinutes: a.details?.lateMinutes || 0,
        reason: a.reason,
        excused: a.excused,
        notes: a.notes,
        dailySalary: a.details?.dailySalary || 0,
        overtimePay: a.details?.overtimePay || 0,
        totalPay: a.details?.totalPay || 0
      }))
    },
    earnings: {
      basic: {
        amount: basicAmount,
        calculation: basicCalculation,
        days: daysWorked,
        rate: employee.employment.type === 'daily' ? employee.compensation.daily : 
              employee.employment.type === 'hourly' ? employee.compensation.hourly :
              employee.compensation.monthly
      },
      allowances,
      allowancesTotal,
      overtime: {
        hours: attendanceSummary.overtimeHours,
        rate: overtimeRate,
        amount: overtimeAmount,
        calculation: `${attendanceSummary.overtimeHours} ساعة × ${overtimeRate.toFixed(2)} جنيه`,
        reason: 'ساعات إضافية معتمدة',
        details: overtimeDetails
      },
      commission,
      bonuses,
      bonusesTotal,
      tips,
      total: earningsTotal
    },
    deductions: {
      insurance: {
        rate: insuranceRate,
        baseAmount: basicAmount,
        amount: insuranceAmount,
        calculation: `${basicAmount} × ${insuranceRate}%`,
        reason: 'تأمينات اجتماعية إلزامية',
        mandatory: true
      },
      tax: {
        taxableAmount: earningsTotal,
        rate: taxRate,
        amount: taxAmount,
        calculation: `${earningsTotal.toFixed(2)} × ${taxRate}%`,
        reason: 'ضريبة دخل',
        mandatory: true
      },
      absence: absenceDeductions,
      absenceTotal,
      late: lateDeductions,
      lateTotal,
      advances: advanceDeductions,
      advancesTotal,
      penalties,
      penaltiesTotal,
      other: otherDeductions,
      otherTotal,
      total: actualDeductionsTotal
    },
    summary: {
      grossSalary,
      totalDeductions: actualDeductionsTotal,
      netSalary,
      paidAmount: 0,
      unpaidBalance: netSalary,
      carriedForwardFromPrevious,
      carriedForwardToNext,
      carryforwardDetails,
      carriedForward: carriedForwardToNext
    }
  };
};

// Get all payrolls
export const getPayrolls = async (req, res) => {
  try {
    const { month, year, employeeId, status } = req.query;
    
    const query = { organizationId: req.user.organization };
    
    if (month) query.month = month;
    if (year) query.year = parseInt(year);
    if (employeeId) query.employeeId = employeeId;
    if (status) query.status = status;
    
    const payrolls = await Payroll.find(query)
      .populate('employeeId', 'personalInfo.name employment')
      .populate('workflow.createdBy', 'username')
      .populate('workflow.approvedBy', 'username')
      .populate('workflow.paidBy', 'username')
      .sort({ year: -1, month: -1, employeeName: 1 });
    
    res.json({ success: true, data: payrolls });
  } catch (error) {
    res.status(500).json({ success: false, error: error.message });
  }
};

// Get payroll by ID
export const getPayrollById = async (req, res) => {
  try {
    const payroll = await Payroll.findOne({
      _id: req.params.id,
      organizationId: req.user.organization
    })
      .populate('employeeId')
      .populate('workflow.createdBy', 'username')
      .populate('workflow.approvedBy', 'username')
      .populate('workflow.paidBy', 'username')
      .populate('revisions.editedBy', 'username');
    
    if (!payroll) {
      return res.status(404).json({ success: false, error: 'كشف الراتب غير موجود' });
    }
    
    res.json({ success: true, data: payroll });
  } catch (error) {
    res.status(500).json({ success: false, error: error.message });
  }
};

// Create/Generate payroll
export const generatePayroll = async (req, res) => {
  try {
    const { employeeId, month, year } = req.body;
    
    // التحقق من وجود الموظف
    const employee = await Employee.findOne({
      _id: employeeId,
      organizationId: req.user.organization
    });
    
    if (!employee) {
      return res.status(404).json({ success: false, error: 'الموظف غير موجود' });
    }
    
    // التحقق من عدم وجود كشف راتب لنفس الشهر
    const existing = await Payroll.findOne({
      employeeId,
      month: `${year}-${month.toString().padStart(2, '0')}`,
      year,
      organizationId: req.user.organization
    });
    
    if (existing) {
      return res.status(400).json({ success: false, error: 'يوجد كشف راتب لهذا الشهر بالفعل' });
    }
    
    // حساب الراتب
    const payrollData = await calculatePayroll(
      employee,
      month,
      year,
      req.user.organization
    );
    
    // إنشاء كشف الراتب
    const payroll = new Payroll({
      employeeId,
      employeeName: employee.personalInfo.name,
      month: `${year}-${month.toString().padStart(2, '0')}`,
      year,
      ...payrollData,
      workflow: {
        createdAt: new Date(),
        createdBy: req.user._id
      },
      organizationId: req.user.organization
    });
    
    await payroll.save();
    
    res.status(201).json({
      success: true,
      message: 'تم إنشاء كشف الراتب بنجاح',
      data: payroll
    });
  } catch (error) {
    res.status(500).json({ success: false, error: error.message });
  }
};

// Bulk generate payrolls
export const bulkGeneratePayrolls = async (req, res) => {
  try {
    const { month, year, employeeIds } = req.body;
    
    const results = [];
    const errors = [];
    
    for (const employeeId of employeeIds) {
      try {
        const employee = await Employee.findOne({
          _id: employeeId,
          organizationId: req.user.organization,
          'employment.status': 'active'
        });
        
        if (!employee) {
          errors.push({ employeeId, error: 'الموظف غير موجود أو غير نشط' });
          continue;
        }
        
        // التحقق من عدم وجود كشف راتب
        const existing = await Payroll.findOne({
          employeeId,
          month: `${year}-${month.toString().padStart(2, '0')}`,
          year,
          organizationId: req.user.organization
        });
        
        if (existing) {
          errors.push({ employeeId, error: 'يوجد كشف راتب بالفعل' });
          continue;
        }
        
        // حساب وإنشاء كشف الراتب
        const payrollData = await calculatePayroll(
          employee,
          month,
          year,
          req.user.organization
        );
        
        const payroll = new Payroll({
          employeeId,
          employeeName: employee.personalInfo.name,
          month: `${year}-${month.toString().padStart(2, '0')}`,
          year,
          ...payrollData,
          workflow: {
            createdAt: new Date(),
            createdBy: req.user._id
          },
          organizationId: req.user.organization
        });
        
        await payroll.save();
        results.push(payroll);
        
      } catch (error) {
        errors.push({ employeeId, error: error.message });
      }
    }
    
    res.json({
      success: true,
      message: `تم إنشاء ${results.length} كشف راتب بنجاح`,
      data: {
        results,
        errors
      }
    });
  } catch (error) {
    res.status(500).json({ success: false, error: error.message });
  }
};

// Helper functions
function getNestedValue(obj, path) {
  return path.split('.').reduce((current, key) => current?.[key], obj);
}

function setNestedValue(obj, path, value) {
  const keys = path.split('.');
  const lastKey = keys.pop();
  const target = keys.reduce((current, key) => {
    if (!current[key]) current[key] = {};
    return current[key];
  }, obj);
  target[lastKey] = value;
}

function recalculatePayrollTotals(payroll) {
  // إعادة حساب إجمالي المستحقات
  payroll.earnings.allowancesTotal = payroll.earnings.allowances.reduce(
    (sum, a) => sum + a.amount, 0
  );

  payroll.earnings.bonusesTotal = payroll.earnings.bonuses.reduce(
    (sum, b) => sum + b.amount, 0
  );

  payroll.earnings.total =
    payroll.earnings.basic.amount +
    payroll.earnings.allowancesTotal +
    payroll.earnings.overtime.amount +
    payroll.earnings.commission.amount +
    payroll.earnings.bonusesTotal +
    payroll.earnings.tips.amount;

  // إعادة اشتقاق التأمين (11% من الأساسي) والضريبة (2.5% من الإجمالي)
  // حتى لا تبقى قيم قديمة بعد تعديل الأساسي
  payroll.deductions.insurance.amount = (payroll.earnings.basic.amount * 11) / 100;
  payroll.deductions.tax.amount = (payroll.earnings.total * 2.5) / 100;
  
  // إعادة حساب إجمالي الخصومات
  payroll.deductions.absenceTotal = payroll.deductions.absence.reduce(
    (sum, a) => sum + a.amount, 0
  );
  
  payroll.deductions.lateTotal = payroll.deductions.late.reduce(
    (sum, l) => sum + l.amount, 0
  );
  
  payroll.deductions.advancesTotal = payroll.deductions.advances.reduce(
    (sum, a) => sum + a.amount, 0
  );
  
  payroll.deductions.penaltiesTotal = payroll.deductions.penalties.reduce(
    (sum, p) => sum + p.amount, 0
  );
  
  payroll.deductions.otherTotal = payroll.deductions.other.reduce(
    (sum, o) => sum + o.amount, 0
  );
  
  payroll.deductions.total =
    payroll.deductions.insurance.amount +
    payroll.deductions.tax.amount +
    payroll.deductions.absenceTotal +
    payroll.deductions.lateTotal +
    payroll.deductions.advancesTotal +
    payroll.deductions.penaltiesTotal +
    payroll.deductions.otherTotal;
  
  // إعادة حساب الملخص
  payroll.summary.grossSalary = payroll.earnings.total;
  payroll.summary.totalDeductions = payroll.deductions.total;
  payroll.summary.netSalary = payroll.summary.grossSalary - payroll.summary.totalDeductions;
  payroll.summary.unpaidBalance = payroll.summary.netSalary - (payroll.summary.paidAmount || 0);
}

// Get payroll history for employee
export const getEmployeePayrollHistory = async (req, res) => {
  try {
    const { employeeId } = req.params;
    
    const payrolls = await Payroll.find({
      employeeId,
      organizationId: req.user.organization
    })
      .sort({ year: -1, month: -1 })
      .select('payrollId month year status summary attendance');
    
    // حساب الإحصائيات
    const stats = {
      totalPayrolls: payrolls.length,
      totalGross: payrolls.reduce((sum, p) => sum + (p.summary?.grossSalary || 0), 0),
      totalDeductions: payrolls.reduce((sum, p) => sum + (p.summary?.totalDeductions || 0), 0),
      totalNet: payrolls.reduce((sum, p) => sum + (p.summary?.netSalary || 0), 0),
      totalPaid: payrolls.reduce((sum, p) => sum + (p.summary?.paidAmount || 0), 0)
    };
    
    res.json({
      success: true,
      data: {
        payrolls,
        stats
      }
    });
  } catch (error) {
    res.status(500).json({ success: false, error: error.message });
  }
};


// Get comprehensive payroll summary for all employees (API endpoint)
export const getPayrollSummary = async (req, res) => {
  try {
    const { month, year } = req.query;
    const organizationId = req.user.organization;
    
    const data = await getPayrollSummaryData(organizationId, month, year);
    
    res.json({
      success: true,
      data
    });
  } catch (error) {
    console.error('Error in getPayrollSummary:', error);
    res.status(500).json({ success: false, error: error.message });
  }
};

// ✅ دالة مساعدة لحساب ملخص المرتبات - يمكن استخدامها من أي مكان
export const getPayrollSummaryData = async (organizationId, month, year) => {
  try {
    // Get all active employees
    const employees = await Employee.find({
      organizationId: organizationId,
      'employment.status': 'active'
    });
    
    if (!employees || employees.length === 0) {
      return {
        month: month || 'all',
        year: year || 'all',
        totalEmployees: 0,
        statistics: {
          totalGrossSalary: 0,
          totalDeductions: 0,
          totalNetSalary: 0,
          totalPaid: 0,
          totalUnpaid: 0,
          totalAdvances: 0,
          totalOtherDeductions: 0
        },
        employees: []
      };
    }
    
    // Calculate date range
    const { monthBoundsInTz, endOfTodayInTz, wallParts, orgTzFromReq } = await import("../utils/tzDay.js");
    const tz = await orgTzFromReq(req);
    const nowW = wallParts(new Date(), tz);
    const monthNum = month ? parseInt(month) : nowW.m;
    const yearNum = year ? parseInt(year) : nowW.y;
    const monthStr = `${yearNum}-${monthNum.toString().padStart(2, '0')}`;

    // حدود الشهر بتوقيت المنشأة (DST-safe) — لا منتصف ليل السيرفر
    const mb = monthBoundsInTz(monthStr, tz);
    const startDate = (mb && mb.start) || new Date(yearNum, monthNum - 1, 1, 0, 0, 0, 0);

    // Determine end date
    const isCurrentMonth = (nowW.m === monthNum && nowW.y === yearNum);
    const endDate = isCurrentMonth
      ? endOfTodayInTz(tz)
      : ((mb && mb.end) || new Date(yearNum, monthNum, 0, 23, 59, 59, 999));
    
    // Get total days in the month for absence calculation
    const daysInMonth = getDaysInMonth(new Date(yearNum, monthNum - 1));
      
    // Calculate statistics for each employee
    let totalGrossSalary = 0;
    let totalDeductions = 0;
    let totalNetSalary = 0;
    let totalPaid = 0;
    let totalUnpaid = 0;
    let totalAdvances = 0;
    let totalOtherDeductions = 0;
    
    const employeesData = [];
    
    for (const employee of employees) {
      try {
        // Determine calculation end date for this employee
        let employeeEndDate = endDate;
        
        // If employee is suspended or terminated, calculate only until last attendance
        if (employee.employment.status === 'suspended' || employee.employment.status === 'terminated') {
          const lastAttendance = await Attendance.findOne({
            employeeId: employee._id,
            organizationId: organizationId,
            date: { $gte: startDate, $lte: endDate }
          }).sort({ date: -1 });
          
          if (lastAttendance) {
            employeeEndDate = lastAttendance.date;
          } else {
            continue;
          }
        }
        
        // Get attendance for the month
        const attendance = await Attendance.find({
          employeeId: employee._id,
          organizationId: organizationId,
          date: { $gte: startDate, $lte: employeeEndDate }
        });
        
        // Calculate salary — القاعدة المعتمدة الموحدة:
        // شهري = الأساسي كامل − غياب (يومي ÷ 30) | يومي = يومي × أيام العمل | بالساعة = أساسي + إضافي
        // السلف = أقساط المصروفة فقط | نصف اليوم = 0.5
        let grossSalary = 0;
        let salaryCalculationNote = '';
        const presentCount = attendance.filter(a => a.status === 'present' || a.status === 'late').length;
        const halfCount = attendance.filter(a => a.status === 'half_day').length;
        const absentCount = attendance.filter(a => a.status === 'absent' && !a.excused).length;

        if (employee.employment.type === 'monthly') {
          const dailyRate = dailyRateOf(employee.compensation, 'monthly');
          const worked = countWorkedDays({ present: presentCount, halfDay: halfCount });
          grossSalary = (employee.compensation.monthly || 0) - dailyRate * (absentCount + halfCount * 0.5);
          salaryCalculationNote = `${employee.compensation.monthly} − خصم ${absentCount + halfCount * 0.5} يوم غياب × ${dailyRate.toFixed(2)} = ${grossSalary.toFixed(2)} جنيه (حضور ${worked})`;
        } else if (employee.employment.type === 'daily') {
          // For daily employees: salary based on days worked
          const daysWorked = countWorkedDays({ present: presentCount, halfDay: halfCount });
          grossSalary = (employee.compensation.daily || 0) * daysWorked;
          salaryCalculationNote = `${daysWorked} يوم × ${employee.compensation.daily} = ${grossSalary} جنيه`;
        } else if (employee.employment.type === 'hourly') {
          // For hourly employees: regular hours + overtime premium
          const regularHours = attendance.reduce((sum, a) => sum + (a.details?.regularHours || 0), 0);
          const otHours = attendance.reduce((sum, a) => sum + (a.details?.overtimeHours || 0), 0);
          const otRate = overtimeRateOf(employee.compensation, 'hourly');
          grossSalary = (employee.compensation.hourly || 0) * regularHours + otRate * otHours;
          salaryCalculationNote = `${regularHours} ساعة × ${employee.compensation.hourly} + ${otHours} إضافي × ${otRate.toFixed(2)} = ${grossSalary.toFixed(2)} جنيه`;
        }

        // Advances: installments of disbursed advances only (unified rule)
        const monthAdvances = await Advance.find({
          employeeId: employee._id,
          organizationId: organizationId,
          status: 'paid',
          'repayment.remainingAmount': { $gt: 0 },
        });

        const advancesTotal = monthAdvances.reduce((sum, adv) => sum + advanceInstallment(adv), 0);
                      
        // Get manual deductions for the month (using date field)
        const manualDeductions = await Deduction.find({
          employeeId: employee._id,
          organizationId: organizationId,
          date: { $gte: startDate, $lte: endDate }
        });
        const manualDeductionsTotal = manualDeductions.reduce((sum, ded) => sum + (ded.amount || 0), 0);
        
        // Get bonuses for the month (using date field)
        const bonuses = await Bonus.find({
          employeeId: employee._id,
          organizationId: organizationId,
          date: { $gte: startDate, $lte: endDate }
        });
        const bonusesTotal = bonuses.reduce((sum, bonus) => sum + (bonus.amount || 0), 0);
        
        // Manual deductions for the month (using date field) — plus automatic
        // absence deductions already reflected in gross above

        const otherDeductionsTotal = manualDeductionsTotal;
        const totalDeductionsEmp = advancesTotal + otherDeductionsTotal;
        const grossSalaryWithBonuses = grossSalary + bonusesTotal;
        const netSalary = grossSalaryWithBonuses - totalDeductionsEmp;
        
        // Get payments for the month
        const payments = await Payment.find({
          employeeId: employee._id,
          organizationId: organizationId,
          month: monthStr
        });
        const paidAmount = payments.reduce((sum, p) => sum + (p.amount || 0), 0);
        
        // unpaidBalance can be negative if paid more than current month salary
        const unpaidBalance = netSalary - paidAmount;
        
        // Calculate carried forward from previous months
        // Using the SAME logic as EmployeeProfile (paymentController.js)
        let carriedForward = 0;
        
        const hireDate = employee.personalInfo?.hireDate || employee.createdAt || new Date('2020-01-01');
        const previousMonthEnd = new Date(startDate);
        previousMonthEnd.setDate(0); // آخر يوم من الشهر السابق
        previousMonthEnd.setHours(23, 59, 59, 999); // نهاية اليوم

        // Get all previous attendance
        const previousAttendance = await Attendance.find({
          employeeId: employee._id,
          organizationId: organizationId,
          date: { $gte: hireDate, $lte: previousMonthEnd }
        });
        
             
        
        // Calculate previous salaries based on employment type
        let previousSalaries = 0;
        
        if (employee.employment.type === 'monthly') {
          // For monthly employees: group by month and calculate based on attendance
          const attendanceByMonth = {};
          
          previousAttendance.forEach(record => {
            const recordMonth = record.date.toISOString().substring(0, 7); // YYYY-MM
            if (!attendanceByMonth[recordMonth]) {
              attendanceByMonth[recordMonth] = {
                present: 0,
                totalDays: 0
              };
            }
            
            attendanceByMonth[recordMonth].totalDays++;
            if (record.status === 'present' || record.status === 'late') {
              attendanceByMonth[recordMonth].present++;
            }
          });
          
          
          // Calculate salary for each month
          Object.keys(attendanceByMonth).forEach(monthKey => {
            const monthData = attendanceByMonth[monthKey];
            const [year, monthNum] = monthKey.split('-');
            const daysInMonth = new Date(parseInt(year), parseInt(monthNum), 0).getDate();
            
            // Salary = (Monthly Salary ÷ Days in Month) × Days Present
            const monthlySalary = employee.compensation?.monthly || 0;
            const monthSalary = (monthlySalary / daysInMonth) * monthData.present;
            
            
            previousSalaries += monthSalary;
            
          });
        } else if (employee.employment.type === 'daily') {
          // For daily employees: use totalPay from records
          previousSalaries = previousAttendance.reduce((sum, record) => 
            sum + (record.details?.totalPay || 0), 0
          );
        } else if (employee.employment.type === 'hourly') {
          // For hourly employees: use totalPay from records
          previousSalaries = previousAttendance.reduce((sum, record) => 
            sum + (record.details?.totalPay || 0), 0
          );
        }
                
        // Get all previous advances
        const previousAdvances = await Advance.find({
          employeeId: employee._id,
          organizationId: organizationId,
          status: { $in: ['approved', 'paid'] },
          requestDate: { $lte: previousMonthEnd }
        });
        
        const previousAdvancesTotal = previousAdvances.reduce((sum, adv) => sum + adv.amount, 0);
        
        
        // Get all previous deductions (using date field for accuracy)
        const previousDeductions = await Deduction.find({
          employeeId: employee._id,
          organizationId: organizationId,
          date: { $lte: previousMonthEnd }
        });
        
        const previousDeductionsTotal = previousDeductions.reduce((sum, ded) => sum + ded.amount, 0);
        
        // Get all previous payments (using month field for accuracy)
        const previousPayments = await Payment.find({
          employeeId: employee._id,
          organizationId: organizationId,
          month: { $lt: monthStr } // All months before current month
        });
        
        const previousPaid = previousPayments.reduce((sum, pay) => sum + pay.amount, 0);
        
        // Get all previous bonuses (using date field for accuracy)
        const previousBonuses = await Bonus.find({
          employeeId: employee._id,
          organizationId: organizationId,
          date: { $lte: previousMonthEnd }
        });
        
        const previousBonusesTotal = previousBonuses.reduce((sum, bonus) => sum + bonus.amount, 0);
        
        // Carried Forward = (Previous Salaries + Previous Bonuses - Previous Advances - Previous Deductions) - Previous Paid
        // This can be positive (مستحقات) or negative (ديون)
        carriedForward = (previousSalaries + previousBonusesTotal - previousAdvancesTotal - previousDeductionsTotal) - previousPaid;
        
      
        const totalUnpaidWithCarried = unpaidBalance + carriedForward;

        // ✅ جمع الإجماليات من بيانات الشهر الحالي فقط
        totalGrossSalary += grossSalary;
        totalDeductions += totalDeductionsEmp;
        totalNetSalary += netSalary;
        totalPaid += paidAmount;
        totalUnpaid += totalUnpaidWithCarried;
        totalAdvances += advancesTotal;  // سلف الشهر الحالي فقط
        totalOtherDeductions += otherDeductionsTotal;  // خصومات الشهر الحالي فقط
        
        
        employeesData.push({
          employeeId: employee._id,
          employeeName: employee.personalInfo?.name || 'غير معروف',
          department: employee.employment?.department || '-',
          position: employee.employment?.position || '-',
          grossSalary,
          bonuses: bonusesTotal,
          advances: advancesTotal,
          otherDeductions: otherDeductionsTotal,
          deductions: totalDeductionsEmp,
          netSalary,
          paidAmount,
          unpaidBalance,
          carriedForward,
          totalUnpaid: totalUnpaidWithCarried,
          status: totalUnpaidWithCarried <= 0 ? 'paid' : paidAmount > 0 ? 'partial' : 'approved',
          month: monthStr,
          year: yearNum
        });
      } catch (empError) {
        console.error(`Error calculating for employee ${employee._id}:`, empError);
      }
    }
    
    // Calculate additional statistics
    const totalCarriedForward = employeesData.reduce((sum, e) => sum + (e.carriedForward || 0), 0);
    const totalUnpaidCurrentMonth = totalNetSalary - totalPaid; // المتبقي من الشهر الحالي فقط
    const totalObligationsWithCarried = totalUnpaid; // إجمالي المستحقات الكلي (المتبقي + المرحل)
    const totalBonuses = employeesData.reduce((sum, e) => sum + (e.bonuses || 0), 0);
        
    // Count employees by financial status
    const employeesWithDues = employeesData.filter(e => e.totalUnpaid > 0).length;
    const employeesWithDebts = employeesData.filter(e => e.totalUnpaid < 0).length;
    const employeesBalanced = employeesData.filter(e => e.totalUnpaid === 0).length;
    
    // Sum of positive and negative totalUnpaid
    const totalEmployeeDues = employeesData
      .filter(e => e.totalUnpaid > 0)
      .reduce((sum, e) => sum + e.totalUnpaid, 0);
    
    const totalEmployeeDebts = Math.abs(employeesData
      .filter(e => e.totalUnpaid < 0)
      .reduce((sum, e) => sum + e.totalUnpaid, 0));
    
    // ✅ عدد الموظفين الإجمالي (قبل الفلترة)
    const totalEmployeesCount = employeesData.length;
    
    // ✅ فلترة الموظفين: إخفاء الموظفين الذين ليس لهم نشاط في الشهر الحالي
    // الموظف يُعتبر "غير نشط" إذا:
    // 1. ليس له حضور في الشهر الحالي (attendance.length === 0)
    // 2. ليس له مستحقات أو ديون (totalUnpaid === 0)
    const activeEmployeesData = employeesData.filter(emp => {
      // إذا كان له حضور في الشهر الحالي، يظهر
      if (emp.grossSalary > 0) return true;
      
      // إذا كان له مستحقات أو ديون، يظهر
      if (emp.totalUnpaid !== 0) return true;
      
      // إذا كان له مدفوعات في الشهر الحالي، يظهر
      if (emp.paidAmount > 0) return true;
      
      // إذا كان له سلف أو خصومات أو مكافآت في الشهر الحالي، يظهر
      if (emp.advances > 0 || emp.otherDeductions > 0 || emp.bonuses > 0) return true;
      
      // خلاف ذلك، لا يظهر
      return false;
    });
    
    
    // ✅ إرجاع البيانات (للاستخدام من organizationController)
    return {
      month: monthNum,
      year: yearNum,
      totalEmployees: totalEmployeesCount, // ✅ عدد الموظفين الإجمالي (قبل الفلترة)
      activeEmployees: activeEmployeesData.length, // عدد الموظفين النشطين (بعد الفلترة)
      statistics: {
        totalGrossSalary,
        totalBonuses,
        totalDeductions,
        totalNetSalary,
        totalPaid,
        totalUnpaid, // إجمالي المستحقات الكلي (المتبقي + المرحل)
        totalUnpaidCurrentMonth, // المتبقي من الشهر الحالي فقط
        totalAdvances,
        totalOtherDeductions,
        totalCarriedForward, // المرحل من أشهر سابقة
        employeesWithDues,
        employeesWithDebts,
        employeesBalanced,
        totalEmployeeDues,
        totalEmployeeDebts
      },
      employees: activeEmployeesData // ✅ فقط الموظفين النشطين
    };
  } catch (error) {
    console.error('Error in getPayrollSummaryData:', error);
    throw error;
  }
};


// Edit payroll
export const editPayroll = async (req, res) => {
  try {
    const { changes, reason } = req.body;
    
    const payroll = await Payroll.findOne({
      _id: req.params.id,
      organizationId: req.user.organization
    });
    
    if (!payroll) {
      return res.status(404).json({ success: false, error: 'كشف الراتب غير موجود' });
    }
    
    // التحقق من إمكانية التعديل
    if (payroll.workflow.lockedAt) {
      return res.status(403).json({ success: false, error: 'الكشف مقفل ولا يمكن تعديله' });
    }
    
    // حفظ النسخة الأصلية للمقارنة
    const originalData = payroll.toObject();

    // القاعدة المعتمدة: التعديل اليدوي مسموح فقط على البنود القابلة للضبط
    // (مكافآت/بقشيش/عمولة/جزاءات/أخرى + ملاحظات) — أي حقل آخر مرفوض
    const EDITABLE_PREFIXES = [
      'earnings.bonuses', 'earnings.tips', 'earnings.commission',
      'deductions.penalties', 'deductions.other', 'notes',
    ];
    const isEditableField = (field) =>
      typeof field === 'string' &&
      !field.includes('__proto__') && !field.includes('constructor') && !field.includes('prototype') &&
      EDITABLE_PREFIXES.some((p) => field === p || field.startsWith(p + '.') || field.startsWith(p + '['));
    const rejected = (changes || []).filter((c) => !isEditableField(c?.field));
    if (rejected.length > 0) {
      return res.status(403).json({
        success: false,
        error: `حقول غير قابلة للتعديل اليدوي: ${rejected.map((c) => c?.field).join(', ')}`,
      });
    }

    // إنشاء سجل المراجعة
    const revision = {
      revisionNumber: payroll.revisions.length + 1,
      date: new Date(),
      editedBy: req.user._id,
      changes: []
    };
    
    // تطبيق التغييرات
    for (const change of changes) {
      const oldValue = getNestedValue(payroll, change.field);
      setNestedValue(payroll, change.field, change.newValue);
      
      revision.changes.push({
        field: change.field,
        oldValue,
        newValue: change.newValue,
        reason: change.reason || reason
      });
    }
    
    // إعادة حساب الإجماليات
    recalculatePayrollTotals(payroll);
    
    // إضافة المراجعة
    payroll.revisions.push(revision);
    
    // إذا كان مدفوعاً، يحتاج موافقة مجدداً
    if (payroll.status === 'paid') {
      payroll.status = 'pending';
    }
    
    await payroll.save();
    
    res.json({
      success: true,
      message: 'تم تعديل كشف الراتب بنجاح',
      data: {
        payroll,
        revision
      }
    });
  } catch (error) {
    res.status(500).json({ success: false, error: error.message });
  }
};

// Approve payroll
export const approvePayroll = async (req, res) => {
  try {
    const { notes } = req.body;
    
    const payroll = await Payroll.findOne({
      _id: req.params.id,
      organizationId: req.user.organization
    });
    
    if (!payroll) {
      return res.status(404).json({ success: false, error: 'كشف الراتب غير موجود' });
    }
    
    if (payroll.status === 'locked') {
      return res.status(400).json({ success: false, error: 'الكشف مقفل' });
    }
    
    payroll.status = 'approved';
    payroll.workflow.approvedAt = new Date();
    payroll.workflow.approvedBy = req.user._id;
    payroll.workflow.approvalNotes = notes;
    
    await payroll.save();
    
    res.json({
      success: true,
      message: 'تم اعتماد كشف الراتب بنجاح',
      data: payroll
    });
  } catch (error) {
    res.status(500).json({ success: false, error: error.message });
  }
};

// Pay payroll
export const payPayroll = async (req, res) => {
  try {
    const { amount, method, reference, notes } = req.body;
    
    const payroll = await Payroll.findOne({
      _id: req.params.id,
      organizationId: req.user.organization
    }).populate('employeeId');
    
    if (!payroll) {
      return res.status(404).json({ success: false, error: 'كشف الراتب غير موجود' });
    }
    
    if (payroll.status !== 'approved') {
      return res.status(400).json({ success: false, error: 'يجب اعتماد الكشف أولاً' });
    }

    // القاعدة المعتمدة: مبلغ موجب لا يتجاوز المتبقي (لا دفع زائد)
    const payCheck = validatePayAmount(amount, payroll.summary.unpaidBalance ?? payroll.summary.netSalary);
    if (!payCheck.ok) {
      return res.status(400).json({ success: false, error: payCheck.error });
    }

    // تحديث معلومات الدفع
    payroll.summary.paidAmount += payCheck.amount;
    payroll.summary.unpaidBalance = payroll.summary.netSalary - payroll.summary.paidAmount;
    
    if (payroll.summary.unpaidBalance <= 0) {
      payroll.status = 'paid';
      payroll.summary.unpaidBalance = 0;
    }
    
    payroll.workflow.paidAt = new Date();
    payroll.workflow.paidBy = req.user._id;
    payroll.workflow.paymentMethod = method;
    payroll.workflow.paymentReference = reference;
    
    await payroll.save();
    
    // تسجيل خصم السلف — مع منع التكرار (نفس الكشف لا يخصم نفس القسط مرتين)
    if (payroll.deductions.advances.length > 0) {
      for (const advDeduction of payroll.deductions.advances) {
        const advDoc = await Advance.findById(advDeduction.advanceId).select('repayment').lean();
        const alreadyApplied = Array.isArray(advDoc?.repayment?.deductions) &&
          advDoc.repayment.deductions.some((d) => String(d?.payrollId) === String(payroll._id));
        if (alreadyApplied) continue;
        await Advance.findByIdAndUpdate(advDeduction.advanceId, {
          $push: {
            'repayment.deductions': {
              month: payroll.month,
              amount: advDeduction.amount,
              payrollId: payroll._id,
              date: new Date()
            }
          },
          $inc: {
            'repayment.totalPaid': advDeduction.amount,
            'repayment.remainingAmount': -advDeduction.amount
          }
        });
        
        // تحديث حالة السلفة إذا تم السداد بالكامل
        const advance = await Advance.findById(advDeduction.advanceId);
        if (advance && advance.repayment.remainingAmount <= 0) {
          advance.status = 'completed';
          await advance.save();
        }
      }
    }
    
    res.json({
      success: true,
      message: 'تم دفع الراتب بنجاح',
      data: payroll
    });
  } catch (error) {
    res.status(500).json({ success: false, error: error.message });
  }
};

// Lock payroll
export const lockPayroll = async (req, res) => {
  try {
    const { reason } = req.body;
    
    const payroll = await Payroll.findOne({
      _id: req.params.id,
      organizationId: req.user.organization
    });
    
    if (!payroll) {
      return res.status(404).json({ success: false, error: 'كشف الراتب غير موجود' });
    }
    
    if (payroll.workflow.lockedAt) {
      return res.status(400).json({ success: false, error: 'الكشف مقفل بالفعل' });
    }
    
    payroll.status = 'locked';
    payroll.workflow.lockedAt = new Date();
    payroll.workflow.lockedBy = req.user._id;
    payroll.workflow.lockReason = reason;
    
    await payroll.save();
    
    res.json({
      success: true,
      message: 'تم قفل كشف الراتب بنجاح',
      data: payroll
    });
  } catch (error) {
    res.status(500).json({ success: false, error: error.message });
  }
};

// Unlock payroll
export const unlockPayroll = async (req, res) => {
  try {
    const { reason } = req.body;
    
    const payroll = await Payroll.findOne({
      _id: req.params.id,
      organizationId: req.user.organization
    });
    
    if (!payroll) {
      return res.status(404).json({ success: false, error: 'كشف الراتب غير موجود' });
    }
    
    if (!payroll.workflow.lockedAt) {
      return res.status(400).json({ success: false, error: 'الكشف غير مقفل' });
    }
    
    payroll.status = payroll.workflow.paidAt ? 'paid' : 'approved';
    payroll.workflow.lockedAt = null;
    payroll.workflow.lockedBy = null;
    payroll.workflow.unlockReason = reason;
    
    await payroll.save();
    
    res.json({
      success: true,
      message: 'تم فك قفل كشف الراتب بنجاح',
      data: payroll
    });
  } catch (error) {
    res.status(500).json({ success: false, error: error.message });
  }
};

// Delete payroll
export const deletePayroll = async (req, res) => {
  try {
    const payroll = await Payroll.findOne({
      _id: req.params.id,
      organizationId: req.user.organization
    });
    
    if (!payroll) {
      return res.status(404).json({ success: false, error: 'كشف الراتب غير موجود' });
    }
    
    // لا يمكن حذف كشف مدفوع أو مقفل
    if (payroll.status === 'paid' || payroll.status === 'locked') {
      return res.status(400).json({ success: false, error: 'لا يمكن حذف كشف راتب مدفوع أو مقفل' });
    }
    
    const payrollId = payroll._id;
    // Tombstone FIRST (before delete) — see deleteAdvance.
    try { await createTombstone('payrolls', payrollId, req.user.organization, req.user._id); } catch (e) {}
    await payroll.deleteOne();
    
    res.json({ success: true, message: 'تم حذف كشف الراتب بنجاح' });
  } catch (error) {
    res.status(500).json({ success: false, error: error.message });
  }
};

// Get payroll statistics
export const getPayrollStats = async (req, res) => {
  try {
    const { month, year } = req.query;
    
    const query = { organizationId: req.user.organization };
    if (month) query.month = month;
    if (year) query.year = parseInt(year);
    
    const stats = await Payroll.aggregate([
      { $match: query },
      {
        $group: {
          _id: null,
          total: { $sum: 1 },
          draft: {
            $sum: { $cond: [{ $eq: ['$status', 'draft'] }, 1, 0] }
          },
          pending: {
            $sum: { $cond: [{ $eq: ['$status', 'pending'] }, 1, 0] }
          },
          approved: {
            $sum: { $cond: [{ $eq: ['$status', 'approved'] }, 1, 0] }
          },
          paid: {
            $sum: { $cond: [{ $eq: ['$status', 'paid'] }, 1, 0] }
          },
          locked: {
            $sum: { $cond: [{ $eq: ['$status', 'locked'] }, 1, 0] }
          },
          totalGrossSalary: { $sum: '$summary.grossSalary' },
          totalDeductions: { $sum: '$summary.totalDeductions' },
          totalNetSalary: { $sum: '$summary.netSalary' },
          totalPaid: { $sum: '$summary.paidAmount' },
          totalUnpaid: { $sum: '$summary.unpaidBalance' }
        }
      }
    ]);
    
    if (stats.length === 0) {
      return res.json({
        success: true,
        data: {
          total: 0,
          draft: 0,
          pending: 0,
          approved: 0,
          paid: 0,
          locked: 0,
          totalGrossSalary: 0,
          totalDeductions: 0,
          totalNetSalary: 0,
          totalPaid: 0,
          totalUnpaid: 0
        }
      });
    }
    
    res.json({ success: true, data: stats[0] });
  } catch (error) {
    res.status(500).json({ success: false, error: error.message });
  }
};

// Print payroll
export const printPayroll = async (req, res) => {
  try {
    const { template, options } = req.body;
    
    const payroll = await Payroll.findOne({
      _id: req.params.id,
      organizationId: req.user.organization
    }).populate('employeeId');
    
    if (!payroll) {
      return res.status(404).json({ success: false, error: 'كشف الراتب غير موجود' });
    }
    
    // استيراد خدمة PDF
    const { generatePayslipPDF } = await import('../services/payrollPdfService.js');
    
    // إنشاء PDF
    const pdf = await generatePayslipPDF(payroll, {
      template: template || 'detailed',
      ...options
    });
    
    // حفظ سجل الطباعة
    const printId = `PRINT-${Date.now()}`;
    payroll.prints.push({
      printId,
      date: new Date(),
      printedBy: req.user._id,
      template: template || 'detailed'
    });
    
    await payroll.save();
    
    // إرسال PDF
    res.setHeader('Content-Type', 'application/pdf');
    res.setHeader('Content-Disposition', `attachment; filename=payslip-${payroll.payrollId}.pdf`);
    res.send(pdf.buffer);
    
  } catch (error) {
    res.status(500).json({ success: false, error: error.message });
  }
};

// Recalculate payroll (إعادة حساب كشف الراتب من البيانات الحالية)
export const recalculatePayroll = async (req, res) => {
  try {
    const payroll = await Payroll.findOne({
      _id: req.params.id,
      organizationId: req.user.organization
    });
    
    if (!payroll) {
      return res.status(404).json({ success: false, error: 'كشف الراتب غير موجود' });
    }
    
    // التحقق من إمكانية إعادة الحساب
    if (payroll.workflow.lockedAt) {
      return res.status(403).json({ success: false, error: 'الكشف مقفل ولا يمكن إعادة حسابه' });
    }
    
    // جلب بيانات الموظف
    const employee = await Employee.findOne({
      _id: payroll.employeeId,
      organizationId: req.user.organization
    });
    
    if (!employee) {
      return res.status(404).json({ success: false, error: 'الموظف غير موجود' });
    }
    
    // استخراج الشهر والسنة من كشف الراتب
    const [year, month] = payroll.month.split('-').map(Number);
    
    // حفظ البيانات القديمة للمقارنة
    const oldData = {
      grossSalary: payroll.summary.grossSalary,
      totalDeductions: payroll.summary.totalDeductions,
      netSalary: payroll.summary.netSalary,
      attendanceDays: payroll.attendance.present,
      absenceDays: payroll.attendance.absent,
      lateDays: payroll.attendance.late
    };
    
    // إعادة حساب الراتب من البيانات الحالية
    const newPayrollData = await calculatePayroll(
      employee,
      month,
      year,
      req.user.organization
    );
    
    // تحديث البيانات
    payroll.employeeSnapshot = newPayrollData.employeeSnapshot;
    payroll.attendance = newPayrollData.attendance;
    payroll.earnings = newPayrollData.earnings;
    payroll.deductions = newPayrollData.deductions;
    payroll.summary = {
      ...newPayrollData.summary,
      paidAmount: payroll.summary.paidAmount || 0, // الحفاظ على المبلغ المدفوع
      unpaidBalance: newPayrollData.summary.netSalary - (payroll.summary.paidAmount || 0)
    };
    
    // إضافة سجل المراجعة
    const revision = {
      revisionNumber: payroll.revisions.length + 1,
      date: new Date(),
      editedBy: req.user._id,
      changes: [
        {
          field: 'full_recalculation',
          oldValue: oldData,
          newValue: {
            grossSalary: payroll.summary.grossSalary,
            totalDeductions: payroll.summary.totalDeductions,
            netSalary: payroll.summary.netSalary,
            attendanceDays: payroll.attendance.present,
            absenceDays: payroll.attendance.absent,
            lateDays: payroll.attendance.late
          },
          reason: req.body.reason || 'إعادة حساب تلقائي بسبب تحديث بيانات الحضور أو الخصومات'
        }
      ]
    };
    
    payroll.revisions.push(revision);
    
    // إذا كان مدفوعاً أو معتمداً، يحتاج موافقة مجدداً
    if (payroll.status === 'paid' || payroll.status === 'approved') {
      payroll.status = 'pending';
    }
    
    await payroll.save();
    
    // حساب الفروقات
    const differences = {
      grossSalary: payroll.summary.grossSalary - oldData.grossSalary,
      totalDeductions: payroll.summary.totalDeductions - oldData.totalDeductions,
      netSalary: payroll.summary.netSalary - oldData.netSalary,
      attendanceDays: payroll.attendance.present - oldData.attendanceDays,
      absenceDays: payroll.attendance.absent - oldData.absenceDays,
      lateDays: payroll.attendance.late - oldData.lateDays
    };
    
    res.json({
      success: true,
      message: 'تم إعادة حساب كشف الراتب بنجاح',
      data: {
        payroll,
        oldData,
        differences,
        revision
      }
    });
  } catch (error) {
    res.status(500).json({ success: false, error: error.message });
  }
};
